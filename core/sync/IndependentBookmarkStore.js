/**
 * IndependentBookmarkStore - MarkPad 独立书签库（持久化在 chrome.storage.local）
 */
import {
  PORTABLE_ROOT_ID,
  cloneTree,
  createEmptyPortableTree,
  createInTree,
  findNodeInTree,
  getChildrenInTree,
  moveInTree,
  normalizePortableTree,
  removeInTree,
  updateInTree
} from './BookmarkTreeModel.js';

export const INDEPENDENT_TREE_STORAGE_KEY = 'markpad_independent_tree_v1';

export class IndependentBookmarkStore {
  constructor(storageArea = null) {
    this.storageArea = storageArea || globalThis.chrome?.storage?.local || null;
    this.tree = null;
  }

  _getStorage() {
    return this.storageArea || globalThis.chrome?.storage?.local || null;
  }

  async load() {
    const storage = this._getStorage();
    if (!storage) {
      this.tree = this.tree || createEmptyPortableTree();
      return this.tree;
    }
    try {
      const result = await storage.get(INDEPENDENT_TREE_STORAGE_KEY);
      const raw = result?.[INDEPENDENT_TREE_STORAGE_KEY];
      this.tree = raw ? normalizePortableTree(raw) : createEmptyPortableTree();
    } catch {
      this.tree = this.tree || createEmptyPortableTree();
    }
    return this.tree;
  }

  async _save(nextTree) {
    this.tree = normalizePortableTree(nextTree);
    const storage = this._getStorage();
    if (storage) {
      await storage.set({ [INDEPENDENT_TREE_STORAGE_KEY]: this.tree });
    }
    return this.tree;
  }

  invalidateCache() {
    this.tree = null;
  }

  async getTree() {
    const root = await this.load();
    return [{ id: '0', children: [cloneTree(root)] }];
  }

  async getRootFolderIds() {
    return { bookmarkBar: PORTABLE_ROOT_ID, other: null };
  }

  async getNode(nodeId) {
    const root = await this.load();
    return cloneTree(findNodeInTree(root, nodeId));
  }

  async getChildren(parentId) {
    const root = await this.load();
    return getChildrenInTree(root, parentId);
  }

  async getFolderChildCountMap() {
    const root = await this.load();
    const counts = new Map();
    const walk = (node) => {
      if (!node || node.url) return;
      counts.set(String(node.id), Array.isArray(node.children) ? node.children.length : 0);
      node.children?.forEach(walk);
    };
    walk(root);
    return counts;
  }

  async getFolderTree(excludeId = null) {
    const root = await this.load();
    const walk = (node, path) => {
      if (!node || node.url) return null;
      if (excludeId && String(node.id) === String(excludeId)) return null;
      const currentPath = path ? `${path} / ${node.title}` : node.title;
      const children = (node.children || [])
        .filter(child => !child.url)
        .map(child => walk(child, currentPath))
        .filter(Boolean);
      return { id: String(node.id), title: node.title, path: currentPath, children };
    };
    const item = walk(root, '');
    return item ? [item] : [];
  }

  async create(parentId, title, url) {
    const root = await this.load();
    const { tree, node } = createInTree(root, parentId, title, url);
    await this._save(tree);
    return node;
  }

  async update(id, title, url) {
    const root = await this.load();
    const { tree, node } = updateInTree(root, id, title, url);
    await this._save(tree);
    return node;
  }

  async move(id, parentId, index) {
    const root = await this.load();
    const { tree, node, moveInfo } = moveInTree(root, id, parentId, index);
    await this._save(tree);
    return { node, moveInfo };
  }

  async remove(id) {
    const root = await this.load();
    const { tree, removeInfo } = removeInTree(root, id);
    await this._save(tree);
    return removeInfo;
  }

  async replaceTree(nextTree) {
    return await this._save(nextTree);
  }
}
