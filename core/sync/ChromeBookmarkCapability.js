/**
 * ChromeBookmarkCapability - 探测当前浏览器是否具备可调用、可对齐的原生书签 API。
 */

export function findWritableBookmarkBar(tree) {
  if (!Array.isArray(tree) || !tree.length) return null;
  const roots = tree[0]?.children || [];
  const writable = node => Boolean(node && node.id && !node.url && !node.unmodifiable);
  const bar = roots.find(node => node.folderType === 'bookmarks-bar' && writable(node));
  return bar || (roots.every(node => !node.folderType) ? roots.find(writable) : null);
}

export async function detectChromeBookmarksCapability(chromeApi = globalThis.chrome) {
  const bm = chromeApi?.bookmarks;
  const required = ['getTree', 'create', 'update', 'move', 'remove', 'removeTree'];
  if (!bm || required.some(method => typeof bm[method] !== 'function')) {
    return { available: false, reason: 'api-missing' };
  }
  try {
    const tree = await bm.getTree();
    const bar = findWritableBookmarkBar(tree);
    if (!bar) {
      return { available: false, reason: 'no-writable-bar' };
    }
    return { available: true, bookmarkBarId: String(bar.id) };
  } catch {
    return { available: false, reason: 'get-tree-failed' };
  }
}
