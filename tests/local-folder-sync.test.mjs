import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackupPayload } from '../core/sync/BackupSnapshot.js';
import { LocalFolderBackup } from '../core/sync/LocalFolderBackup.js';

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of list) {
        if (map.has(k)) out[k] = map.get(k);
      }
      return out;
    },
    async set(obj) {
      for (const [k, v] of Object.entries(obj)) map.set(k, v);
    }
  };
}

function createFakeDirectoryHandle(name = 'MarkPadBackup', { failLockCount = 0 } = {}) {
  const files = new Map();
  const subdirs = new Map();
  let remainingLockFailures = failLockCount;

  const makeFileHandle = (storeMap, fileName) => ({
    kind: 'file',
    name: fileName,
    async getFile() {
      const content = storeMap.get(fileName);
      if (content === undefined) {
        const err = new Error('File not found');
        err.name = 'NotFoundError';
        throw err;
      }
      return { text: async () => content };
    },
    async createWritable() {
      if (remainingLockFailures > 0) {
        remainingLockFailures -= 1;
        const err = new Error('File is locked');
        err.name = 'NoModificationAllowedError';
        throw err;
      }
      let buffer = '';
      return {
        async write(text) { buffer += text; },
        async close() { storeMap.set(fileName, buffer); }
      };
    }
  });

  const makeDirHandle = (dirName, storeMap, subMap) => ({
    kind: 'directory',
    name: dirName,
    async queryPermission() { return 'granted'; },
    async requestPermission() { return 'granted'; },
    async getFileHandle(fileName, { create = false } = {}) {
      if (!storeMap.has(fileName) && !create) {
        const err = new Error('Not found');
        err.name = 'NotFoundError';
        throw err;
      }
      return makeFileHandle(storeMap, fileName);
    },
    async getDirectoryHandle(childName, { create = false } = {}) {
      if (!subMap.has(childName)) {
        if (!create) {
          const err = new Error('Not found');
          err.name = 'NotFoundError';
          throw err;
        }
        subMap.set(childName, new Map());
      }
      return makeDirHandle(childName, subMap.get(childName), new Map());
    },
    async *entries() {
      for (const [k] of storeMap.entries()) {
        yield [k, { kind: 'file', name: k }];
      }
    },
    async removeEntry(entryName) {
      storeMap.delete(entryName);
    }
  });

  const handle = makeDirHandle(name, files, subdirs);
  handle._files = files;
  handle._subdirs = subdirs;
  return handle;
}

function setupChromeStub() {
  const noop = () => {};
  const storage = createMemoryStorage();
  globalThis.chrome = {
    bookmarks: {
      onCreated: { addListener: noop },
      onRemoved: { addListener: noop },
      onChanged: { addListener: noop },
      onMoved: { addListener: noop },
      onChildrenReordered: { addListener: noop }
    },
    storage: { local: storage }
  };
  if (!globalThis.localStorage) {
    const ls = new Map();
    globalThis.localStorage = {
      getItem: k => ls.get(k) ?? null,
      setItem: (k, v) => ls.set(k, String(v)),
      removeItem: k => ls.delete(k)
    };
  }
}

test('LocalFolderBackup retries transient lock errors and creates unique snapshot names', async () => {
  const dirHandle = createFakeDirectoryHandle('SharedBackup', { failLockCount: 2 });
  const folder = new LocalFolderBackup();
  folder.dirHandle = dirHandle;
  folder._saveHandle = async (h) => { folder.dirHandle = h; };

  const payload = createBackupPayload({
    mode: 'independent',
    bookmarks: { id: 'root', title: '书签栏', children: [{ title: 'GitHub', url: 'https://github.com' }] }
  });

  const res1 = await folder.writeBackup(payload, { createDiskSnapshot: true });
  const res2 = await folder.writeBackup(payload, { createDiskSnapshot: true });
  assert.equal(res1.ok, true);
  assert.equal(res2.ok, true);

  const snaps = await folder.listDiskSnapshots();
  assert.equal(snaps.length, 2, 'Two snapshots within the same second must not collide');
});

test('SyncManager does not overwrite existing folder backup on bind and pulls cleanly', async () => {
  setupChromeStub();
  const { SyncManager } = await import('../core/sync/SyncManager.js');

  const dirHandle = createFakeDirectoryHandle('SharedBackup');
  const otherBrowserPayload = createBackupPayload({
    mode: 'independent',
    bookmarks: {
      id: 'root',
      title: '书签栏',
      children: [{ title: 'FromBrowserA', url: 'https://a.example.com' }]
    }
  });
  dirHandle._files.set('markpad-latest.json', JSON.stringify(otherBrowserPayload));

  const manager = new SyncManager();
  manager.config.mode = 'independent';
  await manager.independentStore.replaceTree({
    id: 'root',
    title: '书签栏',
    children: [{ title: 'FromBrowserB', url: 'https://b.example.com' }]
  });
  manager.localFolder.bindDirectory = async () => {
    manager.localFolder.dirHandle = dirHandle;
    return { name: dirHandle.name };
  };
  manager.localFolder.loadHandle = async () => manager.localFolder.dirHandle;
  manager.localFolder.checkPermission = async () => (manager.localFolder.dirHandle ? 'granted' : 'unbound');

  const bindRes = await manager.bindLocalFolder();
  assert.equal(bindRes.hasExisting, true);
  assert.equal(bindRes.diff.totalChanges > 0, true);

  // Existing file must remain untouched!
  const stillOnDisk = JSON.parse(dirHandle._files.get('markpad-latest.json'));
  assert.equal(stillOnDisk.revisionId, otherBrowserPayload.revisionId);

  await manager.pullLocalFolderNow();
  const tree = await manager.independentStore.load();
  assert.equal(tree.children[0].url, 'https://a.example.com');
  assert.equal(manager.config.lastLocalFolderRev, otherBrowserPayload.revisionId);
  assert.equal(manager.localFolderSyncState, 'idle');
});

test('SyncManager detects update-available on reauthorize and conflict on concurrent edit', async () => {
  setupChromeStub();
  const { SyncManager } = await import('../core/sync/SyncManager.js');

  const dirHandle = createFakeDirectoryHandle('SharedBackup');
  const initialPayload = createBackupPayload({
    mode: 'independent',
    bookmarks: { id: 'root', title: '书签栏', children: [{ title: 'One', url: 'https://one.example.com' }] }
  });
  dirHandle._files.set('markpad-latest.json', JSON.stringify(initialPayload));

  const manager = new SyncManager();
  manager.config.mode = 'independent';
  manager.config.lastLocalFolderRev = initialPayload.revisionId;
  manager.config.lastLocalFolderHash = initialPayload.contentHash;
  manager.localFolderState = 'needs-permission';
  manager.localFolder.dirHandle = dirHandle;
  manager.localFolder.loadHandle = async () => dirHandle;
  manager.localFolder.checkPermission = async () => 'granted';
  manager.localFolder.requestPermission = async () => true;

  await manager.independentStore.replaceTree(initialPayload.bookmarks);

  // Browser A updates the shared folder while Browser B was closed/unpermitted
  const browserAUpdate = createBackupPayload({
    mode: 'independent',
    bookmarks: { id: 'root', title: '书签栏', children: [{ title: 'Two', url: 'https://two.example.com' }] }
  });
  browserAUpdate.revisionId = 'rev-browser-a-2';
  dirHandle._files.set('markpad-latest.json', JSON.stringify(browserAUpdate));

  await manager.reauthorizeLocalFolder();
  assert.equal(manager.localFolderSyncState, 'update-available');
  assert.equal(manager.getStatus().health, 'warning');
  assert.equal(JSON.parse(dirHandle._files.get('markpad-latest.json')).revisionId, 'rev-browser-a-2');

  // Now Browser B also modifies locally -> attempting to write must abort with conflict
  await manager.independentStore.replaceTree({
    id: 'root',
    title: '书签栏',
    children: [{ title: 'LocalB', url: 'https://local-b.example.com' }]
  });
  manager.onLocalMutation('bookmark');

  const writeRes = await manager.backupToLocalFolderNow();
  assert.equal(writeRes.conflict, true);
  assert.equal(manager.localFolderSyncState, 'conflict');
  assert.equal(manager.getStatus().health, 'danger');
  assert.equal(JSON.parse(dirHandle._files.get('markpad-latest.json')).revisionId, 'rev-browser-a-2');

  // Force push resolves conflict and aligns baseline
  const forceRes = await manager.backupToLocalFolderNow({ force: true });
  assert.equal(forceRes.ok, true);
  assert.equal(manager.localFolderSyncState, 'idle');
  assert.equal(manager.getStatus().health, 'ok');
});
