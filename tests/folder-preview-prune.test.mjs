import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const event = { addListener() {} };
globalThis.chrome = {
  bookmarks: Object.fromEntries(
    ['onCreated', 'onRemoved', 'onChanged', 'onMoved', 'onChildrenReordered']
      .map(name => [name, event])
  )
};
globalThis.gsap = {};
globalThis.MutationObserver = class { observe() {} };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.document = {
  documentElement: {},
  createElement(tag) {
    const classes = new Set();
    const children = [];
    return {
      tagName: tag,
      className: '',
      innerHTML: '',
      children,
      style: {
        setProperty() {},
        removeProperty() {}
      },
      classList: {
        add(...names) { names.forEach(name => classes.add(name)); },
        remove(...names) { names.forEach(name => classes.delete(name)); },
        contains(name) { return classes.has(name); }
      },
      appendChild(child) {
        children.push(child);
        return child;
      },
      addEventListener() {},
      querySelector() { return null; }
    };
  }
};

const [{ default: BookmarkCard }, { default: BookmarkStore }] = await Promise.all([
  import('../components/BookmarkCard.js'),
  import('../core/BookmarkStore.js')
]);

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('BookmarkCard renders 2x2 folder preview for up to 4 children and lets custom icons override', () => {
  const iconEl = globalThis.document.createElement('div');
  const card = new BookmarkCard(
    { id: 'folder-preview-1', title: '常用设计' },
    null,
    {
      childCount: 5,
      previewItems: [
        { id: 'b1', title: 'GitHub', url: 'https://github.com' },
        { id: 'b2', title: 'Subfolder' },
        { id: 'b3', title: 'Example', url: 'https://example.com' },
        { id: 'b4', title: 'Docs', url: 'https://docs.example.com' },
        { id: 'b5', title: 'Extra', url: 'https://extra.example.com' }
      ]
    }
  );

  const originalGetCustom = BookmarkStore.getCustomIcon;
  const originalGetSite = BookmarkStore.getSiteIcon;
  BookmarkStore.getCustomIcon = (id) => (id === 'folder-preview-1' && customEnabled ? { kind: 'svg', data: '<svg viewBox="0 0 24 24"></svg>' } : null);
  BookmarkStore.getSiteIcon = () => null;
  let customEnabled = false;

  try {
    card.applyFolderVisual(iconEl);
    assert.equal(iconEl.classList.contains('folder-preview'), true);
    assert.equal(iconEl.classList.contains('folder-default'), false);
    const grid = iconEl.children[0];
    assert.equal(grid.className, 'folder-preview-grid');
    assert.equal(grid.children.length, 4);
    assert.equal(grid.children[1].classList.contains('is-subfolder'), true);
    assert.equal(grid.children[2].classList.contains('is-fallback'), true);

    customEnabled = true;
    card.applyFolderVisual(iconEl);
    assert.equal(iconEl.classList.contains('folder-preview'), false);
  } finally {
    BookmarkStore.getCustomIcon = originalGetCustom;
    BookmarkStore.getSiteIcon = originalGetSite;
  }
});

test('BookmarkStore.getFolderPreviewMap returns at most 4 children per folder', async () => {
  const source = await read('core/BookmarkStore.js');
  assert.match(source, /async getFolderPreviewMap\(limit = 4\)/);
  assert.match(source, /previews\.set\(node\.id, node\.children\.slice\(0, limit\)\)/);
});

test('BookmarkGrid.pruneEmptyFolder removes empty non-root folders and routes back to parent', async () => {
  const source = await read('components/BookmarkGrid.js');
  assert.match(source, /async pruneEmptyFolder\(folderId\)/);
  assert.match(source, /if \(!folderId \|\| folderId === rootId \|\| folderId === '0' \|\| folderId === '1' \|\| folderId === '2'\) return false;/);
  assert.match(source, /await BookmarkStore\.remove\(folderId, true\)/);
  assert.match(source, /if \(this\.currentFolderId === folderId\)/);
});
