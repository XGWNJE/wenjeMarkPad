import assert from 'node:assert/strict';
import test from 'node:test';
import { SYNC_GUARD_STORAGE_KEY } from '../core/sync/ChromeSyncGuard.js';
import { SYNC_CONFIG_KEY, SyncManager } from '../core/sync/SyncManager.js';

function createChromeBookmarkEnv({ initialStorage = {}, initialChromeBar = [] } = {}) {
  const storageData = { ...initialStorage };
  const barChildren = initialChromeBar.map((item, idx) => ({
    id: String(100 + idx),
    parentId: '1',
    index: idx,
    ...item
  }));
  let writeCalls = 0;

  globalThis.localStorage = {
    _data: new Map(),
    getItem(k) { return this._data.has(k) ? this._data.get(k) : null; },
    setItem(k, v) { this._data.set(k, String(v)); },
    removeItem(k) { this._data.delete(k); }
  };

  globalThis.chrome = {
    storage: {
      local: {
        async get(keys) {
          if (typeof keys === 'string') return { [keys]: storageData[keys] };
          const out = {};
          for (const k of Array.isArray(keys) ? keys : Object.keys(keys || {})) {
            out[k] = storageData[k];
          }
          return out;
        },
        async set(obj) {
          Object.assign(storageData, obj);
        }
      }
    },
    bookmarks: {
      async getTree() {
        return [{
          id: '0',
          title: '',
          children: [{
            id: '1',
            title: 'Bookmarks bar',
            folderType: 'bookmarks-bar',
            children: barChildren.map(c => ({ ...c }))
          }]
        }];
      },
      async getChildren(id) {
        return id === '1' ? barChildren.map(c => ({ ...c })) : [];
      },
      async create(node) {
        writeCalls++;
        const created = { id: String(200 + writeCalls), ...node };
        barChildren.push(created);
        return created;
      },
      async update(id, changes) {
        writeCalls++;
        return { id, ...changes };
      },
      async move(id, dest) {
        writeCalls++;
        return { id, ...dest };
      },
      async remove() {
        writeCalls++;
        barChildren.length = 0;
      },
      async removeTree() {
        writeCalls++;
        barChildren.length = 0;
      }
    },
    runtime: {
      sendMessage: async () => ({ available: false })
    }
  };

  return {
    storageData,
    getWriteCalls: () => writeCalls
  };
}

test('SyncManager in independent mode clears stale chromeAlert on init and ignores Chrome bookmark events', async () => {
  const env = createChromeBookmarkEnv({
    initialStorage: {
      [SYNC_CONFIG_KEY]: { mode: 'independent', provider: 'none' },
      [SYNC_GUARD_STORAGE_KEY]: {
        baselineTree: { id: 'mp-root', title: '书签栏', children: [] },
        activeAlert: {
          kind: 'chrome-overwrite',
          diff: { added: [{ title: 'X' }], removed: [{ title: 'Y' }], modified: [], moved: [], totalChanges: 2 }
        }
      }
    },
    initialChromeBar: [{ title: 'ChromeSite', url: 'https://chrome.example/' }]
  });

  const manager = new SyncManager();
  await manager.init();

  assert.equal(manager.chromeBookmarksSupported, true);
  assert.equal(manager.isIndependentMode(), true);
  assert.equal(manager.getStatus().chromeAlert, null);
  assert.equal(env.storageData[SYNC_GUARD_STORAGE_KEY].activeAlert, null);

  await manager._onChromeBookmarkEvent();
  assert.equal(manager.getStatus().chromeAlert, null);

  const res = await manager.resolveChromeOverwrite('restore-local');
  assert.equal(res.ok, true);
  assert.equal(env.getWriteCalls(), 0);
});

test('SyncManager in chrome mode clears and persists activeAlert after restore-local', async () => {
  const env = createChromeBookmarkEnv({
    initialStorage: {
      [SYNC_CONFIG_KEY]: { mode: 'chrome', provider: 'none' },
      [SYNC_GUARD_STORAGE_KEY]: {
        baselineTree: {
          id: 'mp-root',
          title: '书签栏',
          children: [{ id: '1', title: 'LocalOne', url: 'https://local.example/' }]
        },
        activeAlert: {
          kind: 'chrome-overwrite',
          diff: { added: [{ title: 'ChromeOne' }], removed: [{ title: 'LocalOne' }], modified: [], moved: [], totalChanges: 2 }
        }
      }
    },
    initialChromeBar: [{ title: 'ChromeOne', url: 'https://chrome.example/' }]
  });

  const manager = new SyncManager();
  await manager.init();
  assert.ok(manager.getStatus().chromeAlert);

  await manager.resolveChromeOverwrite('restore-local');
  assert.equal(manager.getStatus().chromeAlert, null);
  assert.equal(env.storageData[SYNC_GUARD_STORAGE_KEY].activeAlert, null);

  // 重新初始化模拟刷新页面，告警不得复活
  const reloaded = new SyncManager();
  await reloaded.init();
  assert.equal(reloaded.getStatus().chromeAlert, null);
});
