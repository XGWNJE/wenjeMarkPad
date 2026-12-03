/**
 * SyncUI - 顶部同步状态按钮、快捷浮层、警示条、设置「数据与同步」页签及对比确认弹窗
 */
import EventBus from '../core/EventBus.js';
import { iconSvg, setIcon } from '../core/IconLibrary.js';
import { activateMenu } from '../core/MenuInteraction.js';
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
  'before-pull-chrome': '从 Chrome 复制前',
  'before-push-chrome': '覆盖到 Chrome 前',
  'before-import': '导入备份前',
  'before-remote-pull': '拉取云端前',
  manual: '手动存档',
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
    this.editingRemote = false;
    this.lastStatus = null;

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
      this._setFeedback(document.getElementById('sync-popover-feedback'), '');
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
        btn.setAttribute('aria-busy', 'true');
        try {
          await act.onClick?.();
          if (act.closeAfter !== false) this.hideDialog();
        } finally {
          btn.disabled = false;
          btn.removeAttribute('aria-busy');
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
    this.lastStatus = status;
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
    const modeLabel = status.mode === 'independent' ? '独立保存' : '跟 Chrome 同步';
    this.trigger.title = `数据与同步 · ${modeLabel}`;
  }

  renderAlertBanner(status) {
    if (!this.alertBanner) return;
    const textEl = document.getElementById('sync-alert-text');
    const actionsEl = document.getElementById('sync-alert-actions');
    actionsEl.innerHTML = '';

    const setBanner = (level, message, buttons) => {
      this.alertBanner.dataset.level = level;
      textEl.textContent = message;
      for (const btn of buttons) actionsEl.appendChild(btn);
      this.alertBanner.hidden = false;
    };

    if (status.chromeAlert) {
      const diff = status.chromeAlert.diff;
      setBanner(
        'danger',
        `检测到 Chrome 外部同步改动（新增 ${diff.added.length}、删除 ${diff.removed.length}、修改 ${diff.modified.length}），已保留本地基准快照。`,
        [
          this._makeActionBtn('一键还原本地', 'btn btn-primary btn-sm', null, () => SyncManager.resolveChromeOverwrite('restore-local')),
          this._makeActionBtn('接受 Chrome', 'btn btn-secondary btn-sm', null, () => SyncManager.resolveChromeOverwrite('accept-chrome'))
        ]
      );
      return;
    }

    if (status.remoteState === 'conflict') {
      setBanner(
        'danger',
        '云端备份与本地均有新改动，请选择保留哪一方。',
        [
          this._makeActionBtn('拉取云端覆盖本地', 'btn btn-secondary btn-sm', null, () => SyncManager.pullRemoteNow()),
          this._makeActionBtn('推送本地覆盖云端', 'btn btn-primary btn-sm', null, () => SyncManager.pushRemoteNow({ force: true }))
        ]
      );
      return;
    }

    if (status.remoteState === 'update-available') {
      setBanner(
        'warning',
        '检测到云端有更新的备份版本。',
        [
          this._makeActionBtn('拉取更新', 'btn btn-primary btn-sm', null, () => SyncManager.pullRemoteNow())
        ]
      );
      return;
    }

    if (status.localFolderSyncState === 'conflict') {
      setBanner(
        'danger',
        '本机备份文件夹与当前浏览器均有新改动，请选择保留哪一方。',
        [
          this._makeActionBtn('拉取文件夹覆盖本地', 'btn btn-secondary btn-sm', null, () => SyncManager.pullLocalFolderNow()),
          this._makeActionBtn('推送本地覆盖文件夹', 'btn btn-primary btn-sm', null, () => SyncManager.backupToLocalFolderNow({ createDiskSnapshot: true, force: true }))
        ]
      );
      return;
    }

    if (status.localFolderSyncState === 'update-available') {
      setBanner(
        'warning',
        '本机备份文件夹有来自其他浏览器的更新版本。',
        [
          this._makeActionBtn('拉取更新', 'btn btn-primary btn-sm', null, () => SyncManager.pullLocalFolderNow()),
          this._makeActionBtn('保留本地并覆盖文件夹', 'btn btn-secondary btn-sm', null, () => SyncManager.backupToLocalFolderNow({ createDiskSnapshot: true, force: true }))
        ]
      );
      return;
    }

    if (status.localFolderState === 'needs-permission') {
      setBanner(
        'warning',
        `本机备份文件夹「${status.localFolderName || '已绑定目录'}」需要重新授权写入权限。`,
        [
          this._makeActionBtn('重新授权', 'btn btn-primary btn-sm', null, () => SyncManager.reauthorizeLocalFolder())
        ]
      );
      return;
    }

    this.alertBanner.hidden = true;
    delete this.alertBanner.dataset.level;
  }

  renderPopover(status) {
    const title = document.getElementById('sync-popover-title');
    const badge = document.getElementById('sync-popover-badge');
    const body = document.getElementById('sync-popover-body');
    const alertBox = document.getElementById('sync-popover-alert');
    const feedback = document.getElementById('sync-popover-feedback');
    const actions = document.getElementById('sync-popover-actions');
    if (!title || !body || !actions) return;

    title.textContent = '数据与同步';
    const badgeMeta = this._getOverallBadge(status);
    badge.textContent = badgeMeta.label;
    badge.dataset.tone = badgeMeta.tone;

    const modeValue = status.mode === 'independent' ? '独立保存' : '跟 Chrome 同步';
    const remoteValue = this._formatRemoteShort(status);
    let localValue = '未开启';
    if (status.localFolderState === 'needs-permission') {
      localValue = '需重新授权';
    } else if (status.localFolderState === 'granted') {
      if (status.localFolderSyncState === 'conflict') localValue = `${status.localFolderName} · 有冲突`;
      else if (status.localFolderSyncState === 'update-available') localValue = `${status.localFolderName} · 有更新`;
      else if (status.localFolderSyncState === 'error') localValue = `${status.localFolderName} · 写入失败`;
      else localValue = `${status.localFolderName} · ${formatTime(status.lastLocalBackupAt)}`;
    }

    const rows = [
      { icon: 'bookmark', label: '书签保存', value: modeValue },
      { icon: status.online ? 'cloud' : 'cloud-off', label: '云端同步', value: remoteValue },
      { icon: status.localFolderState === 'unbound' ? 'hard-drive' : 'folder-open', label: '本机备份', value: localValue }
    ];
    body.innerHTML = rows.map(row => `
      <div class="sync-popover-row">
        <span class="sync-popover-row-label">${iconSvg(row.icon)}<span>${this._escape(row.label)}</span></span>
        <span class="sync-popover-row-value">${this._escape(row.value)}</span>
      </div>
    `).join('');

    if (alertBox) {
      const alertText = this._getPopoverAlertText(status);
      if (alertText) {
        alertBox.textContent = alertText;
        alertBox.dataset.tone = status.health === 'danger' ? 'danger' : 'warning';
        alertBox.hidden = false;
      } else {
        alertBox.textContent = '';
        alertBox.hidden = true;
      }
    }

    actions.innerHTML = '';
    if (status.provider !== 'none') {
      if (status.remoteState === 'update-available') {
        actions.appendChild(this._makeActionBtn('拉取更新', 'btn btn-secondary btn-sm', feedback, () => SyncManager.pullRemoteNow(), '已拉取云端更新'));
      } else {
        actions.appendChild(this._makeActionBtn('立即推送', 'btn btn-secondary btn-sm', feedback, () => SyncManager.pushRemoteNow(), '已推送到云端'));
      }
      actions.appendChild(this._makeActionBtn('检查更新', 'btn btn-secondary btn-sm', feedback, () => this._checkRemoteWithMessage(), null));
    }
    if (status.localFolderState === 'needs-permission') {
      actions.appendChild(this._makeActionBtn('重新授权', 'btn btn-secondary btn-sm', feedback, () => SyncManager.reauthorizeLocalFolder(), '已恢复备份权限'));
    } else if (status.localFolderState === 'granted' && status.localFolderSyncState === 'update-available') {
      actions.appendChild(this._makeActionBtn('拉取本机更新', 'btn btn-secondary btn-sm', feedback, () => SyncManager.pullLocalFolderNow(), '已从本机备份文件夹更新'));
    }

    const openSettingsBtn = this._makeBtn('数据与同步设置', 'btn btn-primary btn-sm sync-popover-settings-btn', () => {
      this.setPopoverVisible(false);
      EventBus.emit('settings:open');
      document.getElementById('settings-tab-sync')?.click();
    });
    actions.appendChild(openSettingsBtn);
  }

  bindSettingsPane() {
    const modeFeedback = document.getElementById('sync-mode-feedback');
    const localFeedback = document.getElementById('sync-local-feedback');
    const remoteFeedback = document.getElementById('sync-remote-status');

    const modeGroup = document.getElementById('sync-mode-group');
    modeGroup?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-value]');
      if (!btn) return;
      const nextMode = btn.dataset.value;
      this._setFeedback(modeFeedback, '');
      try {
        const res = await SyncManager.switchMode(nextMode);
        if (res?.needsDecision) {
          this.openModeSwitchDialog(res);
        } else if (res?.ok) {
          this._setFeedback(modeFeedback, nextMode === 'independent' ? '已切换到独立保存模式' : '已切换到跟 Chrome 同步', 'ok');
        }
      } catch (err) {
        this._setFeedback(modeFeedback, err?.message || '切换模式失败', 'error');
      }
    });

    document.getElementById('sync-pull-chrome')?.addEventListener('click', () => {
      this._confirmChromeSync('pull', modeFeedback);
    });
    document.getElementById('sync-push-chrome')?.addEventListener('click', () => {
      this._confirmChromeSync('push', modeFeedback);
    });

    const bindFolderBtn = document.getElementById('sync-bind-folder');
    bindFolderBtn?.addEventListener('click', () => {
      this._runAction(bindFolderBtn, localFeedback, '正在选择并检查文件夹…', async () => {
        const res = await SyncManager.bindLocalFolder();
        if (res?.hasExisting) {
          this.openBindExistingFolderDialog(res, localFeedback);
          return '检测到该文件夹已有备份，请选择处理方式';
        }
        if (res?.aligned) return '已绑定并与文件夹现有备份保持一致';
        return '已绑定并完成首次备份';
      });
    });
    const reauthBtn = document.getElementById('sync-reauth-folder');
    reauthBtn?.addEventListener('click', () => {
      this._runAction(reauthBtn, localFeedback, '正在请求授权…', async () => {
        const ok = await SyncManager.reauthorizeLocalFolder();
        if (!ok) throw new Error('未获得文件夹写入权限');
        if (this.lastStatus?.localFolderSyncState === 'update-available' || this.lastStatus?.localFolderSyncState === 'conflict') {
          return '已恢复权限，检测到文件夹有新改动，请在上方选择处理方式';
        }
        return '已重新授权并完成检查';
      });
    });
    const pullFolderBtn = document.getElementById('sync-pull-folder');
    pullFolderBtn?.addEventListener('click', () => {
      this._runAction(pullFolderBtn, localFeedback, '正在从文件夹拉取…', () => SyncManager.pullLocalFolderNow(), '已从本机备份文件夹更新');
    });
    const backupNowBtn = document.getElementById('sync-backup-folder-now');
    backupNowBtn?.addEventListener('click', () => {
      this._runAction(backupNowBtn, localFeedback, '正在备份…', async () => {
        const res = await SyncManager.backupToLocalFolderNow({ createDiskSnapshot: true });
        if (res?.conflict) return '本机备份文件夹已有其他浏览器的新改动，请先在上方选择处理方式';
        return '已备份到本机文件夹';
      });
    });
    const checkFolderBtn = document.getElementById('sync-check-folder');
    checkFolderBtn?.addEventListener('click', () => {
      this._runAction(checkFolderBtn, localFeedback, '正在检查文件夹…', async () => {
        const res = await SyncManager.checkLocalFolderNow();
        if (!res?.exists) return '文件夹内暂无备份，可点击「立即备份」';
        if (res.status === 'conflict') return '本机备份文件夹与本地均有改动，请在上方选择保留哪一方';
        if (res.status === 'update-available') return '发现来自其他浏览器的更新，可点击「拉取更新」';
        return '与本机备份文件夹一致';
      });
    });
    const restoreFolderBtn = document.getElementById('sync-restore-folder');
    restoreFolderBtn?.addEventListener('click', () => {
      this._runAction(restoreFolderBtn, localFeedback, '正在读取备份…', async () => {
        const payload = await SyncManager.localFolder.readLatestBackup();
        this.openRestoreSelectionDialog(payload, '从本机备份文件夹恢复');
      }, '');
    });
    document.getElementById('sync-unbind-folder')?.addEventListener('click', () => {
      this._confirmUnbindFolder(localFeedback);
    });

    const exportBtn = document.getElementById('sync-export-json');
    exportBtn?.addEventListener('click', () => {
      this._runAction(exportBtn, localFeedback, '正在导出…', () => SyncManager.exportManualBackup(), '已导出 JSON 备份文件');
    });
    const fileInput = document.getElementById('sync-import-file');
    document.getElementById('sync-import-json')?.addEventListener('click', () => fileInput?.click());
    fileInput?.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (!file) return;
      try {
        const payload = await SyncManager.importManualBackup(file);
        this._setFeedback(localFeedback, '');
        this.openRestoreSelectionDialog(payload, '导入备份文件');
      } catch (err) {
        this._setFeedback(localFeedback, err?.message || '读取备份文件失败', 'error');
      }
    });

    const providerSelect = document.getElementById('sync-remote-provider');
    providerSelect?.addEventListener('change', () => {
      this._setFeedback(remoteFeedback, '');
      this._syncRemoteFormControls(providerSelect.value, this.lastStatus);
    });

    document.getElementById('sync-remote-edit')?.addEventListener('click', () => {
      this.editingRemote = true;
      this._setFeedback(remoteFeedback, '');
      this.renderSettingsPane(this.lastStatus || SyncManager.getStatus());
    });

    document.getElementById('sync-remote-cancel-edit')?.addEventListener('click', () => {
      this.editingRemote = false;
      this._setFeedback(remoteFeedback, '');
      if (providerSelect && this.lastStatus) {
        providerSelect.value = this.lastStatus.provider || 'none';
      }
      this.renderSettingsPane(this.lastStatus || SyncManager.getStatus());
    });

    const disableBtn = document.getElementById('sync-remote-disable');
    disableBtn?.addEventListener('click', () => {
      this._runAction(disableBtn, remoteFeedback, '正在停用…', async () => {
        await SyncManager.saveRemoteConfig({ provider: 'none' });
        this.editingRemote = false;
      }, '已停用云端同步');
    });

    const saveBtn = document.getElementById('sync-remote-save');
    saveBtn?.addEventListener('click', () => {
      const provider = providerSelect?.value || 'none';
      if (provider === 'none') {
        this._runAction(saveBtn, remoteFeedback, '正在保存…', async () => {
          await SyncManager.saveRemoteConfig({ provider: 'none' });
          this.editingRemote = false;
        }, '已停用云端同步');
        return;
      }

      const passInput = document.getElementById('sync-webdav-pass');
      const tokenInput = document.getElementById('sync-gist-token');
      this._runAction(saveBtn, remoteFeedback, '正在保存并测试连接…', async () => {
        await SyncManager.saveRemoteConfig({
          provider,
          webdavUrl: document.getElementById('sync-webdav-url')?.value.trim() || '',
          webdavUsername: document.getElementById('sync-webdav-user')?.value.trim() || '',
          gistId: document.getElementById('sync-gist-id')?.value.trim() || ''
        }, {
          password: passInput?.value || '',
          token: tokenInput?.value || ''
        });
        await SyncManager.testRemoteConnection();
        if (passInput) passInput.value = '';
        if (tokenInput) tokenInput.value = '';
        this.editingRemote = false;
      }, '连接测试成功，已保存配置');
    });

    const pushBtn = document.getElementById('sync-remote-push');
    pushBtn?.addEventListener('click', () => {
      this._runAction(pushBtn, remoteFeedback, '正在推送到云端…', async () => {
        const res = await SyncManager.pushRemoteNow();
        if (res?.conflict) return '云端有新改动，请先处理冲突';
        if (res?.offline) throw new Error('当前处于离线状态');
        return '已推送到云端';
      });
    });

    const checkBtn = document.getElementById('sync-remote-check');
    checkBtn?.addEventListener('click', () => {
      this._runAction(checkBtn, remoteFeedback, '正在检查云端版本…', () => this._checkRemoteWithMessage());
    });

    const pullBtn = document.getElementById('sync-remote-pull');
    pullBtn?.addEventListener('click', () => {
      this._runAction(pullBtn, remoteFeedback, '正在从云端拉取…', () => SyncManager.pullRemoteNow(), '已从云端拉取并恢复');
    });

    const snapBtn = document.getElementById('sync-create-snapshot');
    snapBtn?.addEventListener('click', () => {
      this._runAction(snapBtn, null, null, () => SyncManager.saveInternalSnapshot(null, 'manual'));
    });
  }

  _syncRemoteFormControls(selectedProvider, status) {
    const webdav = document.getElementById('sync-webdav-fields');
    const gist = document.getElementById('sync-gist-fields');
    const actions = document.getElementById('sync-remote-form-actions');
    const saveBtn = document.getElementById('sync-remote-save');
    const disableBtn = document.getElementById('sync-remote-disable');
    const cancelBtn = document.getElementById('sync-remote-cancel-edit');

    const hasSavedProvider = Boolean(status && status.provider !== 'none');
    if (webdav) webdav.hidden = selectedProvider !== 'webdav';
    if (gist) gist.hidden = selectedProvider !== 'gist';
    if (saveBtn) saveBtn.hidden = selectedProvider === 'none';
    if (disableBtn) disableBtn.hidden = !hasSavedProvider;
    if (cancelBtn) cancelBtn.hidden = !hasSavedProvider;
    if (actions) actions.hidden = selectedProvider === 'none' && !hasSavedProvider;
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

    const modeBadge = document.getElementById('sync-mode-badge');
    if (modeBadge) {
      modeBadge.textContent = status.mode === 'independent' ? '独立保存' : '同步 Chrome';
      modeBadge.dataset.tone = status.chromeAlert ? 'danger' : 'neutral';
    }

    const modeHint = document.getElementById('sync-mode-hint');
    if (modeHint) {
      modeHint.textContent = status.mode === 'independent'
        ? '书签仅保存在 MarkPad 扩展内，不受 Chrome 账户同步覆盖影响。'
        : '直接使用 Chrome 书签栏，遇到外部同步批量改删时自动保护并提示还原。';
    }

    const manualChrome = document.getElementById('sync-chrome-manual-actions');
    if (manualChrome) manualChrome.hidden = status.mode !== 'independent';

    // 本机备份卡片
    const localBadge = document.getElementById('sync-local-badge');
    if (localBadge) {
      if (status.localFolderState === 'unbound') {
        localBadge.textContent = '未开启';
        localBadge.dataset.tone = 'neutral';
      } else if (status.localFolderState === 'needs-permission') {
        localBadge.textContent = '需重新授权';
        localBadge.dataset.tone = 'warning';
      } else if (status.localFolderSyncState === 'conflict') {
        localBadge.textContent = '有冲突';
        localBadge.dataset.tone = 'danger';
      } else if (status.localFolderSyncState === 'error') {
        localBadge.textContent = '写入失败';
        localBadge.dataset.tone = 'danger';
      } else if (status.localFolderSyncState === 'update-available') {
        localBadge.textContent = '有更新';
        localBadge.dataset.tone = 'warning';
      } else {
        localBadge.textContent = '自动备份';
        localBadge.dataset.tone = 'ok';
      }
    }

    const folderStatus = document.getElementById('sync-local-folder-status');
    if (folderStatus) {
      if (status.localFolderState === 'unbound') {
        folderStatus.textContent = '选择本机文件夹后，书签改动会自动保存副本，卸载扩展也不丢失。';
      } else if (status.localFolderState === 'needs-permission') {
        folderStatus.textContent = `已绑定「${status.localFolderName}」，需要重新授权写入权限才能继续自动备份。`;
      } else if (status.localFolderSyncState === 'conflict') {
        folderStatus.textContent = `已绑定「${status.localFolderName}」，检测到另一个浏览器也修改了备份，请选择保留哪一方。`;
      } else if (status.localFolderSyncState === 'update-available') {
        folderStatus.textContent = `已绑定「${status.localFolderName}」，检测到来自其他浏览器的更新版本。`;
      } else if (status.localFolderSyncState === 'error') {
        folderStatus.textContent = `已绑定「${status.localFolderName}」· ${status.localFolderError || '读写失败'}`;
      } else {
        folderStatus.textContent = `已绑定「${status.localFolderName}」· 上次备份：${formatTime(status.lastLocalBackupAt)}`;
      }
    }

    const bindFolderBtn = document.getElementById('sync-bind-folder');
    if (bindFolderBtn) {
      bindFolderBtn.textContent = status.localFolderState === 'granted' ? '更换文件夹' : '选择备份文件夹';
    }
    const showPullFolder = status.localFolderState === 'granted' && (
      status.localFolderSyncState === 'update-available' || status.localFolderSyncState === 'conflict'
    );
    const toggle = (id, show) => { const el = document.getElementById(id); if (el) el.hidden = !show; };
    toggle('sync-bind-folder', status.localFolderState !== 'needs-permission');
    toggle('sync-reauth-folder', status.localFolderState === 'needs-permission');
    toggle('sync-pull-folder', showPullFolder);
    toggle('sync-backup-folder-now', status.localFolderState === 'granted');
    toggle('sync-check-folder', status.localFolderState === 'granted');
    toggle('sync-restore-folder', status.localFolderState === 'granted');
    toggle('sync-unbind-folder', status.localFolderState !== 'unbound');

    // 云端同步卡片
    const remoteBadge = document.getElementById('sync-remote-badge');
    if (remoteBadge) {
      const remoteMeta = this._getRemoteBadge(status);
      remoteBadge.textContent = remoteMeta.label;
      remoteBadge.dataset.tone = remoteMeta.tone;
    }

    const isConfigured = status.provider !== 'none';
    if (!isConfigured) this.editingRemote = false;
    const showSummary = isConfigured && !this.editingRemote;

    const summaryEl = document.getElementById('sync-remote-summary');
    const formEl = document.getElementById('sync-remote-form');
    if (summaryEl) summaryEl.hidden = !showSummary;
    if (formEl) formEl.hidden = showSummary;

    const summaryText = document.getElementById('sync-remote-summary-text');
    if (summaryText && isConfigured) {
      summaryText.textContent = `${this._formatRemoteEndpoint(status)} · 上次同步：${formatTime(status.lastRemoteSyncAt)}`;
    }

    const pushBtn = document.getElementById('sync-remote-push');
    const pullBtn = document.getElementById('sync-remote-pull');
    if (pushBtn && pullBtn) {
      const preferPull = status.remoteState === 'update-available' || status.remoteState === 'conflict';
      pushBtn.classList.toggle('btn-primary', !preferPull);
      pushBtn.classList.toggle('btn-secondary', preferPull);
      pullBtn.classList.toggle('btn-primary', preferPull);
      pullBtn.classList.toggle('btn-secondary', !preferPull);
    }

    const providerSelect = document.getElementById('sync-remote-provider');
    if (providerSelect && document.activeElement !== providerSelect) {
      providerSelect.value = status.provider || 'none';
      this._syncRemoteFormControls(providerSelect.value, status);
    } else if (providerSelect) {
      this._syncRemoteFormControls(providerSelect.value, status);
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
    const countBadge = document.getElementById('sync-snapshots-count');
    const snaps = SyncManager.getSnapshots();
    if (countBadge) {
      countBadge.textContent = `${snaps.length} 份`;
    }
    if (!list) return;
    if (!snaps.length) {
      list.innerHTML = '<div class="sync-empty">暂无历史快照，切换模式或恢复前会自动存档。</div>';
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
    wrap.className = 'sync-dialog-copy';
    const summary = document.createElement('p');
    summary.textContent = `当前独立书签库与 Chrome 书签栏存在 ${diff.totalChanges} 处差异（新增 ${diff.added.length} · 删除 ${diff.removed.length} · 修改 ${diff.modified.length}）。`;
    const tip = document.createElement('p');
    tip.className = 'sync-dialog-note';
    tip.textContent = nextMode === 'independent'
      ? '切换前会自动保存一份历史快照，之后你可以随时改回。'
      : '切回跟 Chrome 同步前会自动保存一份历史快照。';
    wrap.append(summary, tip);

    const actions = nextMode === 'independent'
      ? [
          { label: '取消', className: 'btn btn-secondary' },
          { label: '保留上次独立库', className: 'btn btn-secondary', onClick: () => SyncManager.switchMode('independent', 'keep-independent') },
          { label: '从 Chrome 复制过来', className: 'btn btn-primary', onClick: () => SyncManager.switchMode('independent', 'use-chrome') }
        ]
      : [
          { label: '取消', className: 'btn btn-secondary' },
          { label: '直接使用 Chrome 书签', className: 'btn btn-secondary', onClick: () => SyncManager.switchMode('chrome', 'use-chrome') },
          { label: '用独立库覆盖 Chrome', className: 'btn btn-primary', onClick: () => SyncManager.switchMode('chrome', 'push-independent-to-chrome') }
        ];
    this.showDialog({ title: '切换书签保存方式', bodyEl: wrap, actions });
  }

  _confirmChromeSync(direction, feedbackEl) {
    const isPull = direction === 'pull';
    const wrap = document.createElement('div');
    wrap.className = 'sync-dialog-copy';
    const main = document.createElement('p');
    main.textContent = isPull
      ? '确定要用 Chrome 书签栏覆盖当前独立书签库吗？'
      : '确定要用当前独立书签库覆盖 Chrome 书签栏吗？';
    const note = document.createElement('p');
    note.className = 'sync-dialog-note';
    note.textContent = isPull
      ? '操作前会自动保存一份历史快照，方便随时恢复。'
      : '此操作会直接修改你的 Chrome 书签栏，请确认无误后再继续。';
    wrap.append(main, note);

    this.showDialog({
      title: isPull ? '从 Chrome 复制进来' : '覆盖到 Chrome 书签栏',
      bodyEl: wrap,
      actions: [
        { label: '取消', className: 'btn btn-secondary' },
        {
          label: isPull ? '确认复制覆盖' : '确认覆盖 Chrome',
          className: 'btn btn-primary',
          onClick: async () => {
            try {
              if (isPull) {
                await SyncManager.pullFromChromeToIndependent();
                this._setFeedback(feedbackEl, '已从 Chrome 复制到独立书签库', 'ok');
              } else {
                await SyncManager.pushIndependentToChrome();
                this._setFeedback(feedbackEl, '已同步覆盖到 Chrome 书签栏', 'ok');
              }
            } catch (err) {
              this._setFeedback(feedbackEl, err?.message || '同步失败', 'error');
            }
          }
        }
      ]
    });
  }

  openBindExistingFolderDialog({ name, existingPayload, diff }, feedbackEl) {
    const wrap = document.createElement('div');
    wrap.className = 'sync-dialog-copy';
    const main = document.createElement('p');
    main.textContent = `文件夹「${name}」中已有一份 MarkPad 备份（${formatTime(existingPayload?.exportedAt)}），与当前浏览器存在 ${diff?.totalChanges ?? 0} 处差异（新增 ${diff?.added?.length ?? 0} · 删除 ${diff?.removed?.length ?? 0} · 修改 ${diff?.modified?.length ?? 0}）。`;
    const note = document.createElement('p');
    note.className = 'sync-dialog-note';
    note.textContent = '如果这是另一个浏览器同步过来的文件夹，建议选择「使用文件夹中的备份」，以免覆盖已有数据。';
    wrap.append(main, note);

    this.showDialog({
      title: '检测到文件夹内已有备份',
      bodyEl: wrap,
      actions: [
        {
          label: '取消绑定',
          className: 'btn btn-secondary',
          onClick: async () => {
            await SyncManager.unbindLocalFolder();
            this._setFeedback(feedbackEl, '已取消绑定', 'info');
          }
        },
        {
          label: '用当前浏览器覆盖',
          className: 'btn btn-secondary',
          onClick: async () => {
            await SyncManager.backupToLocalFolderNow({ createDiskSnapshot: true, force: true });
            this._setFeedback(feedbackEl, '已用当前浏览器覆盖文件夹备份', 'ok');
          }
        },
        {
          label: '使用文件夹中的备份',
          className: 'btn btn-primary',
          onClick: async () => {
            await SyncManager.pullLocalFolderNow();
            this._setFeedback(feedbackEl, '已恢复文件夹中的备份并建立同步基线', 'ok');
          }
        }
      ]
    });
  }

  _confirmUnbindFolder(feedbackEl) {
    const wrap = document.createElement('div');
    wrap.className = 'sync-dialog-copy';
    const p = document.createElement('p');
    p.textContent = '解绑后将停止向该本机文件夹自动写入备份，文件夹内已保存的备份文件不会被删除。';
    wrap.appendChild(p);

    this.showDialog({
      title: '解绑本机备份文件夹',
      bodyEl: wrap,
      actions: [
        { label: '取消', className: 'btn btn-secondary' },
        {
          label: '确认解绑',
          className: 'btn btn-danger',
          onClick: async () => {
            await SyncManager.unbindLocalFolder();
            this._setFeedback(feedbackEl, '已解绑本机备份文件夹', 'info');
          }
        }
      ]
    });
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

  async _checkRemoteWithMessage() {
    const res = await SyncManager.checkRemoteNow();
    if (!res?.exists) return '云端暂无备份';
    if (this.lastStatus?.remoteState === 'conflict') return '云端与本地均有改动，请先处理冲突';
    if (this.lastStatus?.remoteState === 'update-available') return '发现云端有更新版本，可点击「拉取更新」';
    return '云端已是最新版本';
  }

  async _runAction(btn, feedbackEl, busyText, fn, successText = '') {
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    if (feedbackEl && busyText) {
      this._setFeedback(feedbackEl, busyText, 'info');
    }
    try {
      const result = await fn();
      const message = typeof result === 'string' && result ? result : successText;
      if (feedbackEl) {
        this._setFeedback(feedbackEl, message || '', message ? 'ok' : '');
      }
    } catch (err) {
      if (err?.name === 'AbortError') {
        if (feedbackEl && busyText) this._setFeedback(feedbackEl, '');
        return;
      }
      if (feedbackEl) {
        this._setFeedback(feedbackEl, err?.message || '操作失败', 'error');
      }
    } finally {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
    }
  }

  _setFeedback(el, message, tone = 'info') {
    if (!el) return;
    if (!message) {
      el.textContent = '';
      delete el.dataset.tone;
      return;
    }
    el.dataset.tone = tone;
    el.textContent = message;
  }

  _getOverallBadge(status) {
    if (status.chromeAlert) return { label: '外部变更待处理', tone: 'danger' };
    if (status.remoteState === 'conflict') return { label: '云端冲突', tone: 'danger' };
    if (status.localFolderSyncState === 'conflict') return { label: '本机备份冲突', tone: 'danger' };
    if (status.remoteState === 'error') return { label: '同步失败', tone: 'danger' };
    if (status.localFolderSyncState === 'error') return { label: '本机备份失败', tone: 'danger' };
    if (status.remoteState === 'update-available') return { label: '云端有更新', tone: 'warning' };
    if (status.localFolderSyncState === 'update-available') return { label: '本机备份有更新', tone: 'warning' };
    if (status.localFolderState === 'needs-permission') return { label: '备份需授权', tone: 'warning' };
    if (!status.online) return { label: '离线', tone: 'neutral' };
    if (status.health === 'pending') return { label: '待同步', tone: 'info' };
    if (status.hasBackupProtection === false) return { label: '仅本地', tone: 'neutral' };
    return { label: '正常', tone: 'ok' };
  }

  _getRemoteBadge(status) {
    if (status.provider === 'none') return { label: '未开启', tone: 'neutral' };
    if (!status.online) return { label: '离线', tone: 'neutral' };
    if (status.remoteState === 'syncing') return { label: '同步中', tone: 'info' };
    if (status.remoteState === 'conflict') return { label: '有冲突', tone: 'danger' };
    if (status.remoteState === 'error') return { label: '连接失败', tone: 'danger' };
    if (status.remoteState === 'update-available') return { label: '有更新', tone: 'warning' };
    if (status.localDirty) return { label: '待推送', tone: 'info' };
    return { label: '已连接', tone: 'ok' };
  }

  _getPopoverAlertText(status) {
    if (status.chromeAlert) return '检测到 Chrome 外部同步改动，请确认保留本地还是接受 Chrome。';
    if (status.remoteState === 'conflict') return '云端备份与本地均有新改动，请在上方警示条或设置中解决冲突。';
    if (status.localFolderSyncState === 'conflict') return '本机备份文件夹与当前浏览器均有新改动，请在上方警示条或设置中解决冲突。';
    if (status.remoteState === 'update-available') return '云端有更新的备份版本，可点击下方「拉取更新」。';
    if (status.localFolderSyncState === 'update-available') return '本机备份文件夹有来自其他浏览器的更新，可点击下方「拉取本机更新」。';
    if (status.localFolderState === 'needs-permission') return '本机备份文件夹需要重新授权写入权限。';
    if (status.localFolderError) return `本机备份错误：${status.localFolderError}`;
    if (status.remoteError) return `云端错误：${status.remoteError}`;
    return '';
  }

  _formatRemoteEndpoint(status) {
    if (status.provider === 'webdav') {
      try {
        return `WebDAV · ${new URL(status.config.webdavUrl).host}`;
      } catch {
        return 'WebDAV';
      }
    }
    if (status.provider === 'gist') {
      const id = status.config.gistId;
      return id ? `GitHub 私有 Gist · #${id.slice(0, 7)}` : 'GitHub 私有 Gist';
    }
    return '未开启';
  }

  _formatRemoteShort(status) {
    if (status.provider === 'none') return '未开启';
    const name = status.provider === 'webdav' ? 'WebDAV' : 'Gist';
    if (status.remoteState === 'syncing') return `${name} · 同步中`;
    if (status.remoteState === 'conflict') return `${name} · 有冲突`;
    if (status.remoteState === 'update-available') return `${name} · 有更新`;
    if (status.remoteState === 'error') return `${name} · 失败`;
    return `${name} · ${formatTime(status.lastRemoteSyncAt)}`;
  }

  _makeBtn(label, className, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    return btn;
  }

  _makeActionBtn(label, className, feedbackEl, fn, successText = '') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.textContent = label;
    btn.addEventListener('click', () => this._runAction(btn, feedbackEl, null, fn, successText));
    return btn;
  }

  _escape(str) {
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
}
