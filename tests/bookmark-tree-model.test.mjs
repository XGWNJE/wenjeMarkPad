import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendQuickBookmarkToTree,
  diffBookmarkTrees,
  extractChromeBookmarkBarTree,
  hashBookmarkTree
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
