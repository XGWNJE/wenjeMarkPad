import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackupPayload } from '../core/sync/BackupSnapshot.js';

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
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) map.delete(k);
    }
  };
}

function setupChromeEnv({ withNativeHost = true } = {}) {
  const noop = () => {};
  const sharedDisk = {
    exists: false,
    text: null
  };

  const storage = createMemoryStorage();
  globalThis.chrome = {
    bookmarks: {
      getTree: async () => [{
        id: '0',
        children: [{ id: '1', title: '书签栏', folderType: 'bookmarks-bar', children: [] }]
      }],
      create: async () => ({ id: '10' }),
      update: async () => ({ id: '10' }),
      move: async () => ({ id: '10' }),
      remove: async () => {},
      removeTree: async () => {},
      onCreated: { addListener: noop },
      onRemoved: { addListener: noop },
      onChanged: { addListener: noop },
      onMoved: { addListener: noop },
      onChildrenReordered: { addListener: noop }
    },
    storage: { local: storage },
    runtime: {
      sendMessage: async (msg) => {
        if (!withNativeHost && msg?.type?.startsWith('sync:native-')) {
          return { ok: false, unavailable: true, error: 'Host not found' };
        }
        if (msg.type === 'sync:native-ping') {
          return { ok: true, configPath: 'C:\\Users\\wen\\.markpad\\markpad-config.json', snapshotsDir: 'C:\\Users\\wen\\.markpad\\snapshots', protocolVersion: 1 };
        }
        if (msg.type === 'sync:native-stat') {
          if (!sharedDisk.exists) return { ok: true, exists: false };
          const parsed = JSON.parse(sharedDisk.text);
          return { ok: true, exists: true, revisionId: parsed.revisionId, contentHash: parsed.contentHash, exportedAt: parsed.exportedAt };
        }
        if (msg.type === 'sync:native-read') {
          if (!sharedDisk.exists) return { ok: true, exists: false };
          return { ok: true, exists: true, text: sharedDisk.text };
        }
        if (msg.type === 'sync:native-write') {
          sharedDisk.exists = true;
          sharedDisk.text = msg.text;
          return { ok: true, configPath: 'C:\\Users\\wen\\.markpad\\markpad-config.json' };
        }
        return { ok: false };
      }
    }
  };

  if (!globalThis.localStorage) {
    const ls = new Map();
    globalThis.localStorage = {
      getItem: k => ls.get(k) ?? null,
      setItem: (k, v) => ls.set(k, String(v)),
      removeItem: k => ls.delete(k)
    };
  }
  return { sharedDisk, storage };
}

test('New browser automatically adopts existing unified config on startup without overwriting it', async () => {
  const { sharedDisk } = setupChromeEnv({ withNativeHost: true });
  const browserAPayload = createBackupPayload({
    mode: 'independent',
    bookmarks: {
      id: 'mp-root',
      title: '书签栏',
      children: [{ id: 'a1', title: 'FromBrowserA', url: 'https://a.example.com' }]
    }
  });
  sharedDisk.exists = true;
  sharedDisk.text = JSON.stringify(browserAPayload);

  const { SyncManager } = await import('../core/sync/SyncManager.js');
  const manager = new SyncManager();
  manager.config.mode = 'independent';
  await manager.independentStore.replaceTree({
    id: 'mp-root',
    title: '书签栏',
    children: [{ id: 'b1', title: 'EmptyNewBrowser', url: 'https://b.example.com' }]
  });

  await manager.init();

  assert.equal(manager.sharedConfigState, 'connected');
  assert.equal(manager.sharedConfigSyncState, 'idle');
  assert.equal(manager.config.lastSharedConfigRev, browserAPayload.revisionId);

  const tree = await manager.independentStore.load();
  assert.equal(tree.children.length, 1);
  assert.equal(tree.children[0].url, 'https://a.example.com');
  assert.equal(JSON.parse(sharedDisk.text).revisionId, browserAPayload.revisionId);
});

test('SyncManager auto-pulls clean updates from another browser and flags conflict on concurrent edits', async () => {
  const { sharedDisk } = setupChromeEnv({ withNativeHost: true });
  const { SyncManager } = await import('../core/sync/SyncManager.js');

  const manager = new SyncManager();
  manager.config.mode = 'independent';
  await manager.independentStore.replaceTree({
    id: 'mp-root',
    title: '书签栏',
    children: [{ id: '1', title: 'Initial', url: 'https://init.example.com' }]
  });

  // First init creates the unified config automatically
  await manager.init();
  assert.equal(sharedDisk.exists, true);
  assert.equal(manager.sharedConfigState, 'connected');

  // Browser A updates the unified config while Browser B has no local dirty edits
  const updateFromA = createBackupPayload({
    mode: 'independent',
    bookmarks: {
      id: 'mp-root',
      title: '书签栏',
      children: [{ id: '2', title: 'UpdatedByA', url: 'https://updated-a.example.com' }]
    }
  });
  updateFromA.revisionId = 'rev-from-a-2';
  sharedDisk.text = JSON.stringify(updateFromA);

  const checkRes = await manager.checkSharedConfigNow({ silent: true, autoPullIfClean: true });
  assert.equal(checkRes.status, 'auto-pulled');
  assert.equal((await manager.independentStore.load()).children[0].url, 'https://updated-a.example.com');

  // Now Browser A updates again AND Browser B also edits locally -> conflict!
  const updateFromA3 = createBackupPayload({
    mode: 'independent',
    bookmarks: {
      id: 'mp-root',
      title: '书签栏',
      children: [{ id: '3', title: 'FromA3', url: 'https://a3.example.com' }]
    }
  });
  updateFromA3.revisionId = 'rev-from-a-3';
  sharedDisk.text = JSON.stringify(updateFromA3);

  await manager.independentStore.replaceTree({
    id: 'mp-root',
    title: '书签栏',
    children: [{ id: '4', title: 'LocalBEdit', url: 'https://b-edit.example.com' }]
  });
  manager.onLocalMutation('bookmark');

  const writeRes = await manager.syncToSharedConfigNow();
  assert.equal(writeRes.conflict, true);
  assert.equal(manager.sharedConfigSyncState, 'conflict');
  assert.equal(manager.getStatus().health, 'danger');
  assert.equal(JSON.parse(sharedDisk.text).revisionId, 'rev-from-a-3');
});

test('SyncManager degrades silently when native host is unavailable', async () => {
  setupChromeEnv({ withNativeHost: false });
  const { SyncManager } = await import('../core/sync/SyncManager.js');
  const manager = new SyncManager();
  manager.config.mode = 'independent';

  await manager.init();
  assert.equal(manager.sharedConfigState, 'unavailable');
  assert.equal(manager.getStatus().health, 'ok');
});

test('SyncManager.pollSharedConfigOnce auto-pulls MCP config changes and updates mcpRemote status', async () => {
  const { sharedDisk } = setupChromeEnv({ withNativeHost: true });
  const { SyncManager } = await import('../core/sync/SyncManager.js');
  const manager = new SyncManager();
  manager.config.mode = 'independent';
  await manager.independentStore.replaceTree({
    id: 'mp-root',
    title: '书签栏',
    children: [{ id: '1', title: 'Initial', url: 'https://init.example.com' }]
  });

  await manager.init();

  // Simulate MCP writing a new bookmark AND updating mcp-remote.json
  const mcpUpdate = createBackupPayload({
    mode: 'independent',
    bookmarks: {
      id: 'mp-root',
      title: '书签栏',
      children: [{ id: 'mcp-1', title: 'FromMCP', url: 'https://mcp.example.com' }]
    }
  });
  mcpUpdate.revisionId = 'rev-from-mcp-1';
  sharedDisk.text = JSON.stringify(mcpUpdate);

  const origStat = manager.sharedConfig.stat.bind(manager.sharedConfig);
  manager.sharedConfig.stat = async () => ({
    ...(await origStat()),
    mcpRemote: { gistId: 'eac68e93efef1ca470eabf87a26b89fa', lastBackupAt: '2026-12-10T14:48:11.384Z' }
  });

  const pollRes = await manager.pollSharedConfigOnce();
  assert.equal(pollRes.status, 'auto-pulled');
  assert.equal((await manager.independentStore.load()).children[0].url, 'https://mcp.example.com');
  assert.equal(manager.getStatus().mcpRemote?.gistId, 'eac68e93efef1ca470eabf87a26b89fa');
  assert.equal(manager.getStatus().hasBackupProtection, true);
  manager.stopSharedConfigPolling();
});

test('SyncManager emits mcp:lockChanged and blocks BookmarkStore writes while MCP lock is active, then auto-pulls on unlock', async () => {
  const { sharedDisk } = setupChromeEnv({ withNativeHost: true });
  const [{ SyncManager }, { default: EventBus }, { default: BookmarkStore }] = await Promise.all([
    import('../core/sync/SyncManager.js'),
    import('../core/EventBus.js'),
    import('../core/BookmarkStore.js')
  ]);
  const manager = new SyncManager();
  manager.config.mode = 'independent';
  await manager.independentStore.replaceTree({
    id: 'mp-root',
    title: '书签栏',
    children: [{ id: '1', title: 'Initial', url: 'https://init.example.com' }]
  });
  await manager.init();

  const lockEvents = [];
  const off = EventBus.on('mcp:lockChanged', payload => lockEvents.push(payload.locked));

  try {
    let currentLock = { locked: true, operation: 'batch_organize', expiresAt: Date.now() + 10000 };
    const origStat = manager.sharedConfig.stat.bind(manager.sharedConfig);
    manager.sharedConfig.stat = async () => ({
      ...(await origStat()),
      mcpLock: currentLock
    });

    await manager.pollSharedConfigOnce();
    assert.equal(manager.isMcpEditing(), true);
    assert.equal(BookmarkStore.isMcpEditing(), true);
    assert.deepEqual(lockEvents, [true]);

    // BookmarkStore mutations must be blocked while MCP lock is active
    await assert.rejects(() => BookmarkStore.create('mp-root', 'Blocked', 'https://blocked.test/'));

    // Unlock + new config written by MCP
    const updatedByMcp = createBackupPayload({
      mode: 'independent',
      bookmarks: {
        id: 'mp-root',
        title: '书签栏',
        children: [{ id: '2', title: 'AfterUnlock', url: 'https://unlocked.example.com' }]
      }
    });
    updatedByMcp.revisionId = 'rev-unlocked-1';
    sharedDisk.text = JSON.stringify(updatedByMcp);
    currentLock = { locked: false };

    const unlockRes = await manager.pollSharedConfigOnce();
    assert.equal(unlockRes.status, 'auto-pulled');
    assert.equal(manager.isMcpEditing(), false);
    assert.equal(BookmarkStore.isMcpEditing(), false);
    assert.deepEqual(lockEvents, [true, false]);
    assert.equal((await manager.independentStore.load()).children[0].url, 'https://unlocked.example.com');
  } finally {
    off?.();
    manager.stopSharedConfigPolling();
  }
});
