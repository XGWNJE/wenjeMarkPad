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
  normalizePortableTree
} from './BookmarkTreeModel.js';
import { detectChromeBookmarksCapability } from './ChromeBookmarkCapability.js';
import { ChromeSyncGuard } from './ChromeSyncGuard.js';
import { IndependentBookmarkStore } from './IndependentBookmarkStore.js';
import { NativeConfigStore } from './NativeConfigStore.js';
import { t } from '../i18n.js';

export const SYNC_CONFIG_KEY = 'markpad_sync_config_v1';
export const SYNC_SECRETS_KEY = 'markpad_sync_secrets_v1';
export const SNAPSHOTS_STORAGE_KEY = 'markpad_snapshots_v1';
const MAX_INTERNAL_SNAPSHOTS = 20;
const SHARED_SYNC_DEBOUNCE_MS = 2500;
const SHARED_POLL_INTERVAL_MS = 2500;
const SHARED_LOCKED_POLL_INTERVAL_MS = 1000;
const REMOTE_PUSH_DEBOUNCE_MS = 5000;
const REMOTE_CHECK_COOLDOWN_MS = 5 * 60 * 1000;

const DEFAULT_CONFIG = {
  mode: 'independent', // 'chrome' | 'independent'
  provider: 'none', // 'none' | 'webdav' | 'gist'
  webdavUrl: '',
  webdavUsername: '',
  gistId: '',
  autoRemoteSync: true,
  lastRemoteRev: null,
  lastRemoteSyncAt: null,
  lastRemoteCheckAt: 0,
  lastSharedConfigSyncAt: null,
  lastSharedConfigRev: null,
  lastSharedConfigHash: null,
  lastDiskSnapshotDay: null,
  localDirty: false,
  sharedConfigDirty: false
};

export class SyncManager {
  constructor() {
    this.config = { ...DEFAULT_CONFIG };
    this.secrets = { password: '', token: '' };
    this.snapshots = [];
    this.independentStore = new IndependentBookmarkStore();
    this.guard = new ChromeSyncGuard();
    this.sharedConfig = new NativeConfigStore();

    this.initialized = false;
    this.sharedSyncTimer = null;
    this.remotePushTimer = null;
    this._sharedPollTimer = null;
    this._sharedPollIntervalMs = SHARED_POLL_INTERVAL_MS;
    this._sharedPollInFlight = false;
    this.mcpRemote = null;
    this.mcpLock = { locked: false };

    this.chromeBookmarksSupported = true;
    this.chromeBookmarksUnsupportedReason = '';

    this.sharedConfigState = 'unavailable'; // 'unavailable' | 'connected'
    this.sharedConfigPath = '';
    this.sharedConfigSyncState = 'idle'; // 'idle' | 'update-available' | 'conflict' | 'error'
    this.sharedConfigError = '';
    this.pendingSharedPayload = null;
    this._lastSharedCheckAt = 0;

    this.remoteState = 'idle'; // 'idle' | 'syncing' | 'offline' | 'error' | 'update-available' | 'conflict'
    this.remoteError = '';
    this.online = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
  }

  _storage() {
    return globalThis.chrome?.storage?.local || null;
  }

  isIndependentMode() {
    return !this.chromeBookmarksSupported || this.config.mode === 'independent';
  }

  isMcpEditing() {
    return Boolean(this.mcpLock?.locked);
  }

  async init() {
    if (this.initialized) return;
    const storage = this._storage();
    if (storage) {
      try {
        const res = await storage.get([SYNC_CONFIG_KEY, SYNC_SECRETS_KEY, SNAPSHOTS_STORAGE_KEY]);
        if (res?.[SYNC_CONFIG_KEY]) {
          const loaded = res[SYNC_CONFIG_KEY];
          this.config = {
            ...DEFAULT_CONFIG,
            ...loaded,
            lastSharedConfigSyncAt: loaded.lastSharedConfigSyncAt ?? loaded.lastLocalBackupAt ?? null,
            lastSharedConfigRev: loaded.lastSharedConfigRev ?? loaded.lastLocalFolderRev ?? null,
            lastSharedConfigHash: loaded.lastSharedConfigHash ?? loaded.lastLocalFolderHash ?? null,
            sharedConfigDirty: loaded.sharedConfigDirty ?? loaded.localFolderDirty ?? false
          };
        }
        if (res?.[SYNC_SECRETS_KEY]) this.secrets = { password: '', token: '', ...res[SYNC_SECRETS_KEY] };
        if (Array.isArray(res?.[SNAPSHOTS_STORAGE_KEY])) this.snapshots = res[SNAPSHOTS_STORAGE_KEY];
      } catch {}
    }

    await syncPreferencesWithChromeStorage(storage, globalThis.localStorage);
    await this.guard.load();

    const capability = await detectChromeBookmarksCapability(globalThis.chrome);
    this.chromeBookmarksSupported = capability.available;
    this.chromeBookmarksUnsupportedReason = capability.available ? '' : (capability.reason || 'unsupported');
    if (!this.chromeBookmarksSupported && this.config.mode !== 'independent') {
      this.config.mode = 'independent';
      await this.guard.clearAlert();
      await this._saveConfig();
    }

    BookmarkStore.setSyncBridge({
      isIndependentMode: () => this.isIndependentMode(),
      isMcpEditing: () => this.isMcpEditing(),
      independentStore: this.independentStore,
      beginLocalWrite: () => this.guard.beginLocalWrite(),
      endLocalWrite: (meta) => {
        this.guard.endLocalWrite(meta);
        this.onLocalMutation('bookmark');
        if (!this.isIndependentMode() && meta) {
          this._syncChromeBaselineAfterLocalWrite().catch(() => {});
        }
      },
      onChromeBookmarkEvent: (type) => this._onChromeBookmarkEvent(type)
    });

    if (this.isIndependentMode()) {
      await this.guard.clearAlert();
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

    await this.connectSharedConfig({ autoAdopt: true }).catch(() => {});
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
        if (globalThis.document.visibilityState !== 'visible') {
          this.stopSharedConfigPolling();
          return;
        }
        if (this.sharedConfigState !== 'connected') return;
        this._startSharedConfigPolling();
        if (Date.now() - this._lastSharedCheckAt < 3000) return;
        this.pollSharedConfigOnce().catch(() => {});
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

  async _syncChromeBaselineAfterLocalWrite() {
    if (this.isIndependentMode() || !globalThis.chrome?.bookmarks?.getTree) return;
    if (this._baselineSyncPromise) {
      this._baselineSyncQueued = true;
      return this._baselineSyncPromise;
    }
    this._baselineSyncPromise = (async () => {
      do {
        this._baselineSyncQueued = false;
        if (this.isIndependentMode()) break;
        try {
          const chromeTree = await globalThis.chrome.bookmarks.getTree();
          const portable = extractChromeBookmarkBarTree(chromeTree);
          await this.guard.syncBaselineAfterLocalWrite(portable);
        } catch {}
      } while (this._baselineSyncQueued);
    })().finally(() => {
      this._baselineSyncPromise = null;
    });
    return this._baselineSyncPromise;
  }

  async _onChromeBookmarkEvent() {
    if (this.isIndependentMode()) return;
    if (await this.guard.isAnyLocalWriteActive()) return;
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
    this.config.sharedConfigDirty = true;
    this._saveConfig();
    this.scheduleSharedConfigSync();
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
      mode: this.isIndependentMode() ? 'independent' : 'chrome',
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
      mode: this.isIndependentMode() ? 'independent' : 'chrome',
      bookmarks: tree,
      preferences: readPreferences(globalThis.localStorage),
      ...icons,
      includeSiteIcons: false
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
    if (nextMode === 'chrome' && !this.chromeBookmarksSupported) {
      throw new Error(t('errChromeBookmarksLocked'));
    }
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
      await this.guard.clearAlert();
    } else {
      if (resolution === 'push-independent-to-chrome') {
        await this._writePortableTreeToChrome(indepTree);
      } else {
        await this.guard.updateBaseline(chromeTree, Date.now(), { clearAlert: true });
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
    if (!this.chromeBookmarksSupported) {
      throw new Error(t('errChromeBookmarksUnsupported'));
    }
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
    if (!this.chromeBookmarksSupported) {
      throw new Error(t('errChromeBookmarksUnsupported'));
    }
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
      await this.guard.updateBaseline(fresh, Date.now(), { clearAlert: true });
      BookmarkStore.invalidateCache();
    } finally {
      this.guard.endLocalWrite(null);
    }
  }

  async resolveChromeOverwrite(action) {
    if (this.isIndependentMode()) {
      await this.guard.clearAlert();
      this._emitStatus();
      return { ok: true, cleared: true };
    }
    if (!this.chromeBookmarksSupported) return { ok: false };
    if (action === 'restore-local') {
      const baseline = this.guard.prepareRestoreBaseline();
      if (!baseline) throw new Error(t('errNoLocalBaseline'));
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
    if (!found) throw new Error(t('errSnapshotNotFound'));
    return await this.restoreFromPayload(found.payload, selection);
  }

  // ========== 第二层：预设路径统一配置与手动导出导入 ==========

  _updateMcpRemote(nextRemote) {
    const normalized = nextRemote && typeof nextRemote === 'object' && typeof nextRemote.gistId === 'string' && nextRemote.gistId.trim()
      ? {
          gistId: nextRemote.gistId.trim(),
          lastBackupAt: typeof nextRemote.lastBackupAt === 'string' ? nextRemote.lastBackupAt : ''
        }
      : null;
    const prevKey = this.mcpRemote ? `${this.mcpRemote.gistId}|${this.mcpRemote.lastBackupAt}` : '';
    const nextKey = normalized ? `${normalized.gistId}|${normalized.lastBackupAt}` : '';
    if (prevKey === nextKey) return false;
    this.mcpRemote = normalized;
    this._emitStatus();
    return true;
  }

  _updateMcpLock(nextLock) {
    const normalized = nextLock && typeof nextLock === 'object' && nextLock.locked
      ? {
          locked: true,
          owner: String(nextLock.owner || 'markpad-mcp'),
          operation: String(nextLock.operation || ''),
          startedAt: String(nextLock.startedAt || ''),
          expiresAt: Number(nextLock.expiresAt) || 0,
          session: Boolean(nextLock.session)
        }
      : { locked: false };
    const wasLocked = Boolean(this.mcpLock?.locked);
    const prevKey = wasLocked ? `${this.mcpLock.operation}|${this.mcpLock.expiresAt}` : '0';
    const nextKey = normalized.locked ? `${normalized.operation}|${normalized.expiresAt}` : '0';
    if (prevKey === nextKey && wasLocked === normalized.locked) return false;
    this.mcpLock = normalized;
    if (wasLocked !== normalized.locked) {
      EventBus.emit('mcp:lockChanged', normalized);
      this._restartPollingIfConnected();
    }
    this._emitStatus();
    return true;
  }

  _restartPollingIfConnected() {
    if (this.sharedConfigState !== 'connected') return;
    this.stopSharedConfigPolling();
    this._startSharedConfigPolling();
  }

  _startSharedConfigPolling() {
    if (this.sharedConfigState !== 'connected') return;
    if (typeof globalThis.document?.visibilityState === 'string' && globalThis.document.visibilityState === 'hidden') return;
    if (this._sharedPollTimer) return;
    const interval = this.isMcpEditing() ? SHARED_LOCKED_POLL_INTERVAL_MS : SHARED_POLL_INTERVAL_MS;
    this._sharedPollIntervalMs = interval;
    this._sharedPollTimer = setInterval(() => {
      this.pollSharedConfigOnce().catch(() => {});
    }, interval);
    this._sharedPollTimer?.unref?.();
  }

  stopSharedConfigPolling() {
    if (this._sharedPollTimer) {
      clearInterval(this._sharedPollTimer);
      this._sharedPollTimer = null;
    }
  }

  async pollSharedConfigOnce() {
    if (this._sharedPollInFlight || this.sharedConfigState !== 'connected') return { ok: false, skipped: true };
    if (typeof this.sharedConfig?.stat !== 'function') return { ok: false, skipped: true };
    this._sharedPollInFlight = true;
    try {
      const wasLocked = this.isMcpEditing();
      const stat = await this.sharedConfig.stat();
      if (stat && Object.hasOwn(stat, 'mcpRemote')) {
        this._updateMcpRemote(stat.mcpRemote);
      }
      if (stat && Object.hasOwn(stat, 'mcpLock')) {
        this._updateMcpLock(stat.mcpLock);
      }
      const justUnlocked = wasLocked && !this.isMcpEditing();
      if ((justUnlocked || (stat?.exists && !stat?.corrupted && stat.revisionId && stat.revisionId !== this.config.lastSharedConfigRev))) {
        return await this.checkSharedConfigNow({ silent: true, autoPullIfClean: true });
      }
      return { ok: true, status: 'unchanged' };
    } finally {
      this._sharedPollInFlight = false;
    }
  }

  async connectSharedConfig({ autoAdopt = false } = {}) {
    const ping = await this.sharedConfig.ping();
    if (!ping.available) {
      this.sharedConfigState = 'unavailable';
      this.sharedConfigPath = '';
      this.sharedConfigSyncState = 'idle';
      this.sharedConfigError = '';
      this.pendingSharedPayload = null;
      this.stopSharedConfigPolling();
      this._updateMcpLock({ locked: false });
      this._emitStatus();
      return { available: false, error: ping.error || '' };
    }

    this.sharedConfigState = 'connected';
    this.sharedConfigPath = ping.configPath || '';
    this.sharedConfigError = '';
    if (Object.hasOwn(ping, 'mcpRemote')) {
      this._updateMcpRemote(ping.mcpRemote);
    }
    if (Object.hasOwn(ping, 'mcpLock')) {
      this._updateMcpLock(ping.mcpLock);
    }

    if (autoAdopt) {
      try {
        const stat = await this.sharedConfig.stat();
        if (stat && Object.hasOwn(stat, 'mcpRemote')) {
          this._updateMcpRemote(stat.mcpRemote);
        }
        if (stat && Object.hasOwn(stat, 'mcpLock')) {
          this._updateMcpLock(stat.mcpLock);
        }
        if (!stat.exists) {
          await this.syncToSharedConfigNow({ createDiskSnapshot: true, force: true });
        } else if (stat.corrupted) {
          this.sharedConfigSyncState = 'error';
          this.sharedConfigError = stat.error || t('errSharedConfigMalformed');
        } else if (!this.config.lastSharedConfigRev) {
          const readRes = await this.sharedConfig.readConfig();
          if (readRes.exists && !readRes.corrupted && readRes.payload) {
            const currentPayload = await this.buildCurrentPayload(false);
            if (currentPayload.contentHash === readRes.payload.contentHash) {
              this.config.lastSharedConfigRev = readRes.payload.revisionId;
              this.config.lastSharedConfigHash = readRes.payload.contentHash;
              this.config.lastSharedConfigSyncAt = readRes.payload.exportedAt || new Date().toISOString();
              this.config.sharedConfigDirty = false;
              this.sharedConfigSyncState = 'idle';
              await this._saveConfig();
            } else {
              await this.saveInternalSnapshot(null, 'before-adopt-shared');
              this.pendingSharedPayload = readRes.payload;
              await this.pullSharedConfigNow();
            }
          }
        } else {
          await this.checkSharedConfigNow({ silent: true, autoPullIfClean: true });
        }
      } catch (err) {
        this.sharedConfigSyncState = 'error';
        this.sharedConfigError = err?.message || t('errSharedConfigReadFailed');
      }
    }

    this._startSharedConfigPolling();
    this._emitStatus();
    return { available: true, configPath: this.sharedConfigPath };
  }

  scheduleSharedConfigSync() {
    if (this.sharedConfigState !== 'connected') return;
    if (this.sharedConfigSyncState === 'conflict' || this.sharedConfigSyncState === 'update-available') return;
    if (this.sharedSyncTimer) clearTimeout(this.sharedSyncTimer);
    this.sharedSyncTimer = setTimeout(() => {
      this.sharedSyncTimer = null;
      this.syncToSharedConfigNow().catch(() => {});
    }, SHARED_SYNC_DEBOUNCE_MS);
  }

  async checkSharedConfigNow({ silent = false, autoPullIfClean = false } = {}) {
    if (this.sharedConfigState !== 'connected') return { ok: false, unavailable: true };
    this._lastSharedCheckAt = Date.now();
    try {
      const readRes = await this.sharedConfig.readConfig();
      if (!readRes.exists) {
        return { ok: true, exists: false };
      }
      if (readRes.corrupted) {
        this.sharedConfigSyncState = 'error';
        this.sharedConfigError = readRes.error?.message || t('errSharedConfigMalformed');
        this._emitStatus();
        return { ok: false, corrupted: true };
      }

      if (readRes.payload.revisionId !== this.config.lastSharedConfigRev) {
        const currentPayload = await this.buildCurrentPayload(false);
        if (currentPayload.contentHash === readRes.payload.contentHash) {
          this.config.lastSharedConfigRev = readRes.payload.revisionId;
          this.config.lastSharedConfigHash = readRes.payload.contentHash;
          this.config.lastSharedConfigSyncAt = readRes.payload.exportedAt || this.config.lastSharedConfigSyncAt;
          this.config.sharedConfigDirty = false;
          this.sharedConfigSyncState = 'idle';
          this.sharedConfigError = '';
          this.pendingSharedPayload = null;
          await this._saveConfig();
          this._emitStatus();
          return { ok: true, exists: true, status: 'up-to-date' };
        }

        const hasLocalChanges = Boolean(
          this.config.sharedConfigDirty &&
          this.config.lastSharedConfigHash &&
          currentPayload.contentHash !== this.config.lastSharedConfigHash
        );

        this.pendingSharedPayload = readRes.payload;
        if (!hasLocalChanges && autoPullIfClean) {
          await this.pullSharedConfigNow();
          return { ok: true, exists: true, status: 'auto-pulled', payload: readRes.payload };
        }

        this.sharedConfigSyncState = hasLocalChanges ? 'conflict' : 'update-available';
        this.sharedConfigError = '';
        this._emitStatus();
        return { ok: true, exists: true, status: this.sharedConfigSyncState, payload: readRes.payload };
      }

      if (!silent || this.sharedConfigSyncState !== 'idle') {
        this.sharedConfigSyncState = 'idle';
        this.sharedConfigError = '';
        this.pendingSharedPayload = null;
        this._emitStatus();
      }
      return { ok: true, exists: true, status: 'up-to-date' };
    } catch (err) {
      if (!silent) {
        this.sharedConfigSyncState = 'error';
        this.sharedConfigError = err?.message || t('errSharedConfigCheckFailed');
        this._emitStatus();
      }
      throw err;
    }
  }

  async syncToSharedConfigNow({ createDiskSnapshot = false, force = false } = {}) {
    if (this.sharedConfigState !== 'connected') {
      return { ok: false, reason: 'unavailable' };
    }
    const payload = await this.buildCurrentPayload(false);
    if (!force) {
      const stat = await this.sharedConfig.stat();
      if (
        stat.exists &&
        !stat.corrupted &&
        this.config.lastSharedConfigRev &&
        stat.revisionId !== this.config.lastSharedConfigRev &&
        stat.contentHash !== payload.contentHash
      ) {
        const readRes = await this.sharedConfig.readConfig().catch(() => null);
        if (readRes?.exists && !readRes.corrupted && readRes.payload) {
          this.pendingSharedPayload = readRes.payload;
        }
        this.sharedConfigSyncState = 'conflict';
        this.sharedConfigError = '';
        this._emitStatus();
        return { ok: false, conflict: true, existingPayload: this.pendingSharedPayload };
      }
    }

    const today = new Date().toISOString().slice(0, 10);
    const shouldSnapshot = createDiskSnapshot || this.config.lastDiskSnapshotDay !== today;
    try {
      const res = await this.sharedConfig.writeConfig(payload, { createDiskSnapshot: shouldSnapshot });
      if (res.ok) {
        this.config.lastSharedConfigSyncAt = new Date().toISOString();
        this.config.lastSharedConfigRev = payload.revisionId;
        this.config.lastSharedConfigHash = payload.contentHash;
        this.config.sharedConfigDirty = false;
        if (shouldSnapshot) this.config.lastDiskSnapshotDay = today;
        this.sharedConfigSyncState = 'idle';
        this.sharedConfigError = '';
        this.pendingSharedPayload = null;
        await this._saveConfig();
      }
      this._emitStatus();
      return res;
    } catch (err) {
      this.sharedConfigSyncState = 'error';
      this.sharedConfigError = err?.message || t('errSharedConfigWriteFailed');
      this._emitStatus();
      throw err;
    }
  }

  async pullSharedConfigNow(selection = { bookmarks: true, preferences: true, icons: true }) {
    let payload = this.pendingSharedPayload;
    if (!payload) {
      const readRes = await this.sharedConfig.readConfig();
      if (!readRes.exists || readRes.corrupted || !readRes.payload) {
        throw new Error(readRes.error?.message || t('syncStatusInvalidSharedFile'));
      }
      payload = readRes.payload;
    }
    await this.restoreFromPayload(payload, selection);
    this.config.lastSharedConfigRev = payload.revisionId;
    this.config.lastSharedConfigHash = payload.contentHash;
    this.config.sharedConfigDirty = false;
    this.config.lastSharedConfigSyncAt = payload.exportedAt || new Date().toISOString();
    this.sharedConfigSyncState = 'idle';
    this.sharedConfigError = '';
    this.pendingSharedPayload = null;
    await this._saveConfig();
    this._emitStatus();
    return { ok: true, payload };
  }

  async exportManualBackup() {
    const payload = await this.buildCurrentPayload(true);
    this.sharedConfig.downloadJsonBackup(payload);
    return payload;
  }

  async importManualBackup(file) {
    return await this.sharedConfig.parseUploadedBackupFile(file);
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
        reject(new Error(t('errNativeChannelUnavailable')));
        return;
      }
      send({ type, ...extra }).then(
        res => {
          if (res?.ok === false && !res?.conflict) {
            reject(new Error(res.error || t('bgRemoteSyncFailed')));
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
    if (this.config.provider === 'none') throw new Error(t('errRemoteNotConfigured'));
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
      this.remoteError = err?.message || t('errRemotePushFailed');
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
        this.remoteError = err?.message || t('errRemoteCheckFailed');
        this._emitStatus();
      }
      throw err;
    }
  }

  async pullRemoteNow(selection = { bookmarks: true, preferences: true, icons: true }) {
    if (this.config.provider === 'none') throw new Error(t('errRemoteNotConfigured'));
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
      this.remoteError = err?.message || t('errRemotePullFailed');
      this._emitStatus();
      throw err;
    }
  }

  getStatus() {
    const alert = !this.isIndependentMode() ? this.guard.state.activeAlert : null;
    const mode = this.isIndependentMode() ? 'independent' : 'chrome';
    const hasAutoBackupTarget = this.config.provider !== 'none'
      || this.sharedConfigState === 'connected'
      || Boolean(this.mcpRemote?.gistId);
    const hasPendingRemote = this.config.provider !== 'none' && this.config.localDirty;
    const hasPendingShared = this.sharedConfigState === 'connected' && this.config.sharedConfigDirty;
    let health = 'ok';
    if (alert) health = 'danger';
    else if (
      this.remoteState === 'conflict' ||
      this.remoteState === 'error' ||
      this.sharedConfigSyncState === 'conflict' ||
      this.sharedConfigSyncState === 'error'
    ) health = 'danger';
    else if (
      this.remoteState === 'update-available' ||
      this.sharedConfigSyncState === 'update-available'
    ) health = 'warning';
    else if (!this.online) health = 'offline';
    else if (hasPendingRemote || hasPendingShared) health = 'pending';

    return {
      mode,
      chromeBookmarksSupported: this.chromeBookmarksSupported,
      chromeBookmarksUnsupportedReason: this.chromeBookmarksUnsupportedReason,
      provider: this.config.provider,
      online: this.online,
      health,
      hasBackupProtection: mode === 'chrome' || hasAutoBackupTarget,
      snapshotCount: this.snapshots.length,
      chromeAlert: alert,
      remoteState: this.remoteState,
      remoteError: this.remoteError,
      localDirty: this.config.localDirty,
      lastRemoteSyncAt: this.config.lastRemoteSyncAt,
      lastSharedConfigSyncAt: this.config.lastSharedConfigSyncAt,
      sharedConfigState: this.sharedConfigState,
      sharedConfigPath: this.sharedConfigPath,
      sharedConfigSyncState: this.sharedConfigSyncState,
      sharedConfigError: this.sharedConfigError,
      hasPassword: Boolean(this.secrets.password),
      hasToken: Boolean(this.secrets.token),
      mcpRemote: this.mcpRemote,
      mcpLock: this.mcpLock,
      config: this.config
    };
  }

  _emitStatus() {
    EventBus.emit('sync:statusChanged', this.getStatus());
  }
}

export default new SyncManager();
