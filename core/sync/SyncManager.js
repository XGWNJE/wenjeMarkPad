/**
 * SyncManager - 同步与持久化总控编排
 */
import EventBus from '../EventBus.js';
import BookmarkStore from '../BookmarkStore.js';
import {
  createBackupPayload,
  readPreferences,
  syncPreferencesWithChromeStorage,
  writePreferences
} from './BackupSnapshot.js';
import {
  applyTreeToChromeBookmarkBar,
  diffBookmarkTrees,
  extractChromeBookmarkBarTree,
  hashBookmarkTree,
  normalizePortableTree
} from './BookmarkTreeModel.js';
import { ChromeSyncGuard } from './ChromeSyncGuard.js';
import { IndependentBookmarkStore } from './IndependentBookmarkStore.js';
import { LocalFolderBackup } from './LocalFolderBackup.js';

export const SYNC_CONFIG_KEY = 'markpad_sync_config_v1';
export const SYNC_SECRETS_KEY = 'markpad_sync_secrets_v1';
export const SNAPSHOTS_STORAGE_KEY = 'markpad_snapshots_v1';
const MAX_INTERNAL_SNAPSHOTS = 20;
const LOCAL_BACKUP_DEBOUNCE_MS = 2500;
const REMOTE_PUSH_DEBOUNCE_MS = 5000;
const REMOTE_CHECK_COOLDOWN_MS = 5 * 60 * 1000;

const DEFAULT_CONFIG = {
  mode: 'chrome', // 'chrome' | 'independent'
  provider: 'none', // 'none' | 'webdav' | 'gist'
  webdavUrl: '',
  webdavUsername: '',
  gistId: '',
  autoRemoteSync: true,
  lastRemoteRev: null,
  lastRemoteSyncAt: null,
  lastRemoteCheckAt: 0,
  lastLocalBackupAt: null,
  lastLocalFolderRev: null,
  lastLocalFolderHash: null,
  lastDiskSnapshotDay: null,
  localDirty: false,
  localFolderDirty: false
};

export class SyncManager {
  constructor() {
    this.config = { ...DEFAULT_CONFIG };
    this.secrets = { password: '', token: '' };
    this.snapshots = [];
    this.independentStore = new IndependentBookmarkStore();
    this.guard = new ChromeSyncGuard();
    this.localFolder = new LocalFolderBackup();

    this.initialized = false;
    this.localBackupTimer = null;
    this.remotePushTimer = null;
    this.localFolderState = 'unbound'; // 'unbound' | 'granted' | 'needs-permission'
    this.localFolderName = '';
    this.localFolderSyncState = 'idle'; // 'idle' | 'update-available' | 'conflict' | 'error'
    this.localFolderError = '';
    this.pendingLocalPayload = null;
    this._lastLocalCheckAt = 0;
    this.remoteState = 'idle'; // 'idle' | 'syncing' | 'offline' | 'error' | 'update-available' | 'conflict'
    this.remoteError = '';
    this.pendingRemoteCheck = null;
    this.online = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
  }

  _storage() {
    return globalThis.chrome?.storage?.local || null;
  }

  isIndependentMode() {
    return this.config.mode === 'independent';
  }

  async init() {
    if (this.initialized) return;
    const storage = this._storage();
    if (storage) {
      try {
        const res = await storage.get([SYNC_CONFIG_KEY, SYNC_SECRETS_KEY, SNAPSHOTS_STORAGE_KEY]);
        if (res?.[SYNC_CONFIG_KEY]) this.config = { ...DEFAULT_CONFIG, ...res[SYNC_CONFIG_KEY] };
        if (res?.[SYNC_SECRETS_KEY]) this.secrets = { password: '', token: '', ...res[SYNC_SECRETS_KEY] };
        if (Array.isArray(res?.[SNAPSHOTS_STORAGE_KEY])) this.snapshots = res[SNAPSHOTS_STORAGE_KEY];
      } catch {}
    }

    await syncPreferencesWithChromeStorage(storage, globalThis.localStorage);
    await this.guard.load();

    BookmarkStore.setSyncBridge({
      isIndependentMode: () => this.isIndependentMode(),
      independentStore: this.independentStore,
      beginLocalWrite: () => this.guard.beginLocalWrite(),
      endLocalWrite: (meta) => {
        this.guard.endLocalWrite(meta);
        this.onLocalMutation('bookmark');
      },
      onChromeBookmarkEvent: (type) => this._onChromeBookmarkEvent(type)
    });

    if (this.isIndependentMode()) {
      const tree = await this.independentStore.load();
      BookmarkStore.reconcileIconsWithTree(tree);
    } else if (globalThis.chrome?.bookmarks?.getTree) {
      try {
        const chromeTree = await globalThis.chrome.bookmarks.getTree();
        const portable = extractChromeBookmarkBarTree(chromeTree);
        BookmarkStore.reconcileIconsWithTree(portable);
        await this.guard.handleExternalChange(portable, {
          source: 'startup',
          saveSnapshot: (tree, reason) => this.saveInternalSnapshot(tree, reason)
        });
      } catch {}
    }

    await this.refreshLocalFolderStatus();
    if (this.localFolderState === 'granted') {
      await this.checkLocalFolderNow({ silent: true }).catch(() => {});
    }
    this._bindEvents();
    this.initialized = true;
    this._emitStatus();

    // 异步检查远端更新（带冷却）
    if (this.config.provider !== 'none' && this.config.autoRemoteSync && this.online) {
      const now = Date.now();
      if (now - (this.config.lastRemoteCheckAt || 0) >= REMOTE_CHECK_COOLDOWN_MS) {
        this.checkRemoteNow({ silent: true }).catch(() => {});
      }
    }
  }

  _bindEvents() {
    EventBus.on('preferences:changed', async () => {
      await syncPreferencesWithChromeStorage(this._storage(), globalThis.localStorage);
      this.onLocalMutation('preferences');
    });
    EventBus.on('store:dataChanged', ({ kind } = {}) => {
      this.onLocalMutation(kind || 'data');
    });
    if (typeof globalThis.addEventListener === 'function') {
      globalThis.addEventListener('online', () => {
        this.online = true;
        if (this.remoteState === 'offline') this.remoteState = 'idle';
        this._emitStatus();
        if (this.config.localDirty && this.config.provider !== 'none' && this.config.autoRemoteSync) {
          this.scheduleRemotePush();
        }
      });
      globalThis.addEventListener('offline', () => {
        this.online = false;
        this.remoteState = 'offline';
        this._emitStatus();
      });
    }
    if (typeof globalThis.document?.addEventListener === 'function') {
      globalThis.document.addEventListener('visibilitychange', () => {
        if (globalThis.document.visibilityState !== 'visible') return;
        if (this.localFolderState !== 'granted') return;
        if (Date.now() - this._lastLocalCheckAt < 3000) return;
        this.checkLocalFolderNow({ silent: true }).catch(() => {});
      });
    }
  }

  async _saveConfig() {
    const storage = this._storage();
    if (!storage) return;
    try {
      await storage.set({ [SYNC_CONFIG_KEY]: this.config });
    } catch {}
  }

  async _onChromeBookmarkEvent() {
    if (this.isIndependentMode()) return;
    if (this.guard.isLocalWriteActive()) return;
    try {
      const chromeTree = await globalThis.chrome.bookmarks.getTree();
      const portable = extractChromeBookmarkBarTree(chromeTree);
      const result = await this.guard.handleExternalChange(portable, {
        source: 'event',
        saveSnapshot: (tree, reason) => this.saveInternalSnapshot(tree, reason)
      });
      BookmarkStore.reconcileIconsWithTree(portable);
      if (result.status === 'alert' || result.status === 'silent') {
        this._emitStatus();
      }
    } catch {}
  }

  onLocalMutation() {
    this.config.localDirty = true;
    this.config.localFolderDirty = true;
    this._saveConfig();
    this.scheduleLocalFolderBackup();
    if (this.config.provider !== 'none' && this.config.autoRemoteSync) {
      this.scheduleRemotePush();
    }
    this._emitStatus();
  }

  async getCurrentPortableTree() {
    if (this.isIndependentMode()) {
      return await this.independentStore.load();
    }
    const chromeTree = await globalThis.chrome.bookmarks.getTree();
    return extractChromeBookmarkBarTree(chromeTree);
  }

  async buildCurrentPayload(includeSiteIcons = true) {
    const bookmarks = await this.getCurrentPortableTree();
    const preferences = readPreferences(globalThis.localStorage);
    const icons = BookmarkStore.exportIconData();
    return createBackupPayload({
      mode: this.config.mode,
      bookmarks,
      preferences,
      ...icons,
      includeSiteIcons
    });
  }

  // ========== 第一层：扩展内轻量滚动快照 ==========

  async saveInternalSnapshot(bookmarksTree = null, reason = 'auto') {
    const tree = bookmarksTree || await this.getCurrentPortableTree();
    const icons = BookmarkStore.exportIconData();
    const payload = createBackupPayload({
      mode: this.config.mode,
      bookmarks: tree,
      preferences: readPreferences(globalThis.localStorage),
      ...icons,
      includeSiteIcons: false // 内部快照不含大体积 siteIcons，防止突破 10MB 配额
    });
    const entry = {
      id: `snap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      reason,
      createdAt: payload.exportedAt,
      contentHash: payload.contentHash,
      payload
    };
    this.snapshots.unshift(entry);
    if (this.snapshots.length > MAX_INTERNAL_SNAPSHOTS) {
      this.snapshots.length = MAX_INTERNAL_SNAPSHOTS;
    }
    const storage = this._storage();
    if (storage) {
      try {
        await storage.set({ [SNAPSHOTS_STORAGE_KEY]: this.snapshots });
      } catch {}
    }
    this._emitStatus();
    return entry;
  }

  getSnapshots() {
    return this.snapshots;
  }

  getExternalLog() {
    return this.guard.state.externalLog || [];
  }

  // ========== 模式切换与 Chrome 双向对齐 ==========

  async switchMode(nextMode, resolution = null) {
    if (nextMode !== 'chrome' && nextMode !== 'independent') return { ok: false };
    if (nextMode === this.config.mode) return { ok: true };

    const chromeTree = extractChromeBookmarkBarTree(await globalThis.chrome.bookmarks.getTree());
    const indepTree = await this.independentStore.load();
    const diff = diffBookmarkTrees(indepTree, chromeTree);

    if (!resolution && !diff.identical && (indepTree.children?.length || chromeTree.children?.length)) {
      return { needsDecision: true, diff, nextMode };
    }

    await this.saveInternalSnapshot(
      this.isIndependentMode() ? indepTree : chromeTree,
      'before-mode-switch'
    );

    if (nextMode === 'independent') {
      if (resolution === 'use-chrome' || !indepTree.children?.length) {
        await this.independentStore.replaceTree(chromeTree);
      }
      this.config.mode = 'independent';
      this.guard.clearAlert();
    } else {
      if (resolution === 'push-independent-to-chrome') {
        await this._writePortableTreeToChrome(indepTree);
      } else {
        await this.guard.updateBaseline(chromeTree);
      }
      this.config.mode = 'chrome';
    }

    await this._saveConfig();
    BookmarkStore.invalidateCache();
    EventBus.emit('navigate', { id: (await BookmarkStore.getRootFolderIds()).bookmarkBar });
    this._emitStatus();
    return { ok: true };
  }

  async pullFromChromeToIndependent() {
    const chromeTree = extractChromeBookmarkBarTree(await globalThis.chrome.bookmarks.getTree());
    await this.saveInternalSnapshot(await this.independentStore.load(), 'before-pull-chrome');
    await this.independentStore.replaceTree(chromeTree);
    BookmarkStore.reconcileIconsWithTree(chromeTree);
    BookmarkStore.invalidateCache();
    EventBus.emit('grid:refresh');
    this.onLocalMutation('bookmark');
    return { ok: true };
  }

  async pushIndependentToChrome() {
    const indepTree = await this.independentStore.load();
    await this._writePortableTreeToChrome(indepTree);
    this._emitStatus();
    return { ok: true };
  }

  async _writePortableTreeToChrome(portableTree) {
    this.guard.beginLocalWrite();
    try {
      await applyTreeToChromeBookmarkBar(globalThis.chrome.bookmarks, portableTree);
      const fresh = extractChromeBookmarkBarTree(await globalThis.chrome.bookmarks.getTree());
      BookmarkStore.reconcileIconsWithTree(fresh);
      await this.guard.updateBaseline(fresh);
      this.guard.clearAlert();
      BookmarkStore.invalidateCache();
    } finally {
      this.guard.endLocalWrite(null);
    }
  }

  async resolveChromeOverwrite(action) {
    if (action === 'restore-local') {
      const baseline = this.guard.prepareRestoreBaseline();
      if (!baseline) throw new Error('没有可还原的本地基准快照');
      await this._writePortableTreeToChrome(baseline);
      EventBus.emit('grid:refresh');
    } else if (action === 'accept-chrome') {
      const chromeTree = extractChromeBookmarkBarTree(await globalThis.chrome.bookmarks.getTree());
      await this.guard.acceptChromeVersion(chromeTree);
      BookmarkStore.reconcileIconsWithTree(chromeTree);
      EventBus.emit('grid:refresh');
    }
    this._emitStatus();
    return { ok: true };
  }

  // ========== 恢复快照 / 备份包 ==========

  async restoreFromPayload(payload, selection = { bookmarks: true, preferences: true, icons: true }) {
    await this.saveInternalSnapshot(null, 'before-restore');

    if (selection.icons && payload.icons) {
      BookmarkStore.importIconData(payload.icons);
    }
    if (selection.preferences && payload.preferences) {
      writePreferences(payload.preferences, globalThis.localStorage);
      await syncPreferencesWithChromeStorage(this._storage(), globalThis.localStorage);
      EventBus.emit('preferences:reloaded');
    }
    if (selection.bookmarks && payload.bookmarks) {
      const normalized = normalizePortableTree(payload.bookmarks);
      if (this.isIndependentMode()) {
        await this.independentStore.replaceTree(normalized);
        BookmarkStore.reconcileIconsWithTree(normalized);
        BookmarkStore.invalidateCache();
      } else {
        await this._writePortableTreeToChrome(normalized);
      }
      EventBus.emit('grid:refresh');
    }
    this._emitStatus();
    return { ok: true };
  }

  async restoreFromSnapshotId(snapshotId, selection) {
    const found = this.snapshots.find(item => item.id === snapshotId);
    if (!found) throw new Error('未找到指定快照');
    return await this.restoreFromPayload(found.payload, selection);
  }

  // ========== 第二层：本机备份文件夹与手动导出导入 ==========

  async refreshLocalFolderStatus() {
    const perm = await this.localFolder.checkPermission();
    this.localFolderState = perm;
    const handle = await this.localFolder.loadHandle();
    this.localFolderName = handle?.name || '';
    return perm;
  }

  async bindLocalFolder() {
    const { name } = await this.localFolder.bindDirectory();
    this.localFolderName = name;
    this.localFolderState = 'granted';
    this.localFolderSyncState = 'idle';
    this.localFolderError = '';
    this.pendingLocalPayload = null;

    const peek = await this.localFolder.peekLatestBackup();
    if (peek.exists && !peek.corrupted && peek.payload) {
      const currentPayload = await this.buildCurrentPayload(true);
      if (currentPayload.contentHash === peek.payload.contentHash) {
        this.config.lastLocalFolderRev = peek.payload.revisionId;
        this.config.lastLocalFolderHash = peek.payload.contentHash;
        this.config.lastLocalBackupAt = peek.payload.exportedAt || new Date().toISOString();
        this.config.localFolderDirty = false;
        await this._saveConfig();
        this._emitStatus();
        return { name, aligned: true };
      }
      const diff = diffBookmarkTrees(currentPayload.bookmarks, peek.payload.bookmarks);
      this.pendingLocalPayload = peek.payload;
      this._emitStatus();
      return { name, hasExisting: true, existingPayload: peek.payload, diff };
    }

    await this.backupToLocalFolderNow({ createDiskSnapshot: true, force: true });
    return { name, created: true };
  }

  async reauthorizeLocalFolder() {
    const granted = await this.localFolder.requestPermission();
    this.localFolderState = granted ? 'granted' : 'needs-permission';
    if (granted) {
      const check = await this.checkLocalFolderNow({ silent: true });
      if (this.localFolderSyncState === 'idle' && (this.config.localFolderDirty || !check?.exists)) {
        await this.backupToLocalFolderNow();
      }
    }
    this._emitStatus();
    return granted;
  }

  async unbindLocalFolder() {
    if (this.localBackupTimer) {
      clearTimeout(this.localBackupTimer);
      this.localBackupTimer = null;
    }
    await this.localFolder.unbindDirectory();
    this.localFolderState = 'unbound';
    this.localFolderName = '';
    this.localFolderSyncState = 'idle';
    this.localFolderError = '';
    this.pendingLocalPayload = null;
    this.config.lastLocalFolderRev = null;
    this.config.lastLocalFolderHash = null;
    this.config.localFolderDirty = false;
    await this._saveConfig();
    this._emitStatus();
  }

  scheduleLocalFolderBackup() {
    if (this.localFolderState !== 'granted') return;
    if (this.localFolderSyncState === 'conflict' || this.localFolderSyncState === 'update-available') return;
    if (this.localBackupTimer) clearTimeout(this.localBackupTimer);
    this.localBackupTimer = setTimeout(() => {
      this.localBackupTimer = null;
      this.backupToLocalFolderNow().catch(() => {});
    }, LOCAL_BACKUP_DEBOUNCE_MS);
  }

  async checkLocalFolderNow({ silent = false } = {}) {
    if (this.localFolderState !== 'granted') return { ok: false };
    this._lastLocalCheckAt = Date.now();
    try {
      const peek = await this.localFolder.peekLatestBackup();
      if (!peek.exists) {
        if (peek.reason === 'needs-permission') {
          this.localFolderState = 'needs-permission';
          this._emitStatus();
        }
        return { ok: true, exists: false };
      }
      if (peek.corrupted) {
        this.localFolderSyncState = 'error';
        this.localFolderError = peek.error?.message || '本机备份文件格式异常';
        this._emitStatus();
        return { ok: false, corrupted: true };
      }

      if (peek.payload.revisionId !== this.config.lastLocalFolderRev) {
        const currentPayload = await this.buildCurrentPayload(true);
        if (currentPayload.contentHash === peek.payload.contentHash) {
          this.config.lastLocalFolderRev = peek.payload.revisionId;
          this.config.lastLocalFolderHash = peek.payload.contentHash;
          this.config.lastLocalBackupAt = peek.payload.exportedAt || this.config.lastLocalBackupAt;
          this.config.localFolderDirty = false;
          this.localFolderSyncState = 'idle';
          this.localFolderError = '';
          this.pendingLocalPayload = null;
          await this._saveConfig();
          this._emitStatus();
          return { ok: true, exists: true, status: 'up-to-date' };
        }

        this.pendingLocalPayload = peek.payload;
        const hasLocalChanges = Boolean(
          this.config.localFolderDirty &&
          this.config.lastLocalFolderHash &&
          currentPayload.contentHash !== this.config.lastLocalFolderHash
        );
        this.localFolderSyncState = hasLocalChanges ? 'conflict' : 'update-available';
        this.localFolderError = '';
        this._emitStatus();
        return { ok: true, exists: true, status: this.localFolderSyncState, payload: peek.payload };
      }

      if (!silent || this.localFolderSyncState !== 'idle') {
        this.localFolderSyncState = 'idle';
        this.localFolderError = '';
        this.pendingLocalPayload = null;
        this._emitStatus();
      }
      return { ok: true, exists: true, status: 'up-to-date' };
    } catch (err) {
      if (!silent) {
        this.localFolderSyncState = 'error';
        this.localFolderError = err?.message || '检查本机备份文件夹失败';
        this._emitStatus();
      }
      throw err;
    }
  }

  async backupToLocalFolderNow({ createDiskSnapshot = false, force = false } = {}) {
    if (this.localFolderState !== 'granted') {
      return { ok: false, reason: this.localFolderState };
    }
    const payload = await this.buildCurrentPayload(true);
    if (!force) {
      const peek = await this.localFolder.peekLatestBackup();
      if (peek.exists && !peek.corrupted && peek.payload) {
        if (
          this.config.lastLocalFolderRev &&
          peek.payload.revisionId !== this.config.lastLocalFolderRev &&
          peek.payload.contentHash !== payload.contentHash
        ) {
          this.pendingLocalPayload = peek.payload;
          this.localFolderSyncState = 'conflict';
          this.localFolderError = '';
          this._emitStatus();
          return { ok: false, conflict: true, existingPayload: peek.payload };
        }
      }
    }

    const today = new Date().toISOString().slice(0, 10);
    const shouldSnapshot = createDiskSnapshot || this.config.lastDiskSnapshotDay !== today;
    try {
      const res = await this.localFolder.writeBackup(payload, { createDiskSnapshot: shouldSnapshot });
      if (res.ok) {
        this.config.lastLocalBackupAt = new Date().toISOString();
        this.config.lastLocalFolderRev = payload.revisionId;
        this.config.lastLocalFolderHash = payload.contentHash;
        this.config.localFolderDirty = false;
        if (shouldSnapshot) this.config.lastDiskSnapshotDay = today;
        this.localFolderSyncState = 'idle';
        this.localFolderError = '';
        this.pendingLocalPayload = null;
        await this._saveConfig();
      } else if (res.reason === 'needs-permission') {
        this.localFolderState = 'needs-permission';
      }
      this._emitStatus();
      return res;
    } catch (err) {
      this.localFolderSyncState = 'error';
      this.localFolderError = err?.message || '写入本机备份失败';
      this._emitStatus();
      throw err;
    }
  }

  async pullLocalFolderNow(selection = { bookmarks: true, preferences: true, icons: true }) {
    const payload = this.pendingLocalPayload || await this.localFolder.readLatestBackup();
    await this.restoreFromPayload(payload, selection);
    this.config.lastLocalFolderRev = payload.revisionId;
    this.config.lastLocalFolderHash = payload.contentHash;
    this.config.localFolderDirty = false;
    this.config.lastLocalBackupAt = payload.exportedAt || new Date().toISOString();
    this.localFolderSyncState = 'idle';
    this.localFolderError = '';
    this.pendingLocalPayload = null;
    await this._saveConfig();
    this._emitStatus();
    return { ok: true, payload };
  }

  async exportManualBackup() {
    const payload = await this.buildCurrentPayload(true);
    this.localFolder.downloadJsonBackup(payload);
    return payload;
  }

  async importManualBackup(file) {
    return await this.localFolder.parseUploadedBackupFile(file);
  }

  // ========== 第三层：远程同步 (WebDAV / GitHub Gist) ==========

  async saveRemoteConfig(partialConfig, newSecrets = null) {
    this.config = { ...this.config, ...partialConfig };
    if (this.config.provider === 'none') {
      this.remoteState = 'idle';
      this.remoteError = '';
      if (this.remotePushTimer) {
        clearTimeout(this.remotePushTimer);
        this.remotePushTimer = null;
      }
    }
    await this._saveConfig();
    if (newSecrets && typeof newSecrets === 'object') {
      if (newSecrets.password !== undefined && newSecrets.password !== '') {
        this.secrets.password = newSecrets.password;
      }
      if (newSecrets.token !== undefined && newSecrets.token !== '') {
        this.secrets.token = newSecrets.token;
      }
      const storage = this._storage();
      if (storage) {
        await storage.set({ [SYNC_SECRETS_KEY]: this.secrets });
      }
    }
    this._emitStatus();
  }

  _sendRemoteMessage(type, extra = {}) {
    return new Promise((resolve, reject) => {
      const send = globalThis.chrome?.runtime?.sendMessage;
      if (!send) {
        reject(new Error('扩展后台通道不可用'));
        return;
      }
      send({ type, ...extra }).then(
        res => {
          if (res?.ok === false && !res?.conflict) {
            reject(new Error(res.error || '远程同步失败'));
          } else {
            resolve(res);
          }
        },
        err => reject(err)
      );
    });
  }

  async testRemoteConnection(overrideConfig = null, overrideSecrets = null) {
    const config = overrideConfig ? { ...this.config, ...overrideConfig } : this.config;
    const secrets = {
      password: overrideSecrets?.password || this.secrets.password,
      token: overrideSecrets?.token || this.secrets.token
    };
    return await this._sendRemoteMessage('sync:remote-test', { config, secrets });
  }

  scheduleRemotePush() {
    if (this.config.provider === 'none' || !this.online) return;
    if (this.remoteState === 'conflict' || this.remoteState === 'update-available') return;
    if (this.remotePushTimer) clearTimeout(this.remotePushTimer);
    this.remotePushTimer = setTimeout(() => {
      this.remotePushTimer = null;
      this.pushRemoteNow().catch(() => {});
    }, REMOTE_PUSH_DEBOUNCE_MS);
  }

  async pushRemoteNow({ force = false } = {}) {
    if (this.config.provider === 'none') throw new Error('尚未配置远程同步');
    if (!this.online) {
      this.remoteState = 'offline';
      this._emitStatus();
      return { ok: false, offline: true };
    }
    this.remoteState = 'syncing';
    this.remoteError = '';
    this._emitStatus();

    try {
      const payload = await this.buildCurrentPayload(true);
      const res = await this._sendRemoteMessage('sync:remote-push', {
        payload,
        expectedRev: this.config.lastRemoteRev,
        force
      });
      if (res.conflict) {
        this.remoteState = 'conflict';
        this._emitStatus();
        return res;
      }
      if (res.gistId && res.gistId !== this.config.gistId) {
        this.config.gistId = res.gistId;
      }
      this.config.lastRemoteRev = res.remoteRev;
      this.config.lastRemoteSyncAt = new Date().toISOString();
      this.config.lastRemoteCheckAt = Date.now();
      this.config.localDirty = false;
      await this._saveConfig();
      this.remoteState = 'idle';
      this._emitStatus();
      return res;
    } catch (err) {
      this.remoteState = 'error';
      this.remoteError = err?.message || '推送失败';
      this._emitStatus();
      throw err;
    }
  }

  async checkRemoteNow({ silent = false } = {}) {
    if (this.config.provider === 'none' || !this.online) return { ok: false };
    try {
      const res = await this._sendRemoteMessage('sync:remote-check');
      this.config.lastRemoteCheckAt = Date.now();
      await this._saveConfig();
      if (res.exists && res.remoteRev && res.remoteRev !== this.config.lastRemoteRev) {
        this.remoteState = this.config.localDirty ? 'conflict' : 'update-available';
        this._emitStatus();
      } else if (!silent) {
        this.remoteState = 'idle';
        this._emitStatus();
      }
      return res;
    } catch (err) {
      if (!silent) {
        this.remoteState = 'error';
        this.remoteError = err?.message || '检查远端失败';
        this._emitStatus();
      }
      throw err;
    }
  }

  async pullRemoteNow(selection = { bookmarks: true, preferences: true, icons: true }) {
    if (this.config.provider === 'none') throw new Error('尚未配置远程同步');
    this.remoteState = 'syncing';
    this.remoteError = '';
    this._emitStatus();
    try {
      const res = await this._sendRemoteMessage('sync:remote-pull');
      await this.restoreFromPayload(res.payload, selection);
      this.config.lastRemoteRev = res.remoteRev;
      this.config.lastRemoteSyncAt = new Date().toISOString();
      this.config.lastRemoteCheckAt = Date.now();
      this.config.localDirty = false;
      await this._saveConfig();
      this.remoteState = 'idle';
      this._emitStatus();
      return res;
    } catch (err) {
      this.remoteState = 'error';
      this.remoteError = err?.message || '拉取失败';
      this._emitStatus();
      throw err;
    }
  }

  getStatus() {
    const alert = this.guard.state.activeAlert;
    const hasAutoBackupTarget = this.config.provider !== 'none' || this.localFolderState === 'granted';
    const hasPendingRemote = this.config.provider !== 'none' && this.config.localDirty;
    const hasPendingLocal = this.localFolderState === 'granted' && this.config.localFolderDirty;
    let health = 'ok';
    if (alert) health = 'danger';
    else if (
      this.remoteState === 'conflict' ||
      this.remoteState === 'error' ||
      this.localFolderSyncState === 'conflict' ||
      this.localFolderSyncState === 'error'
    ) health = 'danger';
    else if (
      this.remoteState === 'update-available' ||
      this.localFolderState === 'needs-permission' ||
      this.localFolderSyncState === 'update-available'
    ) health = 'warning';
    else if (!this.online) health = 'offline';
    else if (hasPendingRemote || hasPendingLocal) health = 'pending';

    return {
      mode: this.config.mode,
      provider: this.config.provider,
      online: this.online,
      health,
      hasBackupProtection: this.config.mode === 'chrome' || hasAutoBackupTarget,
      snapshotCount: this.snapshots.length,
      chromeAlert: alert,
      remoteState: this.remoteState,
      remoteError: this.remoteError,
      localDirty: this.config.localDirty,
      lastRemoteSyncAt: this.config.lastRemoteSyncAt,
      lastLocalBackupAt: this.config.lastLocalBackupAt,
      localFolderState: this.localFolderState,
      localFolderName: this.localFolderName,
      localFolderSyncState: this.localFolderSyncState,
      localFolderError: this.localFolderError,
      hasPassword: Boolean(this.secrets.password),
      hasToken: Boolean(this.secrets.token),
      config: this.config
    };
  }

  _emitStatus() {
    EventBus.emit('sync:statusChanged', this.getStatus());
  }
}

export default new SyncManager();
