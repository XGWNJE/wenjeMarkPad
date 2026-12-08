import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendQuickBookmarkToTree,
  diffBookmarkTrees,
  extractChromeBookmarkBarTree,
  hashBookmarkTree,
  moveInTree
} from '../core/sync/BookmarkTreeModel.js';
import { computeBookmarkFingerprint } from '../core/sync/BookmarkFingerprint.js';

test('extractChromeBookmarkBarTree only reads the writable bookmarks bar and ignores other bookmarks', () => {
  const chromeTree = [{
    id: '0',
    children: [
      { id: '1', title: '书签栏', folderType: 'bookmarks-bar', children: [{ id: '10', title: 'GitHub', url: 'https://github.com/' }] },
      { id: '2', title: '其他书签', folderType: 'other', children: [{ id: '20', title: 'Secret', url: 'https://secret.example/' }] }
    ]
  }];
  const bar = extractChromeBookmarkBarTree(chromeTree);
  assert.equal(bar.children.length, 1);
  assert.equal(bar.children[0].title, 'GitHub');
});

test('hashBookmarkTree ignores temporary IDs and detects structural/title changes', () => {
  const a = { id: 'mp-root', title: '书签栏', children: [{ id: '1', title: 'A', url: 'https://a.example/' }] };
  const b = { id: 'mp-root', title: '书签栏', children: [{ id: '999', title: 'A', url: 'https://a.example/#top' }] };
  const c = { id: 'mp-root', title: '书签栏', children: [{ id: '1', title: 'B', url: 'https://a.example/' }] };
  assert.equal(hashBookmarkTree(a), hashBookmarkTree(b));
  assert.notEqual(hashBookmarkTree(a), hashBookmarkTree(c));
});

test('diffBookmarkTrees reports added, removed, and modified entries', () => {
  const base = {
    id: 'mp-root',
    title: '书签栏',
    children: [
      { id: '1', title: 'Old', url: 'https://a.example/' },
      { id: '2', title: 'Gone', url: 'https://b.example/' }
    ]
  };
  const next = {
    id: 'mp-root',
    title: '书签栏',
    children: [
      { id: '1', title: 'New', url: 'https://a.example/' },
      { id: '3', title: 'Added', url: 'https://c.example/' }
    ]
  };
  const diff = diffBookmarkTrees(base, next);
  assert.equal(diff.modified.length, 1);
  assert.equal(diff.added.length, 1);
  assert.equal(diff.removed.length, 1);
  assert.equal(diff.totalChanges, 3);
});

test('appendQuickBookmarkToTree deduplicates by normalized URL', () => {
  const tree = { id: 'mp-root', title: '书签栏', children: [] };
  const first = appendQuickBookmarkToTree(tree, 'Example', 'https://example.com/#section');
  assert.equal(first.status, 'created');
  const second = appendQuickBookmarkToTree(first.tree, 'Example 2', 'https://example.com/');
  assert.equal(second.status, 'exists');
});

test('computeBookmarkFingerprint normalizes URLs and folder paths', () => {
  assert.equal(computeBookmarkFingerprint({ title: 'Site', url: 'https://example.com/a#hash' }), 'url:https://example.com/a');
  assert.equal(computeBookmarkFingerprint({ title: 'Work' }, ['Root']), 'folder:root/work');
});

test('moveInTree compensates forward same-folder index and rejects moving folder into itself or descendant', () => {
  const tree = {
    id: 'mp-root',
    title: '书签栏',
    children: [
      { id: 'f1', title: 'A', children: [{ id: 'f1-sub', title: 'Sub', children: [] }] },
      { id: 'b1', title: 'B', url: 'https://b.example/' },
      { id: 'f2', title: 'C', children: [] }
    ]
  };
  const forward = moveInTree(tree, 'f1', 'mp-root', 2);
  assert.deepEqual(forward.tree.children.map(c => c.id), ['b1', 'f1', 'f2']);

  const intoFolder = moveInTree(forward.tree, 'f1', 'f2', undefined);
  assert.deepEqual(intoFolder.tree.children.map(c => c.id), ['b1', 'f2']);
  assert.deepEqual(intoFolder.tree.children[1].children.map(c => c.id), ['f1']);

  assert.throws(() => moveInTree(tree, 'f1', 'f1', undefined), /Cannot move a folder into itself or a subfolder|自身或子文件夹/);
  assert.throws(() => moveInTree(tree, 'f1', 'f1-sub', undefined), /Cannot move a folder into itself or a subfolder|自身或子文件夹/);
});
