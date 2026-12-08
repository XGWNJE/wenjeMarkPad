/**
 * BookmarkTreeModel - 便携书签树模型、哈希、差异对比、Chrome 写回与独立树操作
 */
import { computeBookmarkFingerprint, normalizeBookmarkUrl } from './BookmarkFingerprint.js';
import { t } from '../i18n.js';

export const PORTABLE_ROOT_ID = 'mp-root';
export const PORTABLE_ROOT_TITLE = '书签栏';

function isSafeBookmarkUrl(url) {
  if (typeof url !== 'string') return false;
  try {
    const parsed = new URL(url.trim());
    return ['http:', 'https:', 'file:', 'ftp:'].includes(parsed.protocol);
  } catch {
    return false;
  }
}

export function generatePortableId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `mp_${crypto.randomUUID()}`;
  }
  return `mp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function cloneTree(node) {
  if (!node || typeof node !== 'object') return null;
  const copy = {
    id: String(node.id || generatePortableId()),
    title: String(node.title ?? '')
  };
  if (node.url !== undefined) {
    copy.url = String(node.url);
  } else {
    copy.children = Array.isArray(node.children) ? node.children.map(cloneTree).filter(Boolean) : [];
  }
  return copy;
}

export function createEmptyPortableTree() {
  return {
    id: PORTABLE_ROOT_ID,
    title: PORTABLE_ROOT_TITLE,
    children: []
  };
}

export function findChromeBookmarkBar(chromeTree) {
  const roots = chromeTree?.[0]?.children || [];
  const writable = node => node && node.id && !node.url && !node.unmodifiable;
  const bar = roots.find(node => node.folderType === 'bookmarks-bar' && writable(node));
  return bar || (roots.every(node => !node.folderType) ? roots.find(writable) : null);
}

function toPortableNode(node) {
  if (!node || typeof node !== 'object') return null;
  if (node.url) {
    return {
      id: String(node.id || generatePortableId()),
      title: String(node.title ?? ''),
      url: String(node.url)
    };
  }
  return {
    id: String(node.id || generatePortableId()),
    title: String(node.title ?? ''),
    children: Array.isArray(node.children) ? node.children.map(toPortableNode).filter(Boolean) : []
  };
}

/**
 * 仅提取 Chrome 书签栏子树，绝不触碰「其他书签」或「移动设备书签」。
 */
export function extractChromeBookmarkBarTree(chromeTree) {
  const bar = findChromeBookmarkBar(chromeTree);
  if (!bar) return createEmptyPortableTree();
  return {
    id: PORTABLE_ROOT_ID,
    title: String(bar.title || PORTABLE_ROOT_TITLE),
    children: Array.isArray(bar.children) ? bar.children.map(toPortableNode).filter(Boolean) : []
  };
}

export function normalizePortableTree(tree) {
  if (!tree || typeof tree !== 'object') return createEmptyPortableTree();
  const seenIds = new Set([PORTABLE_ROOT_ID]);
  const normalizeNode = (node) => {
    if (!node || typeof node !== 'object') return null;
    let id = String(node.id || '').trim();
    if (!id || seenIds.has(id)) {
      id = generatePortableId();
    }
    seenIds.add(id);
    const title = String(node.title ?? '');
    if (node.url !== undefined) {
      const url = String(node.url).trim();
      if (!isSafeBookmarkUrl(url)) return null;
      return { id, title, url };
    }
    const children = Array.isArray(node.children) ? node.children.map(normalizeNode).filter(Boolean) : [];
    return { id, title, children };
  };
  return {
    id: PORTABLE_ROOT_ID,
    title: String(tree.title || PORTABLE_ROOT_TITLE),
    children: Array.isArray(tree.children) ? tree.children.map(normalizeNode).filter(Boolean) : []
  };
}

function fnv1aUpdate(hash, str) {
  let h = hash >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * 确定性内容哈希：忽略临时 ID，只基于结构、顺序、标题和 URL 计算。
 */
export function hashBookmarkTree(tree) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const walk = (node, depth) => {
    if (!node) return;
    const token = node.url
      ? `B|${depth}|${node.title || ''}|${normalizeBookmarkUrl(node.url)}\n`
      : `F|${depth}|${node.title || ''}|${node.children?.length || 0}\n`;
    h1 = fnv1aUpdate(h1, token);
    h2 = fnv1aUpdate(h2, token.split('').reverse().join(''));
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child, depth + 1);
    }
  };
  walk(tree || createEmptyPortableTree(), 0);
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

export function countTreeStats(tree) {
  let bookmarkCount = 0;
  let folderCount = 0;
  const walk = (node, isRoot) => {
    if (!node) return;
    if (node.url) {
      bookmarkCount++;
      return;
    }
    if (!isRoot) folderCount++;
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child, false);
    }
  };
  walk(tree, true);
  return { bookmarkCount, folderCount };
}

function flattenForDiff(tree) {
  const entries = [];
  const walk = (node, ancestors) => {
    if (!node || !Array.isArray(node.children)) return;
    node.children.forEach((child, index) => {
      const fp = computeBookmarkFingerprint(child, ancestors) || `${child.url ? 'url' : 'folder'}:${child.title}:${index}`;
      const path = ancestors.join(' / ');
      entries.push({
        fp,
        id: child.id,
        title: child.title || '',
        url: child.url || '',
        isFolder: !child.url,
        path,
        index
      });
      if (!child.url) {
        walk(child, [...ancestors, child.title || '']);
      }
    });
  };
  walk(tree, []);
  return entries;
}

export function diffBookmarkTrees(baseTree, nextTree) {
  const baseEntries = flattenForDiff(baseTree || createEmptyPortableTree());
  const nextEntries = flattenForDiff(nextTree || createEmptyPortableTree());

  const baseMap = new Map();
  for (const item of baseEntries) {
    if (!baseMap.has(item.fp)) baseMap.set(item.fp, []);
    baseMap.get(item.fp).push(item);
  }

  const nextMap = new Map();
  for (const item of nextEntries) {
    if (!nextMap.has(item.fp)) nextMap.set(item.fp, []);
    nextMap.get(item.fp).push(item);
  }

  const added = [];
  const removed = [];
  const modified = [];
  const moved = [];

  for (const [fp, nextList] of nextMap.entries()) {
    const baseList = baseMap.get(fp) || [];
    const common = Math.min(baseList.length, nextList.length);
    for (let i = 0; i < common; i++) {
      const b = baseList[i];
      const n = nextList[i];
      if (b.title !== n.title) {
        modified.push({ fp, title: n.title, oldTitle: b.title, url: n.url, isFolder: n.isFolder, path: n.path });
      } else if (b.path !== n.path || b.index !== n.index) {
        moved.push({ fp, title: n.title, url: n.url, isFolder: n.isFolder, path: n.path, oldPath: b.path });
      }
    }
    for (let i = common; i < nextList.length; i++) {
      const n = nextList[i];
      added.push({ fp, title: n.title, url: n.url, isFolder: n.isFolder, path: n.path });
    }
  }

  for (const [fp, baseList] of baseMap.entries()) {
    const nextList = nextMap.get(fp) || [];
    for (let i = nextList.length; i < baseList.length; i++) {
      const b = baseList[i];
      removed.push({ fp, title: b.title, url: b.url, isFolder: b.isFolder, path: b.path });
    }
  }

  const totalChanges = added.length + removed.length + modified.length + moved.length;
  return {
    added,
    removed,
    modified,
    moved,
    totalChanges,
    identical: totalChanges === 0 && hashBookmarkTree(baseTree) === hashBookmarkTree(nextTree)
  };
}

/**
 * 将便携书签树写回 Chrome 书签栏（仅操作书签栏子节点，绝不触碰其他书签）。
 * 返回 oldId -> newId 映射，供自定义图标重绑。
 */
export async function applyTreeToChromeBookmarkBar(chromeBookmarksApi, portableTree) {
  const tree = await chromeBookmarksApi.getTree();
  const bar = findChromeBookmarkBar(tree);
  if (!bar) throw new Error(t('errTreeBarNotWritable'));

  const existing = await chromeBookmarksApi.getChildren(bar.id);
  for (const child of existing) {
    if (child.url) {
      await chromeBookmarksApi.remove(child.id);
    } else {
      await chromeBookmarksApi.removeTree(child.id);
    }
  }

  const idMap = new Map();
  const normalized = normalizePortableTree(portableTree);

  const writeChildren = async (parentId, children) => {
    for (let i = 0; i < children.length; i++) {
      const item = children[i];
      if (item.url) {
        const created = await chromeBookmarksApi.create({
          parentId,
          index: i,
          title: item.title,
          url: item.url
        });
        if (created?.id) idMap.set(item.id, created.id);
      } else {
        const created = await chromeBookmarksApi.create({
          parentId,
          index: i,
          title: item.title
        });
        if (created?.id) {
          idMap.set(item.id, created.id);
          if (Array.isArray(item.children) && item.children.length) {
            await writeChildren(created.id, item.children);
          }
        }
      }
    }
  };

  await writeChildren(bar.id, normalized.children || []);
  return { barId: bar.id, idMap };
}

// ========== 独立书签树内存操作 ==========

export function findNodeInTree(tree, id) {
  if (!tree) return null;
  if (String(tree.id) === String(id)) return tree;
  if (Array.isArray(tree.children)) {
    for (const child of tree.children) {
      const found = findNodeInTree(child, id);
      if (found) return found;
    }
  }
  return null;
}

export function findParentInTree(tree, id) {
  if (!tree || !Array.isArray(tree.children)) return null;
  for (let i = 0; i < tree.children.length; i++) {
    const child = tree.children[i];
    if (String(child.id) === String(id)) return { parent: tree, index: i, node: child };
    const nested = findParentInTree(child, id);
    if (nested) return nested;
  }
  return null;
}

export function getChildrenInTree(tree, parentId) {
  const target = findNodeInTree(tree, parentId);
  if (!target || target.url) return [];
  return (target.children || []).map((child, index) => ({
    ...child,
    parentId: String(target.id),
    index
  }));
}

export function createInTree(tree, parentId, title, url) {
  const next = cloneTree(tree || createEmptyPortableTree());
  const parent = findNodeInTree(next, parentId || PORTABLE_ROOT_ID);
  if (!parent || parent.url) throw new Error(t('errTreeTargetFolderMissing'));
  const node = url
    ? { id: generatePortableId(), title: String(title ?? ''), url: String(url) }
    : { id: generatePortableId(), title: String(title ?? ''), children: [] };
  parent.children.push(node);
  return {
    tree: next,
    node: { ...node, parentId: String(parent.id), index: parent.children.length - 1 }
  };
}

export function updateInTree(tree, id, title, url) {
  const next = cloneTree(tree || createEmptyPortableTree());
  const node = findNodeInTree(next, id);
  if (!node) throw new Error(t('errTreeNodeMissing'));
  node.title = String(title ?? '');
  if (url !== undefined && node.url !== undefined) {
    node.url = String(url);
  }
  return { tree: next, node };
}

export function moveInTree(tree, id, parentId, index) {
  const next = cloneTree(tree || createEmptyPortableTree());
  const source = findParentInTree(next, id);
  if (!source) throw new Error(t('errTreeMoveSourceMissing'));
  const targetParent = findNodeInTree(next, parentId);
  if (!targetParent || targetParent.url) throw new Error(t('errTreeTargetFolderMissing'));
  if (String(source.node.id) === String(targetParent.id) || findNodeInTree(source.node, targetParent.id)) {
    throw new Error(t('errTreeMoveIntoSelf'));
  }

  const oldParentId = String(source.parent.id);
  const oldIndex = source.index;
  let targetIndex = index === undefined ? undefined : Number(index);
  if (targetIndex !== undefined && oldParentId === String(targetParent.id) && oldIndex < targetIndex) {
    targetIndex -= 1;
  }
  source.parent.children.splice(oldIndex, 1);

  const boundedIndex = targetIndex === undefined
    ? targetParent.children.length
    : Math.max(0, Math.min(targetParent.children.length, targetIndex));
  targetParent.children.splice(boundedIndex, 0, source.node);

  return {
    tree: next,
    node: source.node,
    moveInfo: { parentId: String(targetParent.id), index: boundedIndex, oldParentId, oldIndex }
  };
}

export function removeInTree(tree, id) {
  const next = cloneTree(tree || createEmptyPortableTree());
  const found = findParentInTree(next, id);
  if (!found) throw new Error(t('errTreeDeleteMissing'));
  found.parent.children.splice(found.index, 1);
  return {
    tree: next,
    removeInfo: { parentId: String(found.parent.id), index: found.index, node: found.node }
  };
}

export function hasUrlInTree(tree, url) {
  const target = normalizeBookmarkUrl(url);
  if (!target) return false;
  const walk = (node) => {
    if (!node) return false;
    if (node.url && (node.url === url || normalizeBookmarkUrl(node.url) === target)) return true;
    return Array.isArray(node.children) && node.children.some(walk);
  };
  return walk(tree);
}

export function appendQuickBookmarkToTree(tree, title, url) {
  const base = tree ? normalizePortableTree(tree) : createEmptyPortableTree();
  if (hasUrlInTree(base, url)) {
    return { status: 'exists', tree: base, node: null };
  }
  const { tree: next, node } = createInTree(base, PORTABLE_ROOT_ID, title, url);
  return { status: 'created', tree: next, node };
}
