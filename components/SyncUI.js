/**
 * SyncUI - 顶部同步状态按钮、快捷浮层、警示条、设置「数据与同步」页签及对比确认弹窗
 */
import EventBus from '../core/EventBus.js';
import { iconSvg, setIcon } from '../core/IconLibrary.js';
import { activateMenu } from '../core/MenuInteraction.js';
import SyncManager from '../core/sync/SyncManager.js';
import { formatDateTime, t } from '../core/i18n.js';

function formatTime(iso) {
  if (!iso) return t('syncTimeNever');
  return formatDateTime(iso, { year: undefined, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) || iso;
}

const SNAPSHOT_REASON_KEYS = {
  'before-mode-switch': 'syncReasonBeforeModeSwitch',
  'before-restore': 'syncReasonBeforeRestore',
  'before-chrome-restore': 'syncReasonBeforeChromeRestore',
  'before-external-change': 'syncReasonBeforeExternalChange',
  'before-pull-chrome': 'syncReasonBeforePullChrome',
  'before-push-chrome': 'syncReasonBeforePushChrome',
  'before-import': 'syncReasonBeforeImport',
  'before-remote-pull': 'syncReasonBeforeRemotePull',
  manual: 'syncReasonManual',
  init: 'syncReasonInit'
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
    EventBus.on('i18n:changed', () => this.render(this.lastStatus || SyncManager.getStatus()));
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
    document.getElementById('sync-dialog-title').textContent = title || t('syncDialogTitle');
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
    const modeLabel = status.chromeBookmarksSupported === false
      ? t('syncModeIndependentNoChrome')
      : t(status.mode === 'independent' ? 'syncModeIndependent' : 'syncModeChrome');
    this.trigger.title = t('syncStatusTitle', { mode: modeLabel });
  }

  renderAlertBanner(status) {
    if (!this.alertBanner) return;
    const textEl = document.getElementById('sync-alert-text');
    const actionsEl = document.getElementById('sync-alert-actions');
    actionsEl.innerHTML = '';

    const setBanner = (level, message, buttons, detail = null) => {
      this.alertBanner.dataset.level = level;
      textEl.textContent = message;
      textEl.removeAttribute('title');
      if (detail?.summary) {
        const detailEl = document.createElement('span');
        detailEl.className = 'sync-alert-detail';
        detailEl.textContent = detail.summary;
        detailEl.title = detail.full || detail.summary;
        textEl.appendChild(detailEl);
        textEl.title = detail.full || detail.summary;
      }
      for (const btn of buttons) actionsEl.appendChild(btn);
      this.alertBanner.hidden = false;
    };

    if (status.chromeAlert) {
      const diff = status.chromeAlert.diff;
      setBanner(
        'danger',
        t('syncAlertChromeDiff', { added: diff.added.length, removed: diff.removed.length, modified: diff.modified.length }),
        [
          this._makeActionBtn(t('syncBtnRestoreLocal'), 'btn btn-primary btn-sm', null, () => SyncManager.resolveChromeOverwrite('restore-local')),
          this._makeActionBtn(t('syncBtnAcceptChrome'), 'btn btn-secondary btn-sm', null, () => SyncManager.resolveChromeOverwrite('accept-chrome'))
        ],
        this._formatChromeAlertDetail(diff)
      );
      return;
    }

    if (status.remoteState === 'conflict') {
      setBanner(
        'danger',
        t('syncAlertRemoteConflict'),
        [
          this._makeActionBtn(t('syncBtnPullOverwriteLocal'), 'btn btn-secondary btn-sm', null, () => SyncManager.pullRemoteNow()),
          this._makeActionBtn(t('syncBtnPushOverwriteRemote'), 'btn btn-primary btn-sm', null, () => SyncManager.pushRemoteNow({ force: true }))
        ]
      );
      return;
    }

    if (status.remoteState === 'update-available') {
      setBanner(
        'warning',
        t('syncAlertRemoteUpdate'),
        [
          this._makeActionBtn(t('syncBtnPullUpdate'), 'btn btn-primary btn-sm', null, () => SyncManager.pullRemoteNow())
        ]
      );
      return;
    }

    if (status.sharedConfigSyncState === 'conflict') {
      setBanner(
        'danger',
        t('syncAlertSharedConflict'),
        [
          this._makeActionBtn(t('syncBtnUseShared'), 'btn btn-secondary btn-sm', null, () => SyncManager.pullSharedConfigNow()),
          this._makeActionBtn(t('syncBtnOverwriteWithCurrent'), 'btn btn-primary btn-sm', null, () => SyncManager.syncToSharedConfigNow({ createDiskSnapshot: true, force: true }))
        ]
      );
      return;
    }

    if (status.sharedConfigSyncState === 'update-available') {
      setBanner(
        'warning',
        t('syncAlertSharedUpdate'),
        [
          this._makeActionBtn(t('syncBtnUseShared'), 'btn btn-primary btn-sm', null, () => SyncManager.pullSharedConfigNow()),
          this._makeActionBtn(t('syncBtnKeepAndOverwrite'), 'btn btn-secondary btn-sm', null, () => SyncManager.syncToSharedConfigNow({ createDiskSnapshot: true, force: true }))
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

    title.textContent = t('syncPopoverTitle');
    const badgeMeta = this._getOverallBadge(status);
    badge.textContent = badgeMeta.label;
    badge.dataset.tone = badgeMeta.tone;

    const modeValue = status.chromeBookmarksSupported === false
      ? t('syncModeIndependentNoChrome')
      : t(status.mode === 'independent' ? 'syncModeIndependent' : 'syncModeChrome');
    const remoteValue = this._formatRemoteShort(status);
    let localValue = t('syncLocalOnlyStorage');
    if (status.sharedConfigState === 'connected') {
      if (status.sharedConfigSyncState === 'conflict') localValue = t('syncSharedStatusConflictShort');
      else if (status.sharedConfigSyncState === 'update-available') localValue = t('syncSharedStatusUpdateShort');
      else if (status.sharedConfigSyncState === 'error') localValue = t('syncSharedStatusErrorShort');
      else localValue = t('syncSharedStatusWithTime', { time: formatTime(status.lastSharedConfigSyncAt) });
    }

    const rows = [
      { icon: 'bookmark', label: t('syncLabelBookmarkStorage'), value: modeValue },
      { icon: status.online ? 'cloud' : 'cloud-off', label: t('syncLabelRemoteSync'), value: remoteValue },
      { icon: status.sharedConfigState === 'connected' ? 'folder-open' : 'hard-drive', label: t('syncLabelSharedConfig'), value: localValue }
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
        actions.appendChild(this._makeActionBtn(t('syncBtnPullUpdate'), 'btn btn-secondary btn-sm', feedback, () => SyncManager.pullRemoteNow(), t('syncToastPulledRemote')));
      } else {
        actions.appendChild(this._makeActionBtn(t('syncBtnPushNow'), 'btn btn-secondary btn-sm', feedback, () => SyncManager.pushRemoteNow(), t('syncToastPushedRemote')));
      }
      actions.appendChild(this._makeActionBtn(t('syncBtnCheckUpdate'), 'btn btn-secondary btn-sm', feedback, () => this._checkRemoteWithMessage(), null));
    }
    if (status.sharedConfigState === 'connected' && status.sharedConfigSyncState === 'update-available') {
      actions.appendChild(this._makeActionBtn(t('syncBtnUseShared'), 'btn btn-secondary btn-sm', feedback, () => SyncManager.pullSharedConfigNow(), t('syncToastUsedShared')));
    }

    const openSettingsBtn = this._makeBtn(t('syncBtnOpenSettings'), 'btn btn-primary btn-sm sync-popover-settings-btn', () => {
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
          this._setFeedback(modeFeedback, t(nextMode === 'independent' ? 'syncModeSwitchedIndependent' : 'syncModeSwitchedChrome'), 'ok');
        }
      } catch (err) {
        this._setFeedback(modeFeedback, err?.message || t('syncModeSwitchFailed'), 'error');
      }
    });

    document.getElementById('sync-pull-chrome')?.addEventListener('click', () => {
      this._confirmChromeSync('pull', modeFeedback);
    });
    document.getElementById('sync-push-chrome')?.addEventListener('click', () => {
      this._confirmChromeSync('push', modeFeedback);
    });

    const pullSharedBtn = document.getElementById('sync-shared-pull');
    pullSharedBtn?.addEventListener('click', () => {
      this._runAction(pullSharedBtn, localFeedback, t('syncStatusUsingShared'), () => SyncManager.pullSharedConfigNow(), t('syncToastUsedShared'));
    });
    const pushSharedBtn = document.getElementById('sync-shared-push');
    pushSharedBtn?.addEventListener('click', () => {
      this._runAction(pushSharedBtn, localFeedback, t('syncStatusSyncingShared'), async () => {
        const res = await SyncManager.syncToSharedConfigNow({ createDiskSnapshot: true });
        if (res?.conflict) return t('syncStatusSharedConflict');
        return t('syncStatusSharedSynced');
      });
    });
    const checkSharedBtn = document.getElementById('sync-shared-check');
    checkSharedBtn?.addEventListener('click', () => {
      this._runAction(checkSharedBtn, localFeedback, t('syncStatusCheckingShared'), async () => {
        const res = await SyncManager.checkSharedConfigNow();
        if (!res?.exists) return t('syncStatusSharedNotFound');
        if (res.status === 'conflict') return t('syncAlertSharedConflict');
        if (res.status === 'update-available') return t('syncStatusSharedUpdateFound');
        return t('syncStatusSharedInSync');
      });
    });
    const restoreSharedBtn = document.getElementById('sync-shared-restore');
    restoreSharedBtn?.addEventListener('click', () => {
      this._runAction(restoreSharedBtn, localFeedback, t('syncStatusReadingShared'), async () => {
        const res = await SyncManager.sharedConfig.readConfig();
        if (!res.exists || res.corrupted || !res.payload) {
          throw new Error(res.error?.message || t('syncStatusInvalidSharedFile'));
        }
        this.openRestoreSelectionDialog(res.payload, t('syncRestoreFromSharedTitle'));
      }, '');
    });
    const retrySharedBtn = document.getElementById('sync-shared-retry');
    retrySharedBtn?.addEventListener('click', () => {
      this._runAction(retrySharedBtn, localFeedback, t('syncStatusDetectingBridge'), async () => {
        const res = await SyncManager.connectSharedConfig({ autoAdopt: true });
        if (!res?.available) {
          throw new Error(t('syncStatusBridgeNotFound'));
        }
        return t('syncStatusBridgeConnected');
      });
    });

    const exportBtn = document.getElementById('sync-export-json');
    exportBtn?.addEventListener('click', () => {
      this._runAction(exportBtn, localFeedback, t('syncStatusExporting'), () => SyncManager.exportManualBackup(), t('syncStatusExported'));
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
        this.openRestoreSelectionDialog(payload, t('syncImportBackupTitle'));
      } catch (err) {
        this._setFeedback(localFeedback, err?.message || t('syncErrorReadBackup'), 'error');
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
      this._runAction(disableBtn, remoteFeedback, t('syncStatusDisabling'), async () => {
        await SyncManager.saveRemoteConfig({ provider: 'none' });
        this.editingRemote = false;
      }, t('syncStatusDisabled'));
    });

    const saveBtn = document.getElementById('sync-remote-save');
    saveBtn?.addEventListener('click', () => {
      const provider = providerSelect?.value || 'none';
      if (provider === 'none') {
        this._runAction(saveBtn, remoteFeedback, t('syncStatusSaving'), async () => {
          await SyncManager.saveRemoteConfig({ provider: 'none' });
          this.editingRemote = false;
        }, t('syncStatusDisabled'));
        return;
      }

      const passInput = document.getElementById('sync-webdav-pass');
      const tokenInput = document.getElementById('sync-gist-token');
      this._runAction(saveBtn, remoteFeedback, t('syncStatusSavingTesting'), async () => {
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
      }, t('syncStatusTestPassed'));
    });

    const pushBtn = document.getElementById('sync-remote-push');
    pushBtn?.addEventListener('click', () => {
      this._runAction(pushBtn, remoteFeedback, t('syncStatusPushingRemote'), async () => {
        const res = await SyncManager.pushRemoteNow();
        if (res?.conflict) return t('syncStatusRemoteConflict');
        if (res?.offline) throw new Error(t('syncErrorOffline'));
        return t('syncToastPushedRemote');
      });
    });

    const checkBtn = document.getElementById('sync-remote-check');
    checkBtn?.addEventListener('click', () => {
      this._runAction(checkBtn, remoteFeedback, t('syncStatusCheckingRemote'), () => this._checkRemoteWithMessage());
    });

    const pullBtn = document.getElementById('sync-remote-pull');
    pullBtn?.addEventListener('click', () => {
      this._runAction(pullBtn, remoteFeedback, t('syncStatusPullingRemote'), () => SyncManager.pullRemoteNow(), t('syncStatusPulledRemote'));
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
    const chromeSupported = status.chromeBookmarksSupported !== false;
    const modeGroup = document.getElementById('sync-mode-group');
    if (modeGroup) modeGroup.hidden = !chromeSupported;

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
      if (!chromeSupported) {
        modeBadge.textContent = t('syncModeIndependentCardBadge');
        modeBadge.dataset.tone = 'neutral';
      } else {
        modeBadge.textContent = t(status.mode === 'independent' ? 'syncModeIndependent' : 'syncModeChromeShort');
        modeBadge.dataset.tone = status.chromeAlert ? 'danger' : 'neutral';
      }
    }

    const modeHint = document.getElementById('sync-mode-hint');
    if (modeHint) {
      if (!chromeSupported) {
        modeHint.textContent = t('syncModeHintUnsupported');
      } else {
        modeHint.textContent = t(status.mode === 'independent' ? 'syncModeHintIndependent' : 'syncModeHintChrome');
      }
    }

    const manualChrome = document.getElementById('sync-chrome-manual-actions');
    if (manualChrome) manualChrome.hidden = !chromeSupported || status.mode !== 'independent';

    // 本机统一配置卡片
    const connected = status.sharedConfigState === 'connected';
    const sharedBadge = document.getElementById('sync-shared-badge');
    if (sharedBadge) {
      if (!connected) {
        sharedBadge.textContent = t('syncSharedBadgeLocalOnly');
        sharedBadge.dataset.tone = 'neutral';
      } else if (status.sharedConfigSyncState === 'conflict') {
        sharedBadge.textContent = t('syncSharedBadgeConflict');
        sharedBadge.dataset.tone = 'danger';
      } else if (status.sharedConfigSyncState === 'error') {
        sharedBadge.textContent = t('syncSharedBadgeError');
        sharedBadge.dataset.tone = 'danger';
      } else if (status.sharedConfigSyncState === 'update-available') {
        sharedBadge.textContent = t('syncSharedBadgeUpdate');
        sharedBadge.dataset.tone = 'warning';
      } else {
        sharedBadge.textContent = t('syncSharedBadgeAuto');
        sharedBadge.dataset.tone = 'ok';
      }
    }

    const sharedStatusEl = document.getElementById('sync-shared-status');
    if (sharedStatusEl) {
      if (!connected) {
        sharedStatusEl.textContent = t('syncSharedStatusUnavailable');
      } else if (status.sharedConfigSyncState === 'conflict') {
        sharedStatusEl.textContent = t('syncSharedStatusConflictDetail');
      } else if (status.sharedConfigSyncState === 'update-available') {
        sharedStatusEl.textContent = t('syncSharedStatusUpdateDetail');
      } else if (status.sharedConfigSyncState === 'error') {
        sharedStatusEl.textContent = status.sharedConfigError || t('syncSharedStatusErrorFallback');
      } else {
        sharedStatusEl.textContent = t('syncSharedStatusConnectedTime', { time: formatTime(status.lastSharedConfigSyncAt) });
      }
    }

    const sharedPathEl = document.getElementById('sync-shared-path');
    if (sharedPathEl) {
      sharedPathEl.hidden = !connected || !status.sharedConfigPath;
      sharedPathEl.textContent = connected && status.sharedConfigPath ? status.sharedConfigPath : '';
    }

    const showPullShared = connected && (
      status.sharedConfigSyncState === 'update-available' || status.sharedConfigSyncState === 'conflict'
    );
    const toggle = (id, show) => { const el = document.getElementById(id); if (el) el.hidden = !show; };
    toggle('sync-shared-pull', showPullShared);
    toggle('sync-shared-push', connected);
    toggle('sync-shared-check', connected);
    toggle('sync-shared-restore', connected);
    toggle('sync-shared-retry', !connected);
    toggle('sync-bridge-guide', !connected);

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
      summaryText.textContent = t('syncRemoteSummaryTime', {
        endpoint: this._formatRemoteEndpoint(status),
        time: formatTime(status.lastRemoteSyncAt)
      });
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
    if (passInput) passInput.placeholder = status.hasPassword ? t('syncRemoteSavedPlaceholder') : t('syncRemoteWebdavPassPlaceholder');
    const tokenInput = document.getElementById('sync-gist-token');
    if (tokenInput) tokenInput.placeholder = status.hasToken ? t('syncRemoteSavedPlaceholder') : 'ghp_...';
    const gistIdInput = document.getElementById('sync-gist-id');
    const prefillGistId = status.config.gistId || status.mcpRemote?.gistId || '';
    if (gistIdInput && !gistIdInput.value && prefillGistId) gistIdInput.value = prefillGistId;

    const remoteStatusEl = document.getElementById('sync-remote-status');
    if (remoteStatusEl) {
      if (status.provider === 'none' && status.mcpRemote?.gistId) {
        if (!remoteStatusEl.textContent || remoteStatusEl.dataset.source === 'mcp') {
          remoteStatusEl.dataset.source = 'mcp';
          this._setFeedback(remoteStatusEl, t('syncRemoteMcpSummary', {
            id: status.mcpRemote.gistId.slice(0, 7),
            time: formatTime(status.mcpRemote.lastBackupAt)
          }), 'success');
        }
      } else if (remoteStatusEl.dataset.source === 'mcp') {
        delete remoteStatusEl.dataset.source;
        this._setFeedback(remoteStatusEl, '', 'neutral');
      }
    }

    this.renderSnapshotsList();
  }

  renderSnapshotsList() {
    const list = document.getElementById('sync-snapshots-list');
    const countBadge = document.getElementById('sync-snapshots-count');
    const snaps = SyncManager.getSnapshots();
    if (countBadge) {
      countBadge.textContent = t('syncSnapshotsCount', { count: snaps.length });
    }
    if (!list) return;
    if (!snaps.length) {
      list.innerHTML = `<div class="sync-empty">${this._escape(t('syncSnapshotsEmpty'))}</div>`;
      return;
    }
    list.innerHTML = '';
    for (const snap of snaps.slice(0, 8)) {
      const row = document.createElement('div');
      row.className = 'sync-snapshot-row';
      const label = document.createElement('span');
      const reasonKey = SNAPSHOT_REASON_KEYS[snap.reason];
      const reasonText = reasonKey ? t(reasonKey) : snap.reason;
      label.textContent = `${formatTime(snap.createdAt)} · ${reasonText}`;
      const btn = this._makeBtn(t('syncSnapshotsRestoreBtn'), 'btn btn-secondary btn-sm', () => {
        this.openRestoreSelectionDialog(snap.payload, t('syncSnapshotsRestoreTitle', { time: formatTime(snap.createdAt) }));
      });
      row.append(label, btn);
      list.appendChild(row);
    }
  }

  openModeSwitchDialog({ diff, nextMode }) {
    const wrap = document.createElement('div');
    wrap.className = 'sync-dialog-copy';
    const summary = document.createElement('p');
    summary.textContent = t('syncModeSwitchDiffSummary', {
      total: diff.totalChanges,
      added: diff.added.length,
      removed: diff.removed.length,
      modified: diff.modified.length
    });
    const tip = document.createElement('p');
    tip.className = 'sync-dialog-note';
    tip.textContent = t(nextMode === 'independent' ? 'syncModeSwitchHintToIndependent' : 'syncModeSwitchHintToChrome');
    wrap.append(summary, tip);

    const actions = nextMode === 'independent'
      ? [
          { label: t('cancel'), className: 'btn btn-secondary' },
          { label: t('syncModeSwitchKeepIndependent'), className: 'btn btn-secondary', onClick: () => SyncManager.switchMode('independent', 'keep-independent') },
          { label: t('syncModeSwitchUseChromeCopy'), className: 'btn btn-primary', onClick: () => SyncManager.switchMode('independent', 'use-chrome') }
        ]
      : [
          { label: t('cancel'), className: 'btn btn-secondary' },
          { label: t('syncModeSwitchUseChromeDirect'), className: 'btn btn-secondary', onClick: () => SyncManager.switchMode('chrome', 'use-chrome') },
          { label: t('syncModeSwitchPushToChrome'), className: 'btn btn-primary', onClick: () => SyncManager.switchMode('chrome', 'push-independent-to-chrome') }
        ];
    this.showDialog({ title: t('syncModeSwitchTitle'), bodyEl: wrap, actions });
  }

  _confirmChromeSync(direction, feedbackEl) {
    const isPull = direction === 'pull';
    const wrap = document.createElement('div');
    wrap.className = 'sync-dialog-copy';
    const main = document.createElement('p');
    main.textContent = t(isPull ? 'syncConfirmPullChrome' : 'syncConfirmPushChrome');
    const note = document.createElement('p');
    note.className = 'sync-dialog-note';
    note.textContent = t(isPull ? 'syncConfirmPullChromeHint' : 'syncConfirmPushChromeHint');
    wrap.append(main, note);

    this.showDialog({
      title: t(isPull ? 'syncConfirmPullChromeTitle' : 'syncConfirmPushChromeTitle'),
      bodyEl: wrap,
      actions: [
        { label: t('cancel'), className: 'btn btn-secondary' },
        {
          label: t(isPull ? 'syncConfirmPullChromeBtn' : 'syncConfirmPushChromeBtn'),
          className: 'btn btn-primary',
          onClick: async () => {
            try {
              if (isPull) {
                await SyncManager.pullFromChromeToIndependent();
                this._setFeedback(feedbackEl, t('syncDonePullChrome'), 'ok');
              } else {
                await SyncManager.pushIndependentToChrome();
                this._setFeedback(feedbackEl, t('syncDonePushChrome'), 'ok');
              }
            } catch (err) {
              this._setFeedback(feedbackEl, err?.message || t('syncErrorSyncFailed'), 'error');
            }
          }
        }
      ]
    });
  }

  openRestoreSelectionDialog(payload, title) {
    const wrap = document.createElement('div');
    wrap.className = 'sync-restore-options';
    wrap.innerHTML = `
      <p>${this._escape(t('syncRestoreTime', { time: formatTime(payload.exportedAt) }))}</p>
      <label class="sync-check"><input type="checkbox" id="restore-opt-bookmarks" checked /> ${this._escape(t('syncRestoreOptBookmarks'))}</label>
      <label class="sync-check"><input type="checkbox" id="restore-opt-prefs" checked /> ${this._escape(t('syncRestoreOptPrefs'))}</label>
      <label class="sync-check"><input type="checkbox" id="restore-opt-icons" checked /> ${this._escape(t('syncRestoreOptIcons'))}</label>
    `;
    this.showDialog({
      title,
      bodyEl: wrap,
      actions: [
        { label: t('cancel'), className: 'btn btn-secondary' },
        {
          label: t('syncRestoreConfirmBtn'),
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
    if (!res?.exists) return t('syncRemoteCheckNone');
    if (this.lastStatus?.remoteState === 'conflict') return t('syncRemoteCheckConflict');
    if (this.lastStatus?.remoteState === 'update-available') return t('syncRemoteCheckUpdate');
    return t('syncRemoteCheckLatest');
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
        this._setFeedback(feedbackEl, err?.message || t('syncErrorActionFailed'), 'error');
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
    if (status.chromeAlert) return { label: t('syncOverallChromeAlert'), tone: 'danger' };
    if (status.remoteState === 'conflict') return { label: t('syncOverallRemoteConflict'), tone: 'danger' };
    if (status.sharedConfigSyncState === 'conflict') return { label: t('syncOverallSharedConflict'), tone: 'danger' };
    if (status.remoteState === 'error') return { label: t('syncErrorSyncFailed'), tone: 'danger' };
    if (status.sharedConfigSyncState === 'error') return { label: t('syncOverallSharedError'), tone: 'danger' };
    if (status.remoteState === 'update-available') return { label: t('syncOverallRemoteUpdate'), tone: 'warning' };
    if (status.sharedConfigSyncState === 'update-available') return { label: t('syncOverallSharedUpdate'), tone: 'warning' };
    if (!status.online) return { label: t('syncOverallOffline'), tone: 'neutral' };
    if (status.health === 'pending') return { label: t('syncOverallPending'), tone: 'info' };
    if (status.hasBackupProtection === false) return { label: t('syncSharedBadgeLocalOnly'), tone: 'neutral' };
    return { label: t('syncOverallOk'), tone: 'ok' };
  }

  _getRemoteBadge(status) {
    if (status.provider === 'none') {
      if (status.mcpRemote?.gistId) return { label: t('syncRemoteBadgeMcp'), tone: 'ok' };
      return { label: t('syncBadgeOff'), tone: 'neutral' };
    }
    if (!status.online) return { label: t('syncOverallOffline'), tone: 'neutral' };
    if (status.remoteState === 'syncing') return { label: t('syncBadgeSyncing'), tone: 'info' };
    if (status.remoteState === 'conflict') return { label: t('syncSharedBadgeConflict'), tone: 'danger' };
    if (status.remoteState === 'error') return { label: t('syncBadgeConnError'), tone: 'danger' };
    if (status.remoteState === 'update-available') return { label: t('syncSharedBadgeUpdate'), tone: 'warning' };
    if (status.localDirty) return { label: t('syncBadgePendingPush'), tone: 'info' };
    return { label: t('syncBadgeConnected'), tone: 'ok' };
  }

  _getPopoverAlertText(status) {
    if (status.chromeAlert) return t('syncPopoverChromeAlert');
    if (status.remoteState === 'conflict') return t('syncPopoverRemoteConflict');
    if (status.sharedConfigSyncState === 'conflict') return t('syncPopoverSharedConflict');
    if (status.remoteState === 'update-available') return t('syncPopoverRemoteUpdate');
    if (status.sharedConfigSyncState === 'update-available') return t('syncPopoverSharedUpdate');
    if (status.sharedConfigError) return t('syncPopoverSharedError', { error: status.sharedConfigError });
    if (status.remoteError) return t('syncPopoverRemoteError', { error: status.remoteError });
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
      return id ? t('syncGistWithId', { id: id.slice(0, 7) }) : t('syncRemoteProviderGist');
    }
    return t('syncBadgeOff');
  }

  _formatRemoteShort(status) {
    if (status.provider === 'none') {
      if (status.mcpRemote?.gistId) {
        return t('syncRemoteShortMcp', { time: formatTime(status.mcpRemote.lastBackupAt) });
      }
      return t('syncBadgeOff');
    }
    const name = status.provider === 'webdav' ? 'WebDAV' : 'Gist';
    if (status.remoteState === 'syncing') return t('syncRemoteShortWithState', { name, state: t('syncBadgeSyncing') });
    if (status.remoteState === 'conflict') return t('syncRemoteShortWithState', { name, state: t('syncSharedBadgeConflict') });
    if (status.remoteState === 'update-available') return t('syncRemoteShortWithState', { name, state: t('syncSharedBadgeUpdate') });
    if (status.remoteState === 'error') return t('syncRemoteShortWithState', { name, state: t('syncRemoteStateFailed') });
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

  _formatChromeAlertDetail(diff) {
    if (!diff || typeof diff !== 'object') return null;
    const parts = [];
    const labelOf = (item) => String(item?.title || item?.url || '未命名').trim() || '未命名';
    for (const item of diff.added || []) parts.push(`+ ${labelOf(item)}`);
    for (const item of diff.removed || []) parts.push(`- ${labelOf(item)}`);
    for (const item of diff.modified || []) {
      const oldName = String(item?.oldTitle || '').trim();
      const newName = labelOf(item);
      parts.push(oldName && oldName !== newName ? `~ ${oldName} → ${newName}` : `~ ${newName}`);
    }
    for (const item of diff.moved || []) parts.push(`↔ ${labelOf(item)}`);
    if (!parts.length) return null;
    const full = parts.join('、');
    const preview = parts.slice(0, 3).join('、');
    const summary = parts.length > 3 ? `${preview} +${parts.length - 3}` : preview;
    return { summary, full };
  }

  _escape(str) {
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
}
