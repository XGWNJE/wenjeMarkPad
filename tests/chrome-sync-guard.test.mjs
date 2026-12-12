import assert from 'node:assert/strict';
import test from 'node:test';
import { ChromeSyncGuard, SYNC_GUARD_STORAGE_KEY } from '../core/sync/ChromeSyncGuard.js';

function makeMemoryStorage(initial = {}) {
  const store = { ...initial };
  return {
    store,
    async get(keys) {
      if (typeof keys === 'string') return { [keys]: store[keys] };
      const out = {};
      for (const k of Array.isArray(keys) ? keys : Object.keys(keys || {})) {
        out[k] = store[k];
      }
      return out;
    },
    async set(obj) {
      Object.assign(store, obj);
    }
  };
}

function makeTree(items) {
  return {
    id: 'mp-root',
    title: '书签栏',
    children: items.map((item, i) => ({ id: String(i + 1), ...item }))
  };
}

test('ChromeSyncGuard silently accepts 1 unrelated external addition', async () => {
  const guard = new ChromeSyncGuard();
  const base = makeTree([{ title: 'A', url: 'https://a.example/' }]);
  await guard.updateBaseline(base);

  const next = makeTree([
    { title: 'A', url: 'https://a.example/' },
    { title: 'B', url: 'https://b.example/' }
  ]);
  let snapped = 0;
  const res = await guard.handleExternalChange(next, { saveSnapshot: async () => { snapped++; } });
  assert.equal(res.status, 'silent');
  assert.equal(snapped, 1);
  assert.equal(guard.state.activeAlert, null);
});

test('ChromeSyncGuard raises alert when external change touches a recent local edit', async () => {
  const guard = new ChromeSyncGuard();
  const base = makeTree([{ title: 'LocalEdited', url: 'https://a.example/' }]);
  await guard.updateBaseline(base);
  guard.beginLocalWrite();
  guard.endLocalWrite({ action: 'update', title: 'LocalEdited', url: 'https://a.example/' });

  const reverted = makeTree([{ title: 'OldChromeTitle', url: 'https://a.example/' }]);
  const res = await guard.handleExternalChange(reverted);
  assert.equal(res.status, 'alert');
  assert.equal(guard.state.activeAlert.kind, 'chrome-overwrite');
  // 基准快照必须被冻结，不能被外部覆盖
  assert.equal(guard.prepareRestoreBaseline().children[0].title, 'LocalEdited');
});

test('ChromeSyncGuard clearAlert persists to storage and auto-heals when tree matches baseline', async () => {
  const storage = makeMemoryStorage();
  const guard = new ChromeSyncGuard(storage);
  const base = makeTree([{ title: 'A', url: 'https://a.example/' }]);
  await guard.updateBaseline(base);
  guard.beginLocalWrite();
  guard.endLocalWrite({ action: 'update', title: 'A', url: 'https://a.example/' });

  await guard.handleExternalChange(makeTree([{ title: 'Changed', url: 'https://a.example/' }]));
  assert.ok(storage.store[SYNC_GUARD_STORAGE_KEY].activeAlert);

  await guard.clearAlert();
  const reloaded = new ChromeSyncGuard(storage);
  await reloaded.load();
  assert.equal(reloaded.state.activeAlert, null);

  // 模拟旧版本残留 activeAlert，但实际树已与基准一致
  await reloaded.handleExternalChange(makeTree([{ title: 'Changed', url: 'https://a.example/' }]));
  assert.ok(reloaded.state.activeAlert);
  const healed = await reloaded.handleExternalChange(base);
  assert.equal(healed.status, 'unchanged');
  assert.equal(healed.alert, null);
  assert.equal(storage.store[SYNC_GUARD_STORAGE_KEY].activeAlert, null);
});

test('ChromeSyncGuard shares write lock across instances and syncs baseline after local write', async () => {
  const storage = makeMemoryStorage();
  const guardA = new ChromeSyncGuard(storage);
  const guardB = new ChromeSyncGuard(storage);
  const base = makeTree([{ title: 'A', url: 'https://a.example/' }]);
  await guardA.updateBaseline(base);

  guardA.beginLocalWrite();
  await new Promise(r => setTimeout(r, 0));
  assert.equal(await guardB.isAnyLocalWriteActive(), true);

  guardA.endLocalWrite({ action: 'create', title: 'B', url: 'https://b.example/' });
  const updated = makeTree([
    { title: 'A', url: 'https://a.example/' },
    { title: 'B', url: 'https://b.example/' }
  ]);
  const synced = await guardA.syncBaselineAfterLocalWrite(updated);
  assert.equal(synced, true);
  assert.equal(guardA.state.baselineTree.children.length, 2);

  // 存在未决告警时，syncBaselineAfterLocalWrite 不得覆盖冻结基准
  guardA.state.activeAlert = { kind: 'chrome-overwrite' };
  const blocked = await guardA.syncBaselineAfterLocalWrite(base);
  assert.equal(blocked, false);
  assert.equal(guardA.state.baselineTree.children.length, 2);
});
