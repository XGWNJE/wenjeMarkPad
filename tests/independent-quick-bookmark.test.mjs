import assert from 'node:assert/strict';
import test from 'node:test';
import { createQuickBookmarkAction } from '../core/QuickBookmark.js';
import { INDEPENDENT_TREE_STORAGE_KEY } from '../core/sync/IndependentBookmarkStore.js';

test('QuickBookmark writes to independent store when mode is independent', async () => {
  const stored = {
    markpad_sync_config_v1: { mode: 'independent' },
    [INDEPENDENT_TREE_STORAGE_KEY]: { id: 'mp-root', title: '书签栏', children: [] }
  };
  let chromeCreateCalled = false;
  const api = {
    storage: {
      local: {
        get: async keys => Object.fromEntries([].concat(keys).map(k => [k, stored[k]])),
        set: async values => Object.assign(stored, values)
      }
    },
    bookmarks: {
      search: async () => [],
      getTree: async () => [],
      create: async () => { chromeCreateCalled = true; }
    },
    action: {
      setBadgeBackgroundColor: async () => {},
      setBadgeText: async () => {},
      setTitle: async () => {}
    }
  };

  const quick = createQuickBookmarkAction(api);
  const status1 = await quick.handleClick({ id: 1, url: 'https://example.com/', title: 'Example' });
  assert.equal(status1, 'created');
  assert.equal(chromeCreateCalled, false);
  assert.equal(stored[INDEPENDENT_TREE_STORAGE_KEY].children.length, 1);

  const status2 = await quick.handleClick({ id: 1, url: 'https://example.com/', title: 'Example' });
  assert.equal(status2, 'exists');
});
