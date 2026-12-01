/**
 * SyncUI - 顶部同步状态按钮、快捷浮层、警示条、设置「数据与同步」页签及对比确认弹窗
 */
import EventBus from '../core/EventBus.js';
import { setIcon } from '../core/IconLibrary.js';
import { activateMenu, releaseMenu } from '../core/MenuInteraction.js';
import SyncManager from '../core/sync/SyncManager.js';

function formatTime(iso) {
  if (!iso) return '从未';
  try {
    const d = new Date(iso);
    return d.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return iso;
  }
}

const SNAPSHOT_REASON_LABELS = {
  'before-mode-switch': '切换模式前',
  'before-restore': '恢复快照前',
  'before-chrome-restore': '还原到 Chrome 前',
  'before-external-change': '外部变更前',
  'before-pull-chrome': '拉取 Chrome 前',
  'before-push-chrome': '推送 Chrome 前',
  'before-import': '导入备份前',
  'before-remote-pull': '拉取远程前',
  manual: '手动快照',
  init: '初始化'
};

export default class SyncUI {
  constructor() {
    this.trigger = document.getElementById('sync-trigger');
    this.triggerIcon = document.getElementById('sync-trigger-icon');
    this.statusDot = document.getElementById('sync-status-dot');
    this.popover = document.getElementById('sync-popover');
    this.alertBanner = document.getElementById('sync-alert-banner');
    this.dialog = document.getElementById('sync-dialog');
    this.popoverOpen = false;
    this.releasePopover = null;
    this.dialogReturnFocus = null;

    if (!this.trigger) return;
    this.bindTrigger();
    this.bindSettingsPane();
    this.bindDialog();
    EventBus.on('sync:statusChanged', (status) => this.render(status));
    this.render(SyncManager.getStatus());
  }

  bindTrigger() {
    this.trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setPopoverVisible(!this.popoverOpen);
    });
  }

  setPopoverVisible(visible) {
    if (!this.popover) return;
    this.popoverOpen = Boolean(visible);
    this.popover.hidden = !this.popoverOpen;
    this.popover.classList.toggle('hidden', !this.popoverOpen);
    this.trigger.setAttribute('aria-expanded', String(this.popoverOpen));
    if (this.popoverOpen) {
      EventBus.emit('sync:popoverOpen');
      this.renderPopover(SyncManager.getStatus());
      this.releasePopover = activateMenu(this.popover, () => this.setPopoverVisible(false));
    } else if (this.releasePopover) {
      const release = this.releasePopover;
      this.releasePopover = null;
      release();
    }
  }

  bindDialog() {
    if (!this.dialog) return;
    this.dialog.querySelector('.dialog-overlay')?.addEventListener('click', () => this.hideDialog());
    document.getElementById('sync-dialog-close')?.addEventListener('click', () => this.hideDialog());
  }

  showDialog({ title, bodyEl, actions = [] }) {
    if (!this.dialog) return;
    this.dialogReturnFocus = document.activeElement;
    EventBus.emit('sync:openDialog');
    document.getElementById('sync-dialog-title').textContent = title || '同步确认';
    const body = document.getElementById('sync-dialog-body');
    body.innerHTML = '';
    if (typeof bodyEl === 'string') body.textContent = bodyEl;
    else if (bodyEl) body.appendChild(bodyEl);

    const footer = document.getElementById('sync-dialog-footer');
    footer.innerHTML = '';
    for (const act of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = act.className || 'btn btn-secondary';
      btn.textContent = act.label;
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await act.onClick?.();
          if (act.closeAfter !== false) this.hideDialog();
        } finally {
          btn.disabled = false;
        }
      });
      footer.appendChild(btn);
    }

    this.dialog.classList.remove('hidden');
    this.dialog.querySelector('button')?.focus();
  }

  hideDialog() {
    if (!this.dialog || this.dialog.classList.contains('hidden')) return;
    this.dialog.classList.add('hidden');
    if (this.dialogReturnFocus?.isConnected) {
      this.dialogReturnFocus.focus();
    }
    this.dialogReturnFocus = null;
  }

  render(status) {
    this.renderTrigger(status);
    this.renderAlertBanner(status);
    this.renderSettingsPane(status);
    if (this.popoverOpen) this.renderPopover(status);
  }

  renderTrigger(status) {
    if (!this.triggerIcon || !this.statusDot) return;
    let iconName = 'cloud';
    if (status.chromeAlert) iconName = 'shield-alert';
    else if (!status.online) iconName = 'cloud-off';
    else if (status.mode === 'independent' && status.provider === 'none') iconName = 'hard-drive';
    setIcon(this.triggerIcon, iconName);

    this.statusDot.dataset.health = status.health || 'ok';
    const modeLabel = status.mode === 'independent' ? '独立模式' : '跟 Chrome 同步';
    this.trigger.title = `MarkPad ${modeLabel}`;
  }

  renderAlertBanner(status) {
    if (!this.alertBanner) return;
    const textEl = document.getElementById('sync-alert-text');
    const actionsEl = document.getElementById('sync-alert-actions');
    actionsEl.innerHTML = '';

    if (status.chromeAlert) {
      const diff = status.chromeAlert.diff;
      textEl.textContent = `检测到 Chrome 外部同步改动（新增 ${diff.added.length}、删除 ${diff.removed.length}、修改 ${diff.modified.length}），已保留本地基准快照。`;
      actionsEl.appendChild(this._makeBtn('一键还原本地', 'btn btn-primary btn-sm', () => SyncManager.resolveChromeOverwrite('restore-local')));
      actionsEl.appendChild(this._makeBtn('接受 Chrome', 'btn btn-secondary btn-sm', () => SyncManager.resolveChromeOverwrite('accept-chrome')));
      this.alertBanner.hidden = false;
      return;
    }

    if (status.remoteState === 'conflict') {
      textEl.textContent = '远程备份与本地均有新改动，请选择保留哪一方。';
      actionsEl.appendChild(this._makeBtn('拉取远端覆盖本地', 'btn btn-secondary btn-sm', () => SyncManager.pullRemoteNow()));
      actionsEl.appendChild(this._makeBtn('强制推送本地覆盖远端', 'btn btn-primary btn-sm', () => SyncManager.pushRemoteNow({ force: true })));
      this.alertBanner.hidden = false;
      return;
    }

    if (status.remoteState === 'update-available') {
      textEl.textContent = '检测到远程有更新的备份版本。';
      actionsEl.appendChild(this._makeBtn('拉取更新', 'btn btn-primary btn-sm', () => SyncManager.pullRemoteNow()));
      this.alertBanner.hidden = false;
      return;
    }

    if (status.localFolderState === 'needs-permission') {
      textEl.textContent = `本机备份文件夹「${status.localFolderName || '已绑定目录'}」需要重新授权写入权限。`;
      actionsEl.appendChild(this._makeBtn('重新授权', 'btn btn-primary btn-sm', () => SyncManager.reauthorizeLocalFolder()));
      this.alertBanner.hidden = false;
      return;
    }

    this.alertBanner.hidden = true;
  }

  renderPopover(status) {
    const title = document.getElementById('sync-popover-title');
    const badge = document.getElementById('sync-popover-badge');
    const body = document.getElementById('sync-popover-body');
    const actions = document.getElementById('sync-popover-actions');
    if (!title || !body || !actions) return;

    title.textContent = status.mode === 'independent' ? '独立书签模式' : '跟 Chrome 同步';
    const healthMap = { ok: '已保护', pending: '待同步', warning: '需注意', danger: '有告警', offline: '离线' };
    badge.textContent = healthMap[status.health] || '正常';
    badge.dataset.health = status.health;

    const lines = [
      `本机备份：${status.localFolderState === 'granted' ? `${status.localFolderName}（${formatTime(status.lastLocalBackupAt)}）` : status.localFolderState === 'needs-permission' ? '待重新授权' : '未绑定'}`,
      `远程同步：${status.provider === 'none' ? '未启用' : `${status.provider.toUpperCase()}（${formatTime(status.lastRemoteSyncAt)}）`}`
    ];
    if (status.remoteError) lines.push(`错误：${status.remoteError}`);
    body.innerHTML = lines.map(l => `<div class="sync-popover-line">${this._escape(l)}</div>`).join('');

    actions.innerHTML = '';
    if (status.provider !== 'none') {
      actions.appendChild(this._makeBtn('立即推送', 'btn btn-secondary btn-sm', () => SyncManager.pushRemoteNow()));
      actions.appendChild(this._makeBtn('检查远端', 'btn btn-secondary btn-sm', () => SyncManager.checkRemoteNow()));
    }
    actions.appendChild(this._makeBtn('打开数据与同步设置', 'btn btn-primary btn-sm', () => {
      this.setPopoverVisible(false);
      EventBus.emit('settings:open');
      document.getElementById('settings-tab-sync')?.click();
    }));
  }

  bindSettingsPane() {
    const modeGroup = document.getElementById('sync-mode-group');
    modeGroup?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-value]');
      if (!btn) return;
      const nextMode = btn.dataset.value;
      const res = await SyncManager.switchMode(nextMode);
      if (res?.needsDecision) {
        this.openModeSwitchDialog(res);
      }
    });

    document.getElementById('sync-pull-chrome')?.addEventListener('click', () => SyncManager.pullFromChromeToIndependent());
    document.getElementById('sync-push-chrome')?.addEventListener('click', () => SyncManager.pushIndependentToChrome());

    document.getElementById('sync-bind-folder')?.addEventListener('click', () => SyncManager.bindLocalFolder().catch(err => alert(err.message)));
    document.getElementById('sync-reauth-folder')?.addEventListener('click', () => SyncManager.reauthorizeLocalFolder());
    document.getElementById('sync-backup-folder-now')?.addEventListener('click', () => SyncManager.backupToLocalFolderNow({ createDiskSnapshot: true }));
    document.getElementById('sync-restore-folder')?.addEventListener('click', async () => {
      try {
        const payload = await SyncManager.localFolder.readLatestBackup();
        this.openRestoreSelectionDialog(payload, '从本机备份文件夹恢复');
      } catch (err) {
        alert(err.message);
      }
    });
    document.getElementById('sync-unbind-folder')?.addEventListener('click', () => SyncManager.unbindLocalFolder());

    document.getElementById('sync-export-json')?.addEventListener('click', () => SyncManager.exportManualBackup());
    const fileInput = document.getElementById('sync-import-file');
    document.getElementById('sync-import-json')?.addEventListener('click', () => fileInput?.click());
    fileInput?.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (!file) return;
      try {
        const payload = await SyncManager.importManualBackup(file);
        this.openRestoreSelectionDialog(payload, '导入备份文件');
      } catch (err) {
        alert(err.message);
      }
    });

    const providerSelect = document.getElementById('sync-remote-provider');
    providerSelect?.addEventListener('change', () => {
      this._toggleRemoteFields(providerSelect.value);
    });

    document.getElementById('sync-remote-save')?.addEventListener('click', async () => {
      const provider = providerSelect.value;
      const statusEl = document.getElementById('sync-remote-status');
      statusEl.textContent = '正在保存并测试连接…';
      try {
        await SyncManager.saveRemoteConfig({
          provider,
          webdavUrl: document.getElementById('sync-webdav-url')?.value.trim() || '',
          webdavUsername: document.getElementById('sync-webdav-user')?.value.trim() || '',
          gistId: document.getElementById('sync-gist-id')?.value.trim() || ''
        }, {
          password: document.getElementById('sync-webdav-pass')?.value || '',
          token: document.getElementById('sync-gist-token')?.value || ''
        });
        await SyncManager.testRemoteConnection();
        statusEl.textContent = '连接测试成功';
      } catch (err) {
        statusEl.textContent = `测试失败：${err.message}`;
      }
    });

    document.getElementById('sync-remote-push')?.addEventListener('click', () => SyncManager.pushRemoteNow().catch(err => alert(err.message)));
    document.getElementById('sync-remote-pull')?.addEventListener('click', () => SyncManager.pullRemoteNow().catch(err => alert(err.message)));
  }

  _toggleRemoteFields(provider) {
    const webdav = document.getElementById('sync-webdav-fields');
    const gist = document.getElementById('sync-gist-fields');
    const actions = document.getElementById('sync-remote-actions');
    if (webdav) webdav.hidden = provider !== 'webdav';
    if (gist) gist.hidden = provider !== 'gist';
    if (actions) actions.hidden = provider === 'none';
  }

  renderSettingsPane(status) {
    for (const mode of ['chrome', 'independent']) {
      const btn = document.getElementById(`sync-mode-${mode}`);
      if (btn) {
        const active = status.mode === mode;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
    }
    const manualChrome = document.getElementById('sync-chrome-manual-actions');
    if (manualChrome) manualChrome.hidden = status.mode !== 'independent';

    const folderStatus = document.getElementById('sync-local-folder-status');
    if (folderStatus) {
      folderStatus.textContent = status.localFolderState === 'granted'
        ? `已绑定：${status.localFolderName}（上次备份：${formatTime(status.lastLocalBackupAt)}）`
        : status.localFolderState === 'needs-permission'
          ? `已绑定「${status.localFolderName}」，等待重新授权`
          : '未绑定本机备份文件夹';
    }
    const toggle = (id, show) => { const el = document.getElementById(id); if (el) el.hidden = !show; };
    toggle('sync-reauth-folder', status.localFolderState === 'needs-permission');
    toggle('sync-backup-folder-now', status.localFolderState === 'granted');
    toggle('sync-restore-folder', status.localFolderState === 'granted');
    toggle('sync-unbind-folder', status.localFolderState !== 'unbound');

    const providerSelect = document.getElementById('sync-remote-provider');
    if (providerSelect && document.activeElement !== providerSelect) {
      providerSelect.value = status.provider || 'none';
      this._toggleRemoteFields(providerSelect.value);
    }
    const urlInput = document.getElementById('sync-webdav-url');
    if (urlInput && !urlInput.value && status.config.webdavUrl) urlInput.value = status.config.webdavUrl;
    const userInput = document.getElementById('sync-webdav-user');
    if (userInput && !userInput.value && status.config.webdavUsername) userInput.value = status.config.webdavUsername;
    const passInput = document.getElementById('sync-webdav-pass');
    if (passInput) passInput.placeholder = status.hasPassword ? '已保存（留空不修改）' : '输入密码';
    const tokenInput = document.getElementById('sync-gist-token');
    if (tokenInput) tokenInput.placeholder = status.hasToken ? '已保存（留空不修改）' : 'ghp_...';
    const gistIdInput = document.getElementById('sync-gist-id');
    if (gistIdInput && !gistIdInput.value && status.config.gistId) gistIdInput.value = status.config.gistId;

    this.renderSnapshotsList();
  }

  renderSnapshotsList() {
    const list = document.getElementById('sync-snapshots-list');
    if (!list) return;
    const snaps = SyncManager.getSnapshots();
    if (!snaps.length) {
      list.innerHTML = '<div class="sync-empty">暂无历史快照</div>';
      return;
    }
    list.innerHTML = '';
    for (const snap of snaps.slice(0, 8)) {
      const row = document.createElement('div');
      row.className = 'sync-snapshot-row';
      const label = document.createElement('span');
      const reasonText = SNAPSHOT_REASON_LABELS[snap.reason] || snap.reason;
      label.textContent = `${formatTime(snap.createdAt)} · ${reasonText}`;
      const btn = this._makeBtn('恢复', 'btn btn-secondary btn-sm', () => {
        this.openRestoreSelectionDialog(snap.payload, `恢复快照（${formatTime(snap.createdAt)}）`);
      });
      row.append(label, btn);
      list.appendChild(row);
    }
  }

  openModeSwitchDialog({ diff, nextMode }) {
    const wrap = document.createElement('div');
    wrap.innerHTML = `<p>独立书签库与 Chrome 书签栏存在 ${diff.totalChanges} 处差异，请选择切换方式：</p>`;
    const actions = nextMode === 'independent'
      ? [
          { label: '取消', className: 'btn btn-secondary' },
          { label: '保留独立库现状', className: 'btn btn-secondary', onClick: () => SyncManager.switchMode('independent', 'keep-independent') },
          { label: '从 Chrome 复制过来', className: 'btn btn-primary', onClick: () => SyncManager.switchMode('independent', 'use-chrome') }
        ]
      : [
          { label: '取消', className: 'btn btn-secondary' },
          { label: '使用 Chrome 书签', className: 'btn btn-secondary', onClick: () => SyncManager.switchMode('chrome', 'use-chrome') },
          { label: '用独立库覆盖 Chrome', className: 'btn btn-primary', onClick: () => SyncManager.switchMode('chrome', 'push-independent-to-chrome') }
        ];
    this.showDialog({ title: '切换书签模式', bodyEl: wrap, actions });
  }

  openRestoreSelectionDialog(payload, title) {
    const wrap = document.createElement('div');
    wrap.className = 'sync-restore-options';
    wrap.innerHTML = `
      <p>备份时间：${this._escape(formatTime(payload.exportedAt))}</p>
      <label class="sync-check"><input type="checkbox" id="restore-opt-bookmarks" checked /> 书签结构</label>
      <label class="sync-check"><input type="checkbox" id="restore-opt-prefs" checked /> 外观与操作偏好</label>
      <label class="sync-check"><input type="checkbox" id="restore-opt-icons" checked /> 自定义图标与网站图标缓存</label>
    `;
    this.showDialog({
      title,
      bodyEl: wrap,
      actions: [
        { label: '取消', className: 'btn btn-secondary' },
        {
          label: '确认恢复',
          className: 'btn btn-primary',
          onClick: () => SyncManager.restoreFromPayload(payload, {
            bookmarks: wrap.querySelector('#restore-opt-bookmarks').checked,
            preferences: wrap.querySelector('#restore-opt-prefs').checked,
            icons: wrap.querySelector('#restore-opt-icons').checked
          })
        }
      ]
    });
  }

  _makeBtn(label, className, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    return btn;
  }

  _escape(str) {
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
}
