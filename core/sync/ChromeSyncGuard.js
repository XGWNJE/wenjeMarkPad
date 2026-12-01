/**
 * ChromeSyncGuard - Chrome 书签分层防覆盖护盾
 * 区分 MarkPad 自身写操作与 Chrome 外部同步改动；零星小改动静默记日志，
 * 批量变更或覆盖/删除近期本地改动时保留基准快照并触发告警。
 */
import { computeBookmarkFingerprint } from './BookmarkFingerprint.js';
import { diffBookmarkTrees, hashBookmarkTree, normalizePortableTree } from './BookmarkTreeModel.js';

export const SYNC_GUARD_STORAGE_KEY = 'markpad_sync_guard_v1';
const LOCAL_WRITE_GRACE_MS = 1200;
const RECENT_EDIT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_RECENT_EDITS = 200;
const MAX_EXTERNAL_LOG = 30;

export class ChromeSyncGuard {
  constructor(storageArea = null) {
    this.storageArea = storageArea || globalThis.chrome?.storage?.local || null;
    this.localWriteDepth = 0;
    this.localWriteGraceUntil = 0;
    this.state = {
      baselineTree: null,
      baselineHash: null,
      baselineAt: null,
      recentLocalEdits: [],
      externalLog: [],
      activeAlert: null
    };
  }

  _getStorage() {
    return this.storageArea || globalThis.chrome?.storage?.local || null;
  }

  async load() {
    const storage = this._getStorage();
    if (!storage) return this.state;
    try {
      const result = await storage.get(SYNC_GUARD_STORAGE_KEY);
      const raw = result?.[SYNC_GUARD_STORAGE_KEY];
      if (raw && typeof raw === 'object') {
        this.state = {
          baselineTree: raw.baselineTree ? normalizePortableTree(raw.baselineTree) : null,
          baselineHash: raw.baselineHash || null,
          baselineAt: raw.baselineAt || null,
          recentLocalEdits: Array.isArray(raw.recentLocalEdits) ? raw.recentLocalEdits : [],
          externalLog: Array.isArray(raw.externalLog) ? raw.externalLog : [],
          activeAlert: raw.activeAlert || null
        };
      }
    } catch {}
    return this.state;
  }

  async save() {
    const storage = this._getStorage();
    if (!storage) return;
    try {
      await storage.set({ [SYNC_GUARD_STORAGE_KEY]: this.state });
    } catch {}
  }

  isLocalWriteActive(now = Date.now()) {
    return this.localWriteDepth > 0 || now <= this.localWriteGraceUntil;
  }

  beginLocalWrite() {
    this.localWriteDepth++;
  }

  endLocalWrite(meta = null, now = Date.now()) {
    this.localWriteDepth = Math.max(0, this.localWriteDepth - 1);
    if (this.localWriteDepth === 0) {
      this.localWriteGraceUntil = now + LOCAL_WRITE_GRACE_MS;
    }
    if (meta && (meta.fingerprint || meta.title || meta.url)) {
      const fp = meta.fingerprint || computeBookmarkFingerprint({ title: meta.title, url: meta.url });
      if (fp) {
        this._pruneRecentEdits(now);
        this.state.recentLocalEdits.unshift({ fp, action: meta.action || 'edit', at: now });
        if (this.state.recentLocalEdits.length > MAX_RECENT_EDITS) {
          this.state.recentLocalEdits.length = MAX_RECENT_EDITS;
        }
      }
    }
  }

  _pruneRecentEdits(now = Date.now()) {
    this.state.recentLocalEdits = (this.state.recentLocalEdits || []).filter(
      item => item && now - (item.at || 0) <= RECENT_EDIT_TTL_MS
    );
  }

  async updateBaseline(tree, now = Date.now()) {
    const normalized = normalizePortableTree(tree);
    this.state.baselineTree = normalized;
    this.state.baselineHash = hashBookmarkTree(normalized);
    this.state.baselineAt = new Date(now).toISOString();
    await this.save();
  }

  async handleExternalChange(currentTree, { source = 'event', saveSnapshot = null, now = Date.now() } = {}) {
    const normalized = normalizePortableTree(currentTree);
    if (!this.state.baselineTree) {
      await this.updateBaseline(normalized, now);
      return { status: 'initialized', alert: null };
    }

    const diff = diffBookmarkTrees(this.state.baselineTree, normalized);
    if (diff.identical) {
      return { status: 'unchanged', alert: this.state.activeAlert };
    }

    if (typeof saveSnapshot === 'function') {
      await saveSnapshot(this.state.baselineTree, 'before-chrome-external');
    }

    this._pruneRecentEdits(now);
    const recentFps = new Set(this.state.recentLocalEdits.map(item => item.fp));
    const touchedItems = [...diff.removed, ...diff.modified, ...diff.moved];
    const touchedRecentLocal = touchedItems.some(item => item.fp && recentFps.has(item.fp));

    const isOverwriteSuspected = diff.totalChanges >= 3 || diff.removed.length >= 2 || touchedRecentLocal;

    const logEntry = {
      at: new Date(now).toISOString(),
      source,
      totalChanges: diff.totalChanges,
      added: diff.added.length,
      removed: diff.removed.length,
      modified: diff.modified.length,
      moved: diff.moved.length,
      suspectedOverwrite: isOverwriteSuspected
    };
    this.state.externalLog.unshift(logEntry);
    if (this.state.externalLog.length > MAX_EXTERNAL_LOG) {
      this.state.externalLog.length = MAX_EXTERNAL_LOG;
    }

    if (isOverwriteSuspected) {
      this.state.activeAlert = {
        kind: 'chrome-overwrite',
        detectedAt: new Date(now).toISOString(),
        source,
        touchedRecentLocal,
        diff
      };
      // 冻结 baselineTree 不被覆盖，等待用户决定还原还是接受
      await this.save();
      return { status: 'alert', alert: this.state.activeAlert, diff };
    }

    // 零星小改动：静默接受并更新基准
    this.state.baselineTree = normalized;
    this.state.baselineHash = hashBookmarkTree(normalized);
    this.state.baselineAt = new Date(now).toISOString();
    await this.save();
    return { status: 'silent', alert: this.state.activeAlert, diff };
  }

  async acceptChromeVersion(currentTree, now = Date.now()) {
    this.state.activeAlert = null;
    await this.updateBaseline(currentTree, now);
  }

  prepareRestoreBaseline() {
    return this.state.baselineTree ? normalizePortableTree(this.state.baselineTree) : null;
  }

  clearAlert() {
    this.state.activeAlert = null;
  }
}
