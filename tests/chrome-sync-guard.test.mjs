import assert from 'node:assert/strict';
import test from 'node:test';
import { ChromeSyncGuard } from '../core/sync/ChromeSyncGuard.js';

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
