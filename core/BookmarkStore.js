/**
 * BookmarkStore - 数据层：封装 chrome.bookmarks API + 事件监听
 */
import EventBus from './EventBus.js';
import { resolveSiteIcon as resolveSiteIconResource } from './icons/SiteIconResolver.js';
import { normalizeIconBackground } from './icons/IconBackground.js';
import { t } from './i18n.js';

const CUSTOM_ICON_STORAGE_KEY = 'custom_icon_cache';
const CUSTOM_ICON_FINGERPRINT_KEY = 'custom_icon_fingerprints_v1';
// v3 把网站图标的字节直接存成本地 data URL；v2 只存第三方 URL，每次渲染都要重新联网。
const SITE_ICON_STORAGE_KEY = 'site_icon_cache_v3';
const LEGACY_SITE_ICON_STORAGE_KEYS = ['site_icon_cache_v2'];
const SITE_ICON_BACKGROUND_STORAGE_KEY = 'site_icon_background_cache_v1';
const SITE_ICON_BG_FINGERPRINT_KEY = 'site_icon_background_fingerprints_v1';
// 取不到图标时按失败原因退避重试：网络抖动只影响很短时间，站点图标本身不可用才拉长间隔。
const SITE_ICON_RETRY_DELAYS = { unreachable: 2 * 60 * 1000, unreadable: 2 * 60 * 1000, unusable: 6 * 60 * 60 * 1000 };
const SITE_ICON_FAILURE_KINDS = Object.freeze(Object.keys(SITE_ICON_RETRY_DELAYS));
const SITE_ICON_RETRY_MAX_DELAY = 24 * 60 * 60 * 1000;
// 序列化后允许占用的字符上限，超出后淘汰最久未使用的条目；写入超限时按半预算重试。
const SITE_ICON_CACHE_MAX_CHARS = 2_000_000;
const SITE_ICON_CACHE_MIN_CHARS = 200_000;
// 一批图标同时解析时合并写入，避免整份缓存被反复序列化和写入。
const SITE_ICON_SAVE_DELAY = 300;

class BookmarkStore {
  constructor() {
    // 缓存
    this.cache = new Map();
    this.tree = null;
    this.cacheGeneration = 0;

    // 网站声明图标缓存：按完整书签 URL 缓存本地字节，避免同域页面串图标。
    this.siteIcons = null;
    this.siteIconStorageKey = SITE_ICON_STORAGE_KEY;
    // 网站图标的显示背景按书签保存，不会把网站图标转换为自定义图标。
    this.siteIconBackgrounds = null;
    this.siteIconBackgroundStorageKey = SITE_ICON_BACKGROUND_STORAGE_KEY;
    // 用户自定义图标缓存
    this.customIconStorageKey = CUSTOM_ICON_STORAGE_KEY;
    this.customIconFingerprintKey = CUSTOM_ICON_FINGERPRINT_KEY;
    this.siteIconBgFingerprintKey = SITE_ICON_BG_FINGERPRINT_KEY;
    this.customIcons = null; // 延迟加载
    this.customIconFingerprints = null;
    this.siteIconBackgroundFingerprints = null;
    this.syncBridge = null;
    this.storageInitialized = false;
    this.siteIconPending = new Map();
    this.siteIconEpochs = new Map();
    this.siteIconSaveTimer = null;
    this.siteIconBudget = SITE_ICON_CACHE_MAX_CHARS;
    this._pendingStorageWrites = new Map();
    this.flushSiteIconsOnHide();

    // 监听 Chrome 书签变更
    this.setupListeners();
  }

  setSyncBridge(bridge) {
    this.syncBridge = bridge || null;
    this.invalidateCache();
  }

  isMcpEditing() {
    return Boolean(this.syncBridge?.isMcpEditing?.());
  }

  _computeFingerprint(bookmark) {
    if (!bookmark) return null;
    if (bookmark.url) {
      try {
        const parsed = new URL(String(bookmark.url).trim());
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          parsed.hash = '';
          return `url:${parsed.href}`;
        }
        return `url:${parsed.href}`;
      } catch {
        const raw = String(bookmark.url).trim();
        return raw ? `url:${raw}` : null;
      }
    }
    const title = String(bookmark.title ?? '').trim().toLowerCase();
    return title ? `folder:${title}` : null;
  }

  async initStorage() {
    if (this.storageInitialized) return;
    await this._dropLegacySiteIcons();
    this.siteIcons = await this._loadSiteIconsFromStorage();
    this.siteIconBackgrounds = await this._loadMapFromStorage(this.siteIconBackgroundStorageKey);
    this.customIcons = await this._loadMapFromStorage(this.customIconStorageKey);
    this.customIconFingerprints = await this._loadMapFromStorage(this.customIconFingerprintKey);
    this.siteIconBackgroundFingerprints = await this._loadMapFromStorage(this.siteIconBgFingerprintKey);
    this.storageInitialized = true;

    try {
      chrome.storage?.onChanged?.addListener?.((changes, areaName) => {
        if (areaName !== 'local' || !changes) return;
        if (changes?.markpad_independent_tree_v1 && this.syncBridge?.isIndependentMode?.()) {
          this.syncBridge.independentStore?.invalidateCache?.();
          this.invalidateCache();
          EventBus.emit('created', { fromStorage: true });
        }
        const iconStorageTargets = [
          [this.customIconStorageKey, 'customIcons'],
          [this.customIconFingerprintKey, 'customIconFingerprints'],
          [this.siteIconBackgroundStorageKey, 'siteIconBackgrounds'],
          [this.siteIconBgFingerprintKey, 'siteIconBackgroundFingerprints'],
          [this.siteIconStorageKey, 'siteIcons']
        ];
        let iconDataUpdated = false;
        for (const [key, prop] of iconStorageTargets) {
          if (!Object.hasOwn(changes, key)) continue;
          if (this._consumePendingStorageWrite(key)) continue;
          this[prop] = new Map(Object.entries(changes[key]?.newValue || {}));
          iconDataUpdated = true;
        }
        if (iconDataUpdated) {
          EventBus.emit('icons:styleChanged');
        }
      });
    } catch {}
  }

  /**
   * 网站图标缓存只以 chrome.storage.local 为准。v2 只保存远程 URL，已淘汰或已清除的
   * 条目还可能留在 localStorage 镜像里，升级时一并清除，避免过期副本把它们合并回来。
   */
  async _dropLegacySiteIcons() {
    let stored = {};
    try {
      stored = await chrome.storage.local.get(LEGACY_SITE_ICON_STORAGE_KEYS);
    } catch (error) {
      console.warn('[MarkPad] 读取旧图标缓存失败', error);
    }
    for (const key of LEGACY_SITE_ICON_STORAGE_KEYS) {
      if (!stored?.[key]) continue;
      try {
        await chrome.storage.local.remove(key);
      } catch (error) {
        console.warn(`[MarkPad] 清理旧图标缓存 ${key} 失败`, error);
      }
    }
    for (const key of [...LEGACY_SITE_ICON_STORAGE_KEYS, this.siteIconStorageKey]) {
      try {
        if (localStorage.getItem(key) !== null) localStorage.removeItem(key);
      } catch (error) {
        console.warn(`[MarkPad] 清理图标缓存镜像 ${key} 失败`, error);
      }
    }
  }

  async _loadSiteIconsFromStorage() {
    let stored = null;
    try {
      stored = (await chrome.storage.local.get(this.siteIconStorageKey))?.[this.siteIconStorageKey] || null;
    } catch (error) {
      console.warn('[MarkPad] 读取网站图标缓存失败', error);
    }
    return new Map(Object.entries(stored || {}));
  }

  /** 图标偏好与自定义图标仍然合并已有 localStorage 数据，同键以 Chrome 存储为准。 */
  async _loadMapFromStorage(key) {
    const localValue = this._readLocalStorageObject(key);
    let storedValue = null;

    try {
      const result = await chrome.storage.local.get(key);
      storedValue = result?.[key] || null;
    } catch {}

    const merged = { ...(localValue || {}), ...(storedValue || {}) };
    const map = new Map(Object.entries(merged));

    if (localValue && !storedValue) {
      this._writeChromeStorageObject(key, merged);
    }

    return map;
  }

  _readLocalStorageObject(key) {
    try {
      const stored = localStorage.getItem(key);
      return stored ? JSON.parse(stored) : null;
    } catch {
      localStorage.removeItem(key);
      return null;
    }
  }

  _isWatchedIconStorageKey(key) {
    return key === this.customIconStorageKey
      || key === this.customIconFingerprintKey
      || key === this.siteIconBackgroundStorageKey
      || key === this.siteIconBgFingerprintKey
      || key === this.siteIconStorageKey;
  }

  _markPendingStorageWrite(key) {
    if (!this._isWatchedIconStorageKey(key)) return;
    const count = (this._pendingStorageWrites.get(key) || 0) + 1;
    this._pendingStorageWrites.set(key, count);
    setTimeout(() => {
      const current = this._pendingStorageWrites.get(key) || 0;
      if (current <= 1) this._pendingStorageWrites.delete(key);
      else this._pendingStorageWrites.set(key, current - 1);
    }, 2000);
  }

  _consumePendingStorageWrite(key) {
    const count = this._pendingStorageWrites.get(key) || 0;
    if (count <= 0) return false;
    if (count === 1) this._pendingStorageWrites.delete(key);
    else this._pendingStorageWrites.set(key, count - 1);
    return true;
  }

  _writeChromeStorageObject(key, value) {
    this._markPendingStorageWrite(key);
    try {
      const result = chrome.storage.local.set({ [key]: value });
      if (result?.catch) {
        result.catch(error => console.warn(`[MarkPad] ${key} 写入 chrome.storage.local 失败`, error));
        return result;
      }
      return null;
    } catch (error) {
      console.warn(`[MarkPad] ${key} 写入 chrome.storage.local 失败`, error);
      return null;
    }
  }

  _writeLocalStorageObject(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      console.warn(`[MarkPad] ${key} 写入 localStorage 失败`, error);
    }
  }

  setupListeners() {
    const bm = globalThis.chrome?.bookmarks;
    if (!bm) return;

    bm.onCreated?.addListener?.((_id, bookmark) => {
      if (this.syncBridge?.isIndependentMode?.()) return;
      this.invalidateCache();
      EventBus.emit('created', bookmark);
      this.syncBridge?.onChromeBookmarkEvent?.('created', bookmark);
    });

    bm.onRemoved?.addListener?.((id, removeInfo) => {
      if (this.syncBridge?.isIndependentMode?.()) return;
      this.invalidateCache();
      EventBus.emit('removed', { id, ...removeInfo });
      this.syncBridge?.onChromeBookmarkEvent?.('removed', { id, ...removeInfo });
    });

    bm.onChanged?.addListener?.((id, changeInfo) => {
      if (this.syncBridge?.isIndependentMode?.()) return;
      this.invalidateCache();
      EventBus.emit('changed', { id, ...changeInfo });
      this.syncBridge?.onChromeBookmarkEvent?.('changed', { id, ...changeInfo });
    });

    bm.onMoved?.addListener?.((id, moveInfo) => {
      if (this.syncBridge?.isIndependentMode?.()) return;
      this.invalidateCache();
      EventBus.emit('moved', { id, ...moveInfo });
      this.syncBridge?.onChromeBookmarkEvent?.('moved', { id, ...moveInfo });
    });

    bm.onChildrenReordered?.addListener?.((id, reorderInfo) => {
      if (this.syncBridge?.isIndependentMode?.()) return;
      this.invalidateCache();
      EventBus.emit('childrenReordered', { id, ...reorderInfo });
      this.syncBridge?.onChromeBookmarkEvent?.('childrenReordered', { id, ...reorderInfo });
    });
  }

  invalidateCache() {
    this.cacheGeneration++;
    this.cache.clear();
    this.tree = null;
  }

  // ========== 书签树操作 ==========

  /**
   * 获取书签树
   */
  async getTree() {
    if (this.syncBridge?.isIndependentMode?.()) {
      return await this.syncBridge.independentStore.getTree();
    }
    if (!this.tree) {
      const generation = this.cacheGeneration;
      const tree = await chrome.bookmarks.getTree();
      if (generation !== this.cacheGeneration) return this.getTree();
      this.tree = tree;
    }
    return this.tree;
  }

  /**
   * 获取节点
   * @param {string} nodeId - 节点 ID
   */
  async getNode(nodeId) {
    const tree = await this.getTree();
    return this.findNode(tree, nodeId);
  }

  /**
   * 批量获取节点（对齐 chrome.bookmarks.get 语义，补充独立模式下的 parentId 与 index）
   * @param {string | string[]} idOrIds
   */
  async get(idOrIds) {
    const ids = Array.isArray(idOrIds) ? idOrIds : [idOrIds];
    if (!this.syncBridge?.isIndependentMode?.()) {
      return await chrome.bookmarks.get(ids);
    }
    const tree = await this.getTree();
    const byId = new Map();
    const walk = (nodes, parentId = undefined) => {
      nodes.forEach((node, index) => {
        byId.set(String(node.id), {
          ...node,
          parentId: node.parentId ?? parentId,
          index: node.index ?? index
        });
        if (node.children) walk(node.children, String(node.id));
      });
    };
    walk(tree);
    return ids.map(id => byId.get(String(id))).filter(Boolean);
  }

  findNode(nodes, id) {
    for (const node of nodes) {
      if (node.id === id) return node;
      if (node.children) {
        const found = this.findNode(node.children, id);
        if (found) return found;
      }
    }
    return null;
  }

  /**
   * 获取根文件夹 ID（书签栏 / 其他书签）
   * Chrome 账号书签模式下永久文件夹 ID 不再固定为 1/2/3，必须从树动态解析
   */
  async getRootFolderIds() {
    if (this.syncBridge?.isIndependentMode?.()) {
      return await this.syncBridge.independentStore.getRootFolderIds();
    }
    const tree = await this.getTree();
    const roots = tree[0]?.children || [];
    return {
      bookmarkBar: roots[0]?.id || '1',
      other: roots[1]?.id || null
    };
  }

  /**
   * 获取子项
   * @param {string} parentId - 父节点 ID
   */
  async getChildren(parentId) {
    if (this.syncBridge?.isIndependentMode?.()) {
      return await this.syncBridge.independentStore.getChildren(parentId);
    }
    const cacheKey = `children:${parentId}`;
    if (this.cache.has(cacheKey)) {
      return this.cache.get(cacheKey);
    }

    try {
      const generation = this.cacheGeneration;
      const children = await chrome.bookmarks.getChildren(parentId);
      if (generation !== this.cacheGeneration) return this.getChildren(parentId);
      // 保持 Chrome API 返回的原始 index 顺序，不重排
      this.cache.set(cacheKey, children);
      return children;
    } catch (err) {
      console.error('Failed to get children:', err);
      throw err;
    }
  }

  async getFolderChildCountMap() {
    const tree = await this.getTree();
    const counts = new Map();

    const walk = (node) => {
      if (!node?.children) return;
      counts.set(node.id, node.children.length);
      node.children.forEach(walk);
    };

    tree.forEach(walk);
    return counts;
  }

  /** 返回每个文件夹前 N 个子节点，用于 2×2 缩略图预览。 */
  async getFolderPreviewMap(limit = 4) {
    const tree = await this.getTree();
    const previews = new Map();

    const walk = (node) => {
      if (!node?.children) return;
      previews.set(node.id, node.children.slice(0, limit));
      node.children.forEach(walk);
    };

    tree.forEach(walk);
    return previews;
  }

  // ========== 自定义图标系统 ==========

  /**
   * 初始化自定义图标缓存
   */
  _loadCustomIcons() {
    if (this.customIcons !== null) return;
    this.customIcons = new Map();
    const stored = this._readLocalStorageObject(this.customIconStorageKey);
    if (stored) {
      for (const [key, value] of Object.entries(stored)) {
        this.customIcons.set(key, value);
      }
    }
  }

  /**
   * 设置书签自定义图标
   * @param {string} bookmarkId - 书签 ID
   * @param {string|object} iconData - 原始 SVG/图片，或包含纯色背景的图标记录
   */
  setCustomIcon(bookmarkId, iconData, bookmark = null) {
    if (this.isMcpEditing()) return;
    this._loadCustomIcons();
    this.customIcons.set(bookmarkId, iconData);
    const obj = Object.fromEntries(this.customIcons);
    this._writeChromeStorageObject(this.customIconStorageKey, obj);
    this._writeLocalStorageObject(this.customIconStorageKey, obj);

    const fp = this._computeFingerprint(bookmark);
    if (fp) {
      if (!this.customIconFingerprints) this.customIconFingerprints = new Map();
      this.customIconFingerprints.set(fp, iconData);
      this._writeChromeStorageObject(this.customIconFingerprintKey, Object.fromEntries(this.customIconFingerprints));
    }
    EventBus.emit('store:dataChanged', { kind: 'customIcon' });
  }

  /**
   * 移除书签自定义图标
   * @param {string} bookmarkId - 书签 ID
   */
  removeCustomIcon(bookmarkId, bookmark = null) {
    if (this.isMcpEditing()) return;
    this._loadCustomIcons();
    this.customIcons.delete(bookmarkId);
    const obj = Object.fromEntries(this.customIcons);
    this._writeChromeStorageObject(this.customIconStorageKey, obj);
    this._writeLocalStorageObject(this.customIconStorageKey, obj);

    const fp = this._computeFingerprint(bookmark);
    if (fp && this.customIconFingerprints) {
      this.customIconFingerprints.delete(fp);
      this._writeChromeStorageObject(this.customIconFingerprintKey, Object.fromEntries(this.customIconFingerprints));
    }
    EventBus.emit('store:dataChanged', { kind: 'customIcon' });
  }

  /**
   * 获取书签自定义图标
   * @param {string} bookmarkId - 书签 ID
   * @returns {string|null} data URL 或 null
   */
  getCustomIcon(bookmarkId, bookmark = null) {
    this._loadCustomIcons();
    const direct = this.customIcons.get(bookmarkId);
    if (direct) return direct;
    const fp = this._computeFingerprint(bookmark);
    if (fp && this.customIconFingerprints?.has(fp)) {
      const recovered = this.customIconFingerprints.get(fp);
      this.customIcons.set(bookmarkId, recovered);
      const obj = Object.fromEntries(this.customIcons);
      this._writeChromeStorageObject(this.customIconStorageKey, obj);
      this._writeLocalStorageObject(this.customIconStorageKey, obj);
      return recovered;
    }
    return null;
  }

  // ========== 网站声明图标缓存 ==========

  getSiteIconCacheKey(url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      parsed.hash = '';
      return parsed.href;
    } catch {
      return null;
    }
  }

  _loadSiteIcons() {
    if (this.siteIcons !== null) return;
    // 网站图标缓存只来自 chrome.storage.local，由 initStorage() 加载。
    this.siteIcons = new Map();
  }

  /** 页面隐藏或卸载时立即落盘，合并写入不会因为离开新标签页而丢失。 */
  flushSiteIconsOnHide() {
    const flush = () => this._flushSiteIcons();
    try {
      globalThis.addEventListener?.('pagehide', flush);
      globalThis.document?.addEventListener?.('visibilitychange', () => {
        if (globalThis.document.visibilityState === 'hidden') flush();
      });
    } catch (error) {
      console.warn('[MarkPad] 注册图标缓存落盘失败', error);
    }
  }

  _saveSiteIcons() {
    if (this.siteIconSaveTimer !== null) return;
    this.siteIconSaveTimer = setTimeout(() => this._flushSiteIcons(), SITE_ICON_SAVE_DELAY);
  }

  _flushSiteIcons() {
    if (this.siteIconSaveTimer !== null) {
      clearTimeout(this.siteIconSaveTimer);
      this.siteIconSaveTimer = null;
    }
    // 初始化完成前没有可写内容，页面提前卸载也不能抛错或覆盖已有缓存。
    if (this.siteIcons === null || !this.storageInitialized) return;
    this._evictSiteIcons();
    const value = Object.fromEntries(this.siteIcons);
    const write = this._writeChromeStorageObject(this.siteIconStorageKey, value);
    // 配额不足时按半预算重试，避免新图标当次可见、下次全部重下。
    if (write?.catch) write.catch(() => this._shrinkSiteIconCache());
  }

  _shrinkSiteIconCache() {
    if (this.siteIconBudget <= SITE_ICON_CACHE_MIN_CHARS) return;
    this.siteIconBudget = Math.max(SITE_ICON_CACHE_MIN_CHARS, Math.floor(this.siteIconBudget / 2));
    this._flushSiteIcons();
  }

  /** 控制缓存体积：优先淘汰最久未使用的图标字节，其次才是失败记录。 */
  _evictSiteIcons() {
    const entries = [...this.siteIcons.entries()].map(([key, entry]) => ({
      key,
      failure: !entry?.model,
      usedAt: entry?.lastUsedAt || entry?.checkedAt || 0,
      size: entry?.model?.byteLength
        ? Math.ceil(entry.model.byteLength * 4 / 3) + key.length + 64
        : JSON.stringify(entry || null).length + key.length + 4
    }));
    let total = entries.reduce((sum, entry) => sum + entry.size, 0);
    if (total <= this.siteIconBudget) return;
    entries.sort((a, b) => Number(a.failure) - Number(b.failure) || a.usedAt - b.usedAt);
    for (const entry of entries) {
      this.siteIcons.delete(entry.key);
      total -= entry.size;
      if (total <= this.siteIconBudget) return;
    }
  }

  getSiteIconEntry(url) {
    const key = this.getSiteIconCacheKey(url);
    if (!key) return null;
    this._loadSiteIcons();
    const entry = this.siteIcons.get(key);
    if (!entry) return null;
    // 已保存本地字节的条目永久命中，不再请求网站；命中即刷新使用时间，供淘汰排序。
    if (entry.model) {
      entry.lastUsedAt = Date.now();
      return entry;
    }
    // 失败条目只在退避期内命中，退避到期后返回 null，让卡片自动重新解析一次。
    return (entry.retryAt || 0) > Date.now() ? entry : null;
  }

  getSiteIcon(url) {
    return this.getSiteIconEntry(url)?.model || null;
  }

  _createSiteIconEntry(key, result) {
    const checkedAt = Date.now();
    if (result?.model) return { model: result.model, checkedAt };

    const previous = this.siteIcons.get(key);
    const failure = SITE_ICON_FAILURE_KINDS.includes(result?.failure) ? result.failure : 'unreachable';
    const attempts = (Number(previous?.attempts) || 0) + 1;
    const baseDelay = SITE_ICON_RETRY_DELAYS[failure] || SITE_ICON_RETRY_DELAYS.unreachable;
    return {
      model: null,
      failure,
      attempts,
      checkedAt,
      retryAt: checkedAt + Math.min(baseDelay * 2 ** (attempts - 1), SITE_ICON_RETRY_MAX_DELAY)
    };
  }

  /** 卡片无法把这份字节渲染成图片时降级为带退避的失败记录，避免每个新标签页重复下载。 */
  markSiteIconDisplayFailure(url, value) {
    const key = this.getSiteIconCacheKey(url);
    if (!key) return;
    this._loadSiteIcons();
    const entry = this.siteIcons.get(key);
    if (!entry?.model || (value && entry.model.value !== value)) return;
    this.siteIcons.set(key, this._createSiteIconEntry(key, { failure: 'unreadable' }));
    this._saveSiteIcons();
  }

  _loadSiteIconBackgrounds() {
    if (this.siteIconBackgrounds !== null) return;
    this.siteIconBackgrounds = new Map(Object.entries(this._readLocalStorageObject(this.siteIconBackgroundStorageKey) || {}));
  }

  _saveSiteIconBackgrounds() {
    const value = Object.fromEntries(this.siteIconBackgrounds);
    this._writeChromeStorageObject(this.siteIconBackgroundStorageKey, value);
    this._writeLocalStorageObject(this.siteIconBackgroundStorageKey, value);
  }

  getSiteIconBackground(bookmarkId) {
    if (!bookmarkId) return { mode: 'raw' };
    this._loadSiteIconBackgrounds();
    return normalizeIconBackground(this.siteIconBackgrounds.get(bookmarkId));
  }

  setSiteIconBackground(bookmarkId, background, bookmark = null) {
    if (!bookmarkId || this.isMcpEditing()) return;
    this._loadSiteIconBackgrounds();
    const normalized = normalizeIconBackground(background);
    const fp = this._computeFingerprint(bookmark);
    if (normalized.mode === 'raw' && normalized.scale === undefined) {
      this.siteIconBackgrounds.delete(bookmarkId);
      if (fp && this.siteIconBackgroundFingerprints) {
        this.siteIconBackgroundFingerprints.delete(fp);
        this._writeChromeStorageObject(this.siteIconBgFingerprintKey, Object.fromEntries(this.siteIconBackgroundFingerprints));
      }
    } else {
      this.siteIconBackgrounds.set(bookmarkId, normalized);
      if (fp) {
        if (!this.siteIconBackgroundFingerprints) this.siteIconBackgroundFingerprints = new Map();
        this.siteIconBackgroundFingerprints.set(fp, normalized);
        this._writeChromeStorageObject(this.siteIconBgFingerprintKey, Object.fromEntries(this.siteIconBackgroundFingerprints));
      }
    }
    this._saveSiteIconBackgrounds();
    EventBus.emit('store:dataChanged', { kind: 'siteIconBackground' });
  }

  reconcileIconsWithTree(rootNode) {
    if (!rootNode) return;
    this._loadCustomIcons();
    this._loadSiteIconBackgrounds();
    let customChanged = false;
    let bgChanged = false;

    const walk = (node) => {
      if (!node) return;
      if (node.id && node.id !== 'mp-root' && node.id !== '0') {
        const fp = this._computeFingerprint(node);
        if (fp) {
          if (!this.customIcons.has(node.id) && this.customIconFingerprints?.has(fp)) {
            this.customIcons.set(node.id, this.customIconFingerprints.get(fp));
            customChanged = true;
          }
          if (!this.siteIconBackgrounds.has(node.id) && this.siteIconBackgroundFingerprints?.has(fp)) {
            this.siteIconBackgrounds.set(node.id, this.siteIconBackgroundFingerprints.get(fp));
            bgChanged = true;
          }
        }
      }
      if (Array.isArray(node.children)) node.children.forEach(walk);
    };
    walk(rootNode);

    if (customChanged) {
      const obj = Object.fromEntries(this.customIcons);
      this._writeChromeStorageObject(this.customIconStorageKey, obj);
      this._writeLocalStorageObject(this.customIconStorageKey, obj);
    }
    if (bgChanged) this._saveSiteIconBackgrounds();
    if (customChanged || bgChanged) {
      EventBus.emit('icons:styleChanged');
    }
  }

  exportIconData() {
    this._loadCustomIcons();
    this._loadSiteIcons();
    this._loadSiteIconBackgrounds();
    return {
      customIcons: Object.fromEntries(this.customIcons || []),
      customIconFingerprints: Object.fromEntries(this.customIconFingerprints || []),
      siteIconBackgrounds: Object.fromEntries(this.siteIconBackgrounds || []),
      siteIconBackgroundFingerprints: Object.fromEntries(this.siteIconBackgroundFingerprints || []),
      siteIcons: Object.fromEntries(this.siteIcons || [])
    };
  }

  importIconData(icons = {}) {
    this._loadCustomIcons();
    this._loadSiteIcons();
    this._loadSiteIconBackgrounds();

    this.customIcons = new Map(Object.entries(icons.customIcons || {}));
    this.customIconFingerprints = new Map(Object.entries(icons.customIconFingerprints || {}));
    this.siteIconBackgrounds = new Map(Object.entries(icons.siteIconBackgrounds || {}));
    this.siteIconBackgroundFingerprints = new Map(Object.entries(icons.siteIconBackgroundFingerprints || {}));

    const customObj = Object.fromEntries(this.customIcons);
    this._writeChromeStorageObject(this.customIconStorageKey, customObj);
    this._writeLocalStorageObject(this.customIconStorageKey, customObj);
    this._writeChromeStorageObject(this.customIconFingerprintKey, Object.fromEntries(this.customIconFingerprints));
    this._saveSiteIconBackgrounds();
    this._writeChromeStorageObject(this.siteIconBgFingerprintKey, Object.fromEntries(this.siteIconBackgroundFingerprints));

    if (icons.siteIcons && Object.keys(icons.siteIcons).length) {
      for (const [k, v] of Object.entries(icons.siteIcons)) {
        if (v?.model?.value) this.siteIcons.set(k, v);
      }
      this._flushSiteIcons();
    }
    EventBus.emit('icons:styleChanged');
  }

  clearSiteIcon(url) {
    const key = this.getSiteIconCacheKey(url);
    if (!key) return;
    this._loadSiteIcons();
    this.siteIcons.delete(key);
    // 仍在进行的旧解析必须作废，否则用户点「重新获取」后会拿回清除前的结果。
    this.siteIconPending.delete(key);
    this.siteIconEpochs.set(key, (this.siteIconEpochs.get(key) || 0) + 1);
    this._saveSiteIcons();
    EventBus.emit('siteIcon:updated', { url: key, model: null });
  }

  async resolveSiteIcon(url) {
    const key = this.getSiteIconCacheKey(url);
    if (!key) return null;
    const cached = this.getSiteIconEntry(key);
    if (cached) return cached.model || null;
    if (this.siteIconPending.has(key)) return await this.siteIconPending.get(key);

    const epoch = this.siteIconEpochs.get(key) || 0;
    const request = resolveSiteIconResource(key).then(result => {
      if ((this.siteIconEpochs.get(key) || 0) !== epoch) return null;
      this._loadSiteIcons();
      const entry = this._createSiteIconEntry(key, result);
      this.siteIcons.set(key, entry);
      this._saveSiteIcons();
      if (entry.model) {
        EventBus.emit('siteIcon:updated', { url: key, model: entry.model });
      }
      return entry.model || null;
    }).finally(() => {
      if ((this.siteIconEpochs.get(key) || 0) === epoch) this.siteIconPending.delete(key);
    });
    this.siteIconPending.set(key, request);
    return await request;
  }

  /**
   * 新建书签或文件夹
   * @param {string} parentId - 父节点 ID
   * @param {string} title - 标题
   * @param {string} [url] - 网址（无则为文件夹）
   */
  async create(parentId, title, url) {
    if (this.isMcpEditing()) throw new Error(t('errMcpEditingLocked'));
    if (this.syncBridge?.isIndependentMode?.()) {
      const bookmark = await this.syncBridge.independentStore.create(parentId, title, url);
      this.invalidateCache();
      EventBus.emit('created', bookmark);
      EventBus.emit('store:dataChanged', { kind: 'bookmark' });
      return bookmark;
    }
    this.syncBridge?.beginLocalWrite?.();
    try {
      const bookmark = await chrome.bookmarks.create({
        parentId,
        title,
        ...(url && { url })
      });
      this.invalidateCache();
      this.syncBridge?.endLocalWrite?.({ action: 'create', title, url, fingerprint: this._computeFingerprint({ title, url }) });
      return bookmark;
    } catch (err) {
      this.syncBridge?.endLocalWrite?.(null);
      console.error('Create failed:', err);
      throw err;
    }
  }

  /**
   * 更新书签/文件夹
   * @param {string} id - 节点 ID
   * @param {string} title - 新标题
   * @param {string} [url] - 新网址
   */
  async update(id, title, url) {
    if (this.isMcpEditing()) throw new Error(t('errMcpEditingLocked'));
    if (this.syncBridge?.isIndependentMode?.()) {
      const bookmark = await this.syncBridge.independentStore.update(id, title, url);
      this.invalidateCache();
      EventBus.emit('changed', { id, title, url });
      EventBus.emit('store:dataChanged', { kind: 'bookmark' });
      return bookmark;
    }
    this.syncBridge?.beginLocalWrite?.();
    try {
      const updateInfo = { title };
      if (url !== undefined) updateInfo.url = url;
      const bookmark = await chrome.bookmarks.update(id, updateInfo);
      this.invalidateCache();
      this.syncBridge?.endLocalWrite?.({ action: 'update', title, url, fingerprint: this._computeFingerprint({ title, url }) });
      return bookmark;
    } catch (err) {
      this.syncBridge?.endLocalWrite?.(null);
      console.error('Update failed:', err);
      throw err;
    }
  }

  /**
   * 移动书签/文件夹
   * @param {string} id - 节点 ID
   * @param {string} parentId - 新父节点 ID
   * @param {number} [index] - 新位置
   */
  async move(id, parentId, index) {
    if (this.isMcpEditing()) throw new Error(t('errMcpEditingLocked'));
    if (this.syncBridge?.isIndependentMode?.()) {
      const { node, moveInfo } = await this.syncBridge.independentStore.move(id, parentId, index);
      this.invalidateCache();
      EventBus.emit('moved', { id, ...moveInfo });
      EventBus.emit('store:dataChanged', { kind: 'bookmark' });
      return node;
    }
    this.syncBridge?.beginLocalWrite?.();
    try {
      const moveInfo = { parentId };
      if (index !== undefined) moveInfo.index = index;
      const bookmark = await chrome.bookmarks.move(id, moveInfo);
      this.invalidateCache();
      this.syncBridge?.endLocalWrite?.({ action: 'move', title: bookmark?.title, url: bookmark?.url });
      return bookmark;
    } catch (err) {
      this.syncBridge?.endLocalWrite?.(null);
      console.error('Move failed:', err);
      throw err;
    }
  }

  /**
   * 删除书签
   * @param {string} id - 节点 ID
   * @param {boolean} isFolder - 是否为文件夹
   */
  async remove(id, isFolder) {
    if (this.isMcpEditing()) throw new Error(t('errMcpEditingLocked'));
    if (this.syncBridge?.isIndependentMode?.()) {
      const removeInfo = await this.syncBridge.independentStore.remove(id);
      this.invalidateCache();
      EventBus.emit('removed', { id, ...removeInfo });
      EventBus.emit('store:dataChanged', { kind: 'bookmark' });
      return;
    }
    this.syncBridge?.beginLocalWrite?.();
    try {
      if (isFolder) {
        await chrome.bookmarks.removeTree(id);
      } else {
        await chrome.bookmarks.remove(id);
      }
      this.invalidateCache();
      this.syncBridge?.endLocalWrite?.({ action: 'remove', id });
    } catch (err) {
      this.syncBridge?.endLocalWrite?.(null);
      console.error('Remove failed:', err);
      throw err;
    }
  }

  /**
   * 获取文件夹树（用于移动对话框）
   * @param {string} excludeId - 排除的节点 ID（不能移动到自身或子节点）
   */
  async getFolderTree(excludeId = null) {
    if (this.syncBridge?.isIndependentMode?.()) {
      return await this.syncBridge.independentStore.getFolderTree(excludeId);
    }
    const tree = await this.getTree();
    const { other: otherBookmarksId } = await this.getRootFolderIds();
    const result = [];

    const processNode = (node, path = '') => {
      if (node.id === '0') {
        // 根节点，遍历子节点
        if (node.children) {
          node.children.forEach(child => {
            const item = processNode(child, path);
            if (item) result.push(item);
          });
        }
        return null;
      }

      if (otherBookmarksId && node.id === otherBookmarksId) {
        // 保持现有行为：移动目标不包含"其他书签"
        return null;
      }

      if (!node.url) {
        if (excludeId && node.id === excludeId) {
          return null;
        }

        const currentPath = path ? `${path} / ${node.title}` : node.title;
        const item = {
          id: node.id,
          title: node.title,
          path: currentPath,
          children: []
        };

        if (node.children) {
          node.children.forEach(child => {
            if (!child.url) {
              const childItem = processNode(child, currentPath);
              if (childItem) item.children.push(childItem);
            }
          });
        }

        return item;
      }

      return null;
    };

    processNode(tree[0], '');
    return result;
  }

  isDescendant(parent, childId) {
    if (!parent.children) return false;
    for (const child of parent.children) {
      if (child.id === childId) return true;
      if (!child.url && this.isDescendant(child, childId)) return true;
    }
    return false;
  }

  countDescendants(node) {
    if (!node?.children) return 0;
    let count = node.children.length;
    for (const child of node.children) {
      count += this.countDescendants(child);
    }
    return count;
  }
}

export default new BookmarkStore();
