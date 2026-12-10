/**
 * NativeConfigStore - 通过 Native Messaging 自动读写预设路径下的统一配置文件，
 * 并提供手动单文件 JSON 导出/导入兜底。
 */
import { validateBackupPayload } from './BackupSnapshot.js';
import { t } from '../i18n.js';

function formatSnapshotTimestamp(date = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export class NativeConfigStore {
  _send(type, extra = {}) {
    return new Promise((resolve, reject) => {
      const send = globalThis.chrome?.runtime?.sendMessage;
      if (!send) {
        const err = new Error(t('errNativeChannelUnavailable'));
        err.unavailable = true;
        reject(err);
        return;
      }
      Promise.resolve(send({ type, ...extra })).then(
        res => {
          if (!res || res.ok === false) {
            const err = new Error(res?.error || t('errNativeCommFailed'));
            err.unavailable = Boolean(res?.unavailable);
            reject(err);
          } else {
            resolve(res);
          }
        },
        err => {
          const wrapped = new Error(err?.message || t('errNativeCommFailed'));
          wrapped.unavailable = true;
          reject(wrapped);
        }
      );
    });
  }

  async ping() {
    try {
      const res = await this._send('sync:native-ping');
      return {
        available: true,
        configPath: res.configPath || '',
        snapshotsDir: res.snapshotsDir || '',
        protocolVersion: res.protocolVersion || 1,
        mcpRemote: res.mcpRemote ?? null,
        mcpLock: res.mcpLock ?? { locked: false }
      };
    } catch (err) {
      return {
        available: false,
        error: err?.message || t('errNativeNotConnected')
      };
    }
  }

  async stat() {
    return await this._send('sync:native-stat');
  }

  async readConfig() {
    const res = await this._send('sync:native-read');
    if (!res.exists) {
      return { exists: false, configPath: res.configPath || '' };
    }
    try {
      const payload = validateBackupPayload(res.text);
      return { exists: true, payload, configPath: res.configPath || '' };
    } catch (err) {
      return { exists: true, corrupted: true, error: err, configPath: res.configPath || '' };
    }
  }

  async writeConfig(payload, { createDiskSnapshot = false, maxSnapshots = 10 } = {}) {
    const text = JSON.stringify(payload, null, 2);
    const res = await this._send('sync:native-write', {
      text,
      createSnapshot: Boolean(createDiskSnapshot),
      maxSnapshots
    });
    return { ok: true, configPath: res.configPath || '' };
  }

  async listDiskSnapshots() {
    try {
      const res = await this._send('sync:native-listSnapshots');
      return Array.isArray(res.snapshots) ? res.snapshots : [];
    } catch {
      return [];
    }
  }

  async readDiskSnapshot(filename) {
    const res = await this._send('sync:native-readSnapshot', { filename });
    return validateBackupPayload(res.text);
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
    if (!file) throw new Error(t('errBackupFileNotSelected'));
    const text = await file.text();
    return validateBackupPayload(text);
  }
}
