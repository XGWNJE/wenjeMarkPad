/**
 * LocalFolderBackup - 本机备份文件夹自动落盘（File System Access API + IndexedDB 句柄）
 * 以及手动单文件导出/导入兜底。
 */
import { validateBackupPayload } from './BackupSnapshot.js';

const IDB_NAME = 'markpad_fs_handles_v1';
const IDB_STORE = 'handles';
const IDB_KEY = 'backupDir';
const LATEST_FILENAME = 'markpad-latest.json';
const SNAPSHOTS_DIR = 'snapshots';

function formatSnapshotTimestamp(date = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isTransientLockError(err) {
  return err?.name === 'NoModificationAllowedError' || err?.name === 'InvalidStateError';
}

export class LocalFolderBackup {
  constructor() {
    this.dirHandle = null;
  }

  isSupported() {
    return typeof globalThis.showDirectoryPicker === 'function';
  }

  _openDb() {
    return new Promise((resolve, reject) => {
      if (typeof globalThis.indexedDB === 'undefined') {
        reject(new Error('IndexedDB 不可用'));
        return;
      }
      const req = globalThis.indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('打开句柄数据库失败'));
    });
  }

  async loadHandle() {
    if (this.dirHandle) return this.dirHandle;
    try {
      const db = await this._openDb();
      const handle = await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
      this.dirHandle = handle || null;
      return this.dirHandle;
    } catch {
      return null;
    }
  }

  async _saveHandle(handle) {
    this.dirHandle = handle;
    const db = await this._openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const req = handle
        ? tx.objectStore(IDB_STORE).put(handle, IDB_KEY)
        : tx.objectStore(IDB_STORE).delete(IDB_KEY);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  async bindDirectory() {
    if (!this.isSupported()) {
      throw new Error('当前浏览器不支持本机文件夹自动备份');
    }
    const handle = await globalThis.showDirectoryPicker({ mode: 'readwrite' });
    await this._saveHandle(handle);
    return { name: handle.name };
  }

  async unbindDirectory() {
    await this._saveHandle(null);
  }

  async checkPermission() {
    const handle = await this.loadHandle();
    if (!handle) return 'unbound';
    try {
      const state = await handle.queryPermission({ mode: 'readwrite' });
      return state === 'granted' ? 'granted' : 'needs-permission';
    } catch {
      return 'needs-permission';
    }
  }

  async requestPermission() {
    const handle = await this.loadHandle();
    if (!handle) return false;
    try {
      const state = await handle.requestPermission({ mode: 'readwrite' });
      return state === 'granted';
    } catch {
      return false;
    }
  }

  async _writeTextFile(fileHandle, text, maxAttempts = 3) {
    const backoffs = [200, 500];
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const writable = await fileHandle.createWritable();
        await writable.write(text);
        await writable.close();
        return;
      } catch (err) {
        if (!isTransientLockError(err)) throw err;
        if (attempt === maxAttempts - 1) {
          throw new Error('本机备份文件正被另一个浏览器占用，请稍后重试');
        }
        await sleep(backoffs[attempt] ?? 500);
      }
    }
  }

  async peekLatestBackup() {
    const handle = await this.loadHandle();
    if (!handle) return { exists: false, reason: 'unbound' };
    const perm = await this.checkPermission();
    if (perm !== 'granted') return { exists: false, reason: 'needs-permission' };

    let fileHandle;
    try {
      fileHandle = await handle.getFileHandle(LATEST_FILENAME);
    } catch (err) {
      if (err?.name === 'NotFoundError') {
        return { exists: false, reason: 'not-found' };
      }
      throw err;
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const file = await fileHandle.getFile();
        const payload = validateBackupPayload(await file.text());
        return { exists: true, payload };
      } catch (err) {
        if (attempt === 0) {
          await sleep(150);
          continue;
        }
        return { exists: true, corrupted: true, error: err };
      }
    }
    return { exists: false, reason: 'not-found' };
  }

  async writeBackup(payload, { createDiskSnapshot = false, maxSnapshots = 10 } = {}) {
    const handle = await this.loadHandle();
    if (!handle) return { ok: false, reason: 'unbound' };
    const perm = await this.checkPermission();
    if (perm !== 'granted') return { ok: false, reason: 'needs-permission' };

    const jsonText = JSON.stringify(payload, null, 2);
    const latestFile = await handle.getFileHandle(LATEST_FILENAME, { create: true });
    await this._writeTextFile(latestFile, jsonText);

    if (createDiskSnapshot) {
      const snapDir = await handle.getDirectoryHandle(SNAPSHOTS_DIR, { create: true });
      const snapName = `markpad-${formatSnapshotTimestamp()}-${Math.random().toString(36).slice(2, 6)}.json`;
      const snapFile = await snapDir.getFileHandle(snapName, { create: true });
      await this._writeTextFile(snapFile, jsonText);

      // 滚动清理超出 maxSnapshots 的旧快照
      const names = [];
      for await (const [name, entry] of snapDir.entries()) {
        if (entry.kind === 'file' && name.startsWith('markpad-') && name.endsWith('.json')) {
          names.push(name);
        }
      }
      names.sort().reverse();
      for (const oldName of names.slice(maxSnapshots)) {
        try {
          await snapDir.removeEntry(oldName);
        } catch {}
      }
    }

    return { ok: true, folderName: handle.name };
  }

  async readLatestBackup() {
    const handle = await this.loadHandle();
    if (!handle) throw new Error('尚未绑定本机备份文件夹');
    const perm = await this.checkPermission();
    if (perm !== 'granted') throw new Error('本机备份文件夹需要重新授权');
    const fileHandle = await handle.getFileHandle(LATEST_FILENAME);
    const file = await fileHandle.getFile();
    return validateBackupPayload(await file.text());
  }

  async listDiskSnapshots() {
    const handle = await this.loadHandle();
    if (!handle) return [];
    const perm = await this.checkPermission();
    if (perm !== 'granted') return [];
    try {
      const snapDir = await handle.getDirectoryHandle(SNAPSHOTS_DIR);
      const list = [];
      for await (const [name, entry] of snapDir.entries()) {
        if (entry.kind === 'file' && name.endsWith('.json')) {
          list.push(name);
        }
      }
      return list.sort().reverse();
    } catch {
      return [];
    }
  }

  async readDiskSnapshot(filename) {
    const handle = await this.loadHandle();
    if (!handle) throw new Error('尚未绑定本机备份文件夹');
    const snapDir = await handle.getDirectoryHandle(SNAPSHOTS_DIR);
    const fileHandle = await snapDir.getFileHandle(filename);
    const file = await fileHandle.getFile();
    return validateBackupPayload(await file.text());
  }

  downloadJsonBackup(payload, filename = `markpad-backup-${formatSnapshotTimestamp()}.json`) {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async parseUploadedBackupFile(file) {
    if (!file) throw new Error('未选择备份文件');
    const text = await file.text();
    return validateBackupPayload(text);
  }
}
