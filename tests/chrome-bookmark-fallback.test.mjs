import assert from 'node:assert/strict';
import test from 'node:test';
import { createQuickBookmarkAction } from '../core/QuickBookmark.js';
import { detectChromeBookmarksCapability } from '../core/sync/ChromeBookmarkCapability.js';
import { INDEPENDENT_TREE_STORAGE_KEY } from '../core/sync/IndependentBookmarkStore.js';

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

test('detectChromeBookmarksCapability detects missing API, getTree failure, and unmodifiable bar', async () => {
  assert.deepEqual(await detectChromeBookmarksCapability({}), { available: false, reason: 'api-missing' });

  const failingApi = {
    bookmarks: {
      getTree: async () => { throw new Error('Bookmarks disabled'); },
      create: async () => {},
      update: async () => {},
      move: async () => {},
      remove: async () => {},
      removeTree: async () => {}
    }
  };
  assert.deepEqual(await detectChromeBookmarksCapability(failingApi), { available: false, reason: 'get-tree-failed' });

  const readOnlyApi = {
    bookmarks: {
      ...failingApi.bookmarks,
      getTree: async () => [{
        id: '0',
        children: [{ id: '1', title: 'Bookmarks Bar', folderType: 'bookmarks-bar', unmodifiable: 'managed', children: [] }]
      }]
    }
  };
  assert.deepEqual(await detectChromeBookmarksCapability(readOnlyApi), { available: false, reason: 'no-writable-bar' });
});

test('SyncManager locks independent mode when browser cannot align native bookmarks', async () => {
  const storage = createMemoryStorage({ markpad_sync_config_v1: { mode: 'chrome' } });
  globalThis.chrome = {
    bookmarks: undefined,
    storage: { local: storage },
    runtime: {
      sendMessage: async () => ({ ok: false, unavailable: true })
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

  const { SyncManager } = await import('../core/sync/SyncManager.js');
  const manager = new SyncManager();
  assert.equal(manager.config.mode, 'independent');

  await manager.init();
  const status = manager.getStatus();
  assert.equal(status.chromeBookmarksSupported, false);
  assert.equal(status.mode, 'independent');
  assert.equal(manager.isIndependentMode(), true);

  await assert.rejects(() => manager.switchMode('chrome'), /does not support native bookmarks|不支持调用或对齐原生书签/);
  await assert.rejects(() => manager.pullFromChromeToIndependent(), /does not support native bookmarks|不支持调用或对齐原生书签/);
  await assert.rejects(() => manager.pushIndependentToChrome(), /does not support native bookmarks|不支持调用或对齐原生书签/);
});

test('QuickBookmark falls back to independent store when chrome.bookmarks is unavailable', async () => {
  const stored = {
    markpad_sync_config_v1: { mode: 'chrome' },
    [INDEPENDENT_TREE_STORAGE_KEY]: { id: 'mp-root', title: '书签栏', children: [] }
  };
  const api = {
    storage: {
      local: {
        get: async keys => Object.fromEntries([].concat(keys).map(k => [k, stored[k]])),
        set: async values => Object.assign(stored, values)
      }
    },
    bookmarks: null,
    action: {
      setBadgeBackgroundColor: async () => {},
      setBadgeText: async () => {},
      setTitle: async () => {}
    }
  };

  const quick = createQuickBookmarkAction(api);
  const status = await quick.handleClick({ id: 1, url: 'https://fallback.example.com/', title: 'Fallback' });
  assert.equal(status, 'created');
  assert.equal(stored[INDEPENDENT_TREE_STORAGE_KEY].children.length, 1);
  assert.equal(stored[INDEPENDENT_TREE_STORAGE_KEY].children[0].url, 'https://fallback.example.com/');
});
