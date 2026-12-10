import EventBus from '../core/EventBus.js';
import BookmarkStore from '../core/BookmarkStore.js';
import { iconSvg } from '../core/IconLibrary.js';
import { getLibraryIconCandidates, getLibraryIconById, searchLibraryIcons } from '../core/icons/IconLibraryProvider.js';
import { buildIconPrompt } from '../core/icons/IconPrompt.js';
import { createCustomIconRecord, isValidHexColor, normalizeIconScale, readIconUpload } from '../core/icons/IconUploadProcessor.js';
import { analyzeIconBackground } from '../core/icons/IconBackgroundAnalyzer.js';
import { backgroundCssValue, cloneIconBackground, getIconScale } from '../core/icons/IconBackground.js';
import { resolveBookmarkIcon } from '../core/icons/IconResolver.js';
import { isSvgRaw } from '../core/icons/IconSanitizer.js';
import { applyTranslations, t } from '../core/i18n.js';

const SOURCE_TABS = ['builtin', 'site', 'upload'];

class IconStudio {
  constructor() {
    this.dialog = null;
    this.bookmark = null;
    this.activeTab = 'builtin';
    this.selectedIcon = null;
    this.upload = null;
    this.siteIcon = null;
    this.returnFocus = null;
    this.sessionId = 0;
    this.uploadRequest = 0;
    this.backgroundRequest = 0;
    this.siteRefreshRequest = 0;
    this.uploadBusy = false;
    this.backgroundBusy = false;
    this.siteRefreshBusy = false;
    this.browseAll = false;
    this.background = { mode: 'raw' };
    this.iconScale = 1;
    this.customColor = '#ffffff';
    this.customEditing = false;
    this.init();
  }

  init() {
    this.createDialog();
    EventBus.on('iconStudio:open', ({ bookmark, returnFocus, initialTab }) => this.show(bookmark, returnFocus, { initialTab }));
    EventBus.on('iconStudio:openSiteBackground', ({ bookmark, returnFocus }) => this.showSiteBackground(bookmark, returnFocus));
    EventBus.on('i18n:changed', () => {
      applyTranslations(this.dialog);
      if (this.bookmark) this.updateAll();
    });
  }

  createDialog() {
    this.dialog = document.createElement('div');
    this.dialog.id = 'icon-studio';
    this.dialog.className = 'dialog icon-studio hidden';
    this.dialog.setAttribute('role', 'dialog');
    this.dialog.setAttribute('aria-modal', 'true');
    this.dialog.setAttribute('aria-labelledby', 'icon-studio-title');
    this.dialog.innerHTML = `
      <div class="dialog-overlay"></div>
      <div class="dialog-content icon-studio-content">
        <div class="dialog-header">
          <div>
            <h3 id="icon-studio-title" data-i18n="iconStudioTitle">${t('iconStudioTitle')}</h3>
            <div class="icon-studio-subtitle"></div>
          </div>
          <button class="dialog-close" type="button" data-action="close" aria-label="${t('close')}" data-i18n-aria-label="close">${iconSvg('x')}</button>
        </div>
        <div class="icon-studio-body">
          <section class="icon-studio-preview hidden">
            <div class="icon-studio-preview-card bookmark-card">
              <div class="card-surface"><div class="card-icon-wrapper"><div class="card-icon"></div></div></div>
              <div class="card-info"><div class="card-title"></div><div class="card-meta"></div></div>
            </div>
            <div class="icon-studio-preview-source"></div>
            <button type="button" class="text-button icon-restore-default hidden" data-action="restore-default" data-i18n="iconStudioRestoreDefault">${t('iconStudioRestoreDefault')}</button>
          </section>
          <div class="icon-studio-editor">
            <div class="icon-studio-tabs" role="tablist" aria-label="${t('iconStudioSourceLabel')}" data-i18n-aria-label="iconStudioSourceLabel">
              <button type="button" class="icon-studio-tab" role="tab" data-source-tab="builtin" aria-selected="true" data-i18n="iconStudioTabBuiltin">${t('iconStudioTabBuiltin')}</button>
              <button type="button" class="icon-studio-tab" role="tab" data-source-tab="site" aria-selected="false" data-i18n="iconStudioTabSite">${t('iconStudioTabSite')}</button>
              <button type="button" class="icon-studio-tab" role="tab" data-source-tab="upload" aria-selected="false" data-i18n="iconStudioTabUpload">${t('iconStudioTabUpload')}</button>
            </div>

            <section class="icon-studio-section icon-library-section" data-tab-panel="builtin" role="tabpanel">
              <div class="icon-studio-search-row">
                <input id="icon-library-search" type="search" placeholder="${t('iconStudioSearchPlaceholder')}" aria-label="${t('iconStudioSearchPlaceholder')}" data-i18n-placeholder="iconStudioSearchPlaceholder" data-i18n-aria-label="iconStudioSearchPlaceholder" autocomplete="off">
                <button type="button" class="text-button" data-action="browse-icons" data-i18n="iconStudioBrowseAll">${t('iconStudioBrowseAll')}</button>
              </div>
              <div class="icon-studio-local-context" role="status" aria-live="polite"></div>
              <div class="icon-studio-results"></div>
            </section>

            <section class="icon-studio-section icon-site-section hidden" data-tab-panel="site" role="tabpanel">
              <div class="icon-site-card">
                <div class="icon-site-meta">
                  <div class="icon-site-domain"></div>
                  <div class="icon-site-state"></div>
                </div>
                <button type="button" class="btn btn-secondary btn-sm" data-action="refresh-site-icon" data-i18n="iconStudioRefreshSite">${t('iconStudioRefreshSite')}</button>
              </div>
            </section>

            <section class="icon-studio-section icon-upload-section hidden" data-tab-panel="upload" role="tabpanel">
              <input id="icon-upload-input" class="icon-upload-input hidden" type="file" accept="image/svg+xml,image/png,image/jpeg,image/webp,image/gif">
              <button type="button" class="icon-upload-dropzone" data-action="upload">
                <span class="icon-upload-dropzone-icon">${iconSvg('arrow-up-from-line')}</span>
                <span class="icon-upload-dropzone-title" data-i18n="iconStudioUploadTitle">${t('iconStudioUploadTitle')}</span>
                <span class="icon-upload-dropzone-hint" data-i18n="iconStudioUploadHint">${t('iconStudioUploadHint')}</span>
              </button>
              <details class="icon-prompt-details">
                <summary data-i18n="iconStudioPromptSummary">${t('iconStudioPromptSummary')}</summary>
                <div class="icon-prompt-section">
                  <textarea class="icon-prompt-text" readonly rows="6" aria-label="${t('iconStudioPromptLabel')}" data-i18n-aria-label="iconStudioPromptLabel"></textarea>
                  <button type="button" class="btn btn-secondary btn-sm" data-action="copy-prompt" data-i18n="iconStudioCopyPrompt">${t('iconStudioCopyPrompt')}</button>
                </div>
              </details>
            </section>

            <section class="icon-background-composer">
              <div class="icon-studio-label" data-i18n="iconStudioBackground">${t('iconStudioBackground')}</div>
              <div class="icon-background-modes" role="group" aria-label="${t('iconStudioBgModesLabel')}" data-i18n-aria-label="iconStudioBgModesLabel">
                <button type="button" class="btn btn-secondary" data-background-mode="raw" data-i18n="iconStudioBgRaw">${t('iconStudioBgRaw')}</button>
                <button type="button" class="btn btn-secondary" data-background-mode="auto" data-i18n="iconStudioBgAuto">${t('iconStudioBgAuto')}</button>
                <button type="button" class="btn btn-secondary" data-background-mode="black" data-i18n="iconStudioBgBlack">${t('iconStudioBgBlack')}</button>
                <button type="button" class="btn btn-secondary" data-background-mode="white" data-i18n="iconStudioBgWhite">${t('iconStudioBgWhite')}</button>
                <button type="button" class="btn btn-secondary" data-background-mode="custom" data-i18n="iconStudioBgCustom">${t('iconStudioBgCustom')}</button>
              </div>
              <div class="icon-custom-color hidden">
                <div class="icon-color-inputs">
                  <input class="icon-color-native" type="color" value="#ffffff" aria-label="${t('iconStudioBgColorLabel')}" data-i18n-aria-label="iconStudioBgColorLabel">
                  <input class="icon-color-hex" type="text" value="#ffffff" maxlength="7" spellcheck="false" aria-label="${t('iconStudioBgHexLabel')}" data-i18n-aria-label="iconStudioBgHexLabel">
                  <button type="button" class="btn btn-secondary icon-eyedropper" data-i18n="iconStudioEyedropper">${t('iconStudioEyedropper')}</button>
                </div>
              </div>
            </section>

            <label class="icon-scale-control">
              <span>
                <span data-i18n="iconStudioScale">${t('iconStudioScale')}</span> <strong class="icon-scale-value">100%</strong>
                <button type="button" class="text-button icon-scale-reset" data-action="reset-scale" data-i18n="iconStudioResetScale">${t('iconStudioResetScale')}</button>
              </span>
              <input class="icon-scale-input" type="range" min="40" max="400" step="5" value="100">
            </label>
          </div>
        </div>
        <div class="dialog-footer icon-studio-footer">
          <div class="dialog-status icon-studio-status" role="status" aria-live="polite"></div>
          <div class="dialog-actions">
            <button type="button" class="btn btn-secondary" data-action="close" data-i18n="cancel">${t('cancel')}</button>
            <button type="button" class="btn btn-primary" data-action="apply" disabled data-i18n="iconStudioApply">${t('iconStudioApply')}</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(this.dialog);
    this.bindDialogEvents();
  }

  bindDialogEvents() {
    this.dialog.querySelector('.dialog-overlay').addEventListener('click', () => this.hide());
    this.dialog.querySelectorAll('[data-action="close"]').forEach(button => button.addEventListener('click', () => this.hide()));
    this.dialog.querySelector('[data-action="apply"]').addEventListener('click', () => this.applySelectedIcon());
    this.dialog.querySelector('[data-action="restore-default"]').addEventListener('click', () => this.restoreDefaultIcon());
    this.dialog.querySelector('[data-action="refresh-site-icon"]').addEventListener('click', () => this.refreshSiteIcon());
    this.dialog.querySelector('#icon-upload-input').addEventListener('change', event => this.handleUpload(event));
    this.dialog.querySelector('#icon-library-search').addEventListener('input', () => this.renderLibraryCandidates());
    this.dialog.querySelector('[data-action="browse-icons"]').addEventListener('click', () => {
      this.browseAll = true;
      this.dialog.querySelector('#icon-library-search').value = '';
      this.renderLibraryCandidates();
    });
    this.dialog.querySelector('[data-action="copy-prompt"]').addEventListener('click', () => this.copyPrompt());
    this.dialog.querySelectorAll('[data-source-tab]').forEach(tab => {
      tab.addEventListener('click', () => this.setActiveTab(tab.dataset.sourceTab));
    });
    this.dialog.querySelectorAll('[data-background-mode]').forEach(button => {
      button.addEventListener('click', () => this.setBackgroundMode(button.dataset.backgroundMode));
    });
    const scaleInput = this.dialog.querySelector('.icon-scale-input');
    scaleInput.addEventListener('input', event => this.setIconScale(Number(event.target.value) / 100));
    scaleInput.addEventListener('dblclick', () => this.setIconScale(1));
    this.dialog.querySelector('[data-action="reset-scale"]').addEventListener('click', () => this.setIconScale(1));

    this.dialog.querySelector('.icon-color-hex').addEventListener('input', event => {
      event.target.removeAttribute('aria-invalid');
      if (isValidHexColor(event.target.value)) this.setCustomColor(event.target.value);
    });
    this.dialog.querySelector('.icon-color-hex').addEventListener('change', event => {
      if (!isValidHexColor(event.target.value)) {
        event.target.setAttribute('aria-invalid', 'true');
        this.setStatus(t('iconStudioInvalidHex'), true);
      }
    });
    this.dialog.querySelector('.icon-color-native').addEventListener('input', event => this.setCustomColor(event.target.value));
    this.dialog.querySelector('.icon-eyedropper').addEventListener('click', () => this.pickScreenColor());

    const dropzone = this.dialog.querySelector('.icon-upload-dropzone');
    dropzone.addEventListener('click', () => this.dialog.querySelector('#icon-upload-input').click());
    dropzone.addEventListener('dragover', (event) => {
      event.preventDefault();
      dropzone.classList.add('dragover');
    });
    dropzone.addEventListener('dragleave', () => {
      dropzone.classList.remove('dragover');
    });
    dropzone.addEventListener('drop', (event) => {
      event.preventDefault();
      dropzone.classList.remove('dragover');
      const file = event.dataTransfer?.files?.[0];
      if (file) void this.handleUploadFile(file);
    });

    document.addEventListener('paste', (event) => {
      if (this.dialog.classList.contains('hidden')) return;
      const target = event.target;
      if (target && (['INPUT', 'TEXTAREA'].includes(target.tagName) || target.isContentEditable)) return;
      const items = [...(event.clipboardData?.items || [])];
      const imageItem = items.find(item => item.type?.startsWith('image/'));
      const file = imageItem?.getAsFile?.();
      if (file) {
        event.preventDefault();
        void this.handleUploadFile(file);
      }
    });
  }

  show(bookmark, returnFocus, options = {}) {
    this.beginSession(returnFocus);
    this.bookmark = bookmark;
    this.selectedIcon = null;
    this.upload = null;
    this.siteIcon = bookmark?.url ? BookmarkStore.getSiteIcon?.(bookmark.url) || null : null;
    this.browseAll = false;
    this.resetIconPresentation();

    const existing = BookmarkStore.getCustomIcon(bookmark.id);
    let detectedTab = 'builtin';

    if (existing?.kind === 'site') {
      const siteBg = BookmarkStore.getSiteIconBackground?.(bookmark.id);
      this.applyBackgroundState(siteBg, getIconScale(siteBg));
      detectedTab = 'site';
    } else if (existing?.kind === 'builtin') {
      this.selectedIcon = getLibraryIconById(existing.iconId);
      this.applyBackgroundState(existing.background, existing.scale);
      detectedTab = 'builtin';
    } else if (existing) {
      const record = typeof existing === 'string'
        ? { kind: isSvgRaw(existing) ? 'svg' : 'image', data: existing, background: { mode: 'raw' } }
        : existing;
      this.upload = { kind: record.kind || (isSvgRaw(record.data) ? 'svg' : 'image'), data: record.data };
      this.applyBackgroundState(record.background, record.scale);
      detectedTab = 'upload';
    } else {
      const current = resolveBookmarkIcon(bookmark, { storage: BookmarkStore });
      if (current?.iconId) {
        this.selectedIcon = getLibraryIconById(current.iconId);
        detectedTab = 'builtin';
      } else if (this.siteIcon) {
        const siteBg = BookmarkStore.getSiteIconBackground?.(bookmark.id);
        this.applyBackgroundState(siteBg, getIconScale(siteBg));
        detectedTab = 'site';
      }
    }

    if (options.initialTab && SOURCE_TABS.includes(options.initialTab)) {
      if (options.initialTab === 'site' && this.bookmark?.url) {
        const siteBg = BookmarkStore.getSiteIconBackground?.(bookmark.id);
        this.applyBackgroundState(siteBg, getIconScale(siteBg));
      }
      this.activeTab = options.initialTab;
    } else {
      this.activeTab = detectedTab;
    }

    if (this.activeTab === 'site' && !this.bookmark?.url) {
      this.activeTab = 'builtin';
    }

    this.dialog.querySelector('#icon-upload-input').value = '';
    this.dialog.querySelector('.icon-studio-subtitle').textContent = bookmark.title || t('unnamedBookmark');
    this.dialog.querySelector('.dialog-header h3').textContent = t('iconStudioTitle');
    this.dialog.querySelector('#icon-library-search').value = '';
    const promptDetails = this.dialog.querySelector('.icon-prompt-details');
    if (promptDetails) promptDetails.open = false;

    this.updatePrompt();
    this.setStatus('');
    this.renderLibraryCandidates();
    this.updateAll();
    this.dialog.classList.remove('hidden');
    this.dialog.querySelector('.dialog-close').focus();
  }

  showSiteBackground(bookmark, returnFocus) {
    if (!bookmark?.url) return;
    const siteIcon = BookmarkStore.getSiteIcon?.(bookmark.url);
    if (!siteIcon) return;
    this.show(bookmark, returnFocus, { initialTab: 'site' });
  }

  applyBackgroundState(background, scale) {
    this.background = cloneIconBackground(background);
    this.iconScale = normalizeIconScale(scale ?? getIconScale(this.background));
    this.customColor = this.background.mode === 'solid' ? this.background.color : '#ffffff';
    this.customEditing = this.background.mode === 'solid' && !['#111111', '#ffffff'].includes(this.background.color);
  }

  beginSession(returnFocus) {
    if (returnFocus) this.returnFocus = returnFocus;
    else if (!this.dialog.contains(document.activeElement)) this.returnFocus = document.activeElement;
    this.sessionId++;
    this.uploadRequest++;
    this.backgroundRequest++;
    this.siteRefreshRequest++;
    this.uploadBusy = false;
    this.backgroundBusy = false;
    this.siteRefreshBusy = false;
    this.dialog.querySelector('.icon-color-hex').removeAttribute('aria-invalid');
  }

  resetIconPresentation() {
    this.backgroundRequest++;
    this.backgroundBusy = false;
    this.background = { mode: 'raw' };
    this.iconScale = 1;
    this.customColor = '#ffffff';
    this.customEditing = false;
  }

  hide({ skipPreviewReset = false } = {}) {
    this.sessionId++;
    this.uploadRequest++;
    this.backgroundRequest++;
    this.siteRefreshRequest++;
    this.uploadBusy = false;
    this.backgroundBusy = false;
    this.siteRefreshBusy = false;
    if (!skipPreviewReset && this.bookmark) EventBus.emit('siteIcon:backgroundPreview', { id: this.bookmark.id, background: null });
    this.dialog.classList.add('hidden');
    if (this.returnFocus?.isConnected && !this.returnFocus.disabled && this.returnFocus.tabIndex !== -1 && !this.returnFocus.closest?.('[inert], [hidden], .hidden')) {
      this.returnFocus.focus();
    } else {
      document.getElementById('settings-trigger')?.focus();
    }
    this.returnFocus = null;
  }

  setActiveTab(tab) {
    if (!SOURCE_TABS.includes(tab)) return;
    if (tab === 'site' && !this.bookmark?.url) return;
    if (this.activeTab === tab) return;
    this.activeTab = tab;
    if (tab !== 'site' && this.bookmark) {
      EventBus.emit('siteIcon:backgroundPreview', { id: this.bookmark.id, background: null });
    }
    this.setStatus('');
    this.updatePrompt();
    this.updateAll();
  }

  renderLibraryCandidates() {
    const query = this.dialog.querySelector('#icon-library-search').value.trim();
    const browsing = Boolean(query || this.browseAll);
    const candidates = browsing
      ? searchLibraryIcons(query, { kind: this.bookmark?.url ? 'website' : 'folder' })
      : getLibraryIconCandidates(this.bookmark, { limit: 48, kind: this.bookmark?.url ? 'website' : 'folder' }).candidates;
    const container = this.dialog.querySelector('.icon-studio-results');
    container.classList.add('local-candidates');
    this.dialog.querySelector('.icon-studio-local-context').textContent = candidates.length ? '' : t('iconStudioNoMatches');
    container.innerHTML = '';
    container.classList.toggle('hidden', !candidates.length);
    candidates.forEach(icon => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'icon-studio-local-tile';
      button.innerHTML = `<span class="icon-studio-local-art"></span><span class="icon-studio-local-info"><span class="icon-studio-local-title">${this.escapeHtml(icon.title)}</span></span>`;
      const art = button.querySelector('.icon-studio-local-art');
      if (icon.type === 'svg') art.innerHTML = icon.svg;
      else {
        const image = document.createElement('img');
        image.src = icon.value;
        image.alt = '';
        image.loading = 'lazy';
        art.appendChild(image);
      }
      const selected = this.selectedIcon?.id === icon.id;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
      button.addEventListener('click', () => {
        if (this.uploadBusy) return;
        this.selectedIcon = icon;
        this.activeTab = 'builtin';
        if (this.bookmark) EventBus.emit('siteIcon:backgroundPreview', { id: this.bookmark.id, background: null });
        this.setStatus('');
        container.querySelectorAll('.icon-studio-local-tile').forEach(item => {
          item.classList.remove('selected');
          item.setAttribute('aria-pressed', 'false');
        });
        button.classList.add('selected');
        button.setAttribute('aria-pressed', 'true');
        this.updatePrompt();
        this.updateAll();
      });
      container.appendChild(button);
    });
  }

  async copyPrompt() {
    const field = this.dialog.querySelector('.icon-prompt-text');
    try {
      await navigator.clipboard.writeText(field.value);
      this.setStatus(t('iconStudioPromptCopied'));
    } catch {
      field.focus();
      field.select();
      this.setStatus(t('iconStudioPromptCopyManual'));
    }
  }

  updatePrompt() {
    this.dialog.querySelector('.icon-prompt-text').value = buildIconPrompt(
      this.selectedIcon?.title || this.bookmark?.title || '',
      this.bookmark?.url ? 'website' : 'folder'
    );
  }

  async handleUpload(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    await this.handleUploadFile(file, () => {
      event.target.value = '';
    });
  }

  async handleUploadFile(file, clearInput) {
    if (!file) return;
    const session = this.sessionId;
    const request = ++this.uploadRequest;
    this.backgroundRequest++;
    this.backgroundBusy = false;
    this.uploadBusy = true;
    this.setStatus(t('iconStudioReading'));
    this.updateBusyState();
    try {
      const result = await readIconUpload(file);
      if (!this.isCurrentRequest(session, request, 'uploadRequest')) return;
      if (!result.ok) {
        clearInput?.();
        this.setStatus(result.reason, true);
        return;
      }
      this.upload = result;
      this.activeTab = 'upload';
      if (this.bookmark) EventBus.emit('siteIcon:backgroundPreview', { id: this.bookmark.id, background: null });
      this.resetIconPresentation();
      this.setStatus('');
      this.updateAll();
    } catch {
      if (this.isCurrentRequest(session, request, 'uploadRequest')) {
        clearInput?.();
        this.setStatus(t('iconStudioReadFailed'), true);
      }
    } finally {
      if (this.isCurrentRequest(session, request, 'uploadRequest')) {
        this.uploadBusy = false;
        this.updateBusyState();
      }
    }
  }

  async refreshSiteIcon() {
    if (!this.bookmark?.url || !/^https?:\/\//i.test(this.bookmark.url) || this.siteRefreshBusy) return;
    const session = this.sessionId;
    const request = ++this.siteRefreshRequest;
    this.siteRefreshBusy = true;
    this.setStatus(t('iconStudioRefreshingSite'));
    this.updateBusyState();
    try {
      BookmarkStore.clearSiteIcon?.(this.bookmark.url);
      const model = await BookmarkStore.resolveSiteIcon?.(this.bookmark.url);
      if (!this.isCurrentRequest(session, request, 'siteRefreshRequest')) return;
      this.siteIcon = model || BookmarkStore.getSiteIcon?.(this.bookmark.url) || null;
      this.activeTab = 'site';
      if (this.siteIcon) {
        this.setStatus(t('iconStudioSiteUpdated'));
      } else {
        this.setStatus(t('iconStudioSiteUnavailable'), true);
      }
      this.updateAll();
    } catch {
      if (this.isCurrentRequest(session, request, 'siteRefreshRequest')) {
        this.setStatus(t('iconStudioSiteFailed'), true);
      }
    } finally {
      if (this.isCurrentRequest(session, request, 'siteRefreshRequest')) {
        this.siteRefreshBusy = false;
        this.updateBusyState();
      }
    }
  }

  restoreDefaultIcon() {
    if (!this.bookmark || this.uploadBusy || this.backgroundBusy || this.siteRefreshBusy) return;
    BookmarkStore.removeCustomIcon?.(this.bookmark.id, this.bookmark);
    if (this.bookmark.url) {
      BookmarkStore.setSiteIconBackground?.(this.bookmark.id, { mode: 'raw' }, this.bookmark);
      EventBus.emit('siteIcon:backgroundApplied', { id: this.bookmark.id });
    }
    EventBus.emit('icon:applied', { id: this.bookmark.id, iconData: null });
    this.hide({ skipPreviewReset: true });
  }

  isCurrentRequest(session, request, key) {
    return session === this.sessionId && request === this[key] && !this.dialog.classList.contains('hidden');
  }

  setBackgroundMode(mode) {
    if (this.uploadBusy) return;
    this.backgroundRequest++;
    this.backgroundBusy = false;
    this.setStatus('');
    if (mode === 'raw') {
      this.background = { mode: 'raw' };
      this.customEditing = false;
    }
    if (mode === 'black') {
      this.background = { mode: 'solid', color: '#111111' };
      this.customEditing = false;
    }
    if (mode === 'white') {
      this.background = { mode: 'solid', color: '#ffffff' };
      this.customEditing = false;
    }
    if (mode === 'custom') {
      this.background = { mode: 'solid', color: this.customColor };
      this.customEditing = true;
    }
    if (mode === 'auto') {
      this.customEditing = false;
      void this.applyAutoBackground();
    }
    this.updateAll();
  }

  async applyAutoBackground() {
    const source = this.currentIcon();
    if (!source) return;
    const session = this.sessionId;
    const request = ++this.backgroundRequest;
    this.backgroundBusy = true;
    this.setStatus(t('iconStudioAnalyzingAutoBg'));
    this.updateBusyState();
    try {
      const analysis = await analyzeIconBackground(source);
      if (!this.isCurrentRequest(session, request, 'backgroundRequest') || source.value !== this.currentIcon()?.value) return;
      if (!analysis.ok) {
        this.background = { mode: 'raw' };
        this.setStatus(t('iconStudioAutoBgUnavailable', { reason: analysis.reason }), true);
      } else {
        this.background = { mode: 'auto', result: analysis.result };
        this.setStatus(t(analysis.result.type === 'gradient' ? 'iconStudioAutoBgGradient' : 'iconStudioAutoBgSolid'));
      }
      this.updateAll();
    } catch {
      if (this.isCurrentRequest(session, request, 'backgroundRequest')) {
        this.setStatus(t('iconStudioAutoBgFailed'), true);
      }
    } finally {
      if (this.isCurrentRequest(session, request, 'backgroundRequest')) {
        this.backgroundBusy = false;
        this.updateBusyState();
      }
    }
  }

  setCustomColor(color) {
    if (!isValidHexColor(color)) return;
    this.backgroundRequest++;
    this.backgroundBusy = false;
    this.customColor = color.toLowerCase();
    this.customEditing = true;
    this.background = { mode: 'solid', color: this.customColor };
    this.dialog.querySelector('.icon-color-hex').removeAttribute('aria-invalid');
    this.setStatus('');
    this.updateAll();
  }

  setIconScale(scale) {
    this.iconScale = normalizeIconScale(scale);
    this.updateAll();
  }

  async pickScreenColor() {
    if (!('EyeDropper' in window)) {
      return this.setStatus(t('iconStudioEyedropperUnsupported'), true);
    }
    const session = this.sessionId;
    try {
      const result = await new EyeDropper().open();
      if (session === this.sessionId && !this.dialog.classList.contains('hidden')) {
        this.setCustomColor(result.sRGBHex);
      }
    } catch {}
  }

  currentIcon() {
    let current = null;
    if (this.activeTab === 'upload') current = this.upload;
    else if (this.activeTab === 'site') current = this.siteIcon;
    else current = this.selectedIcon;
    return current ? { kind: current.type || current.kind || 'svg', value: current.data || current.svg || current.value } : null;
  }

  hasCustomSettings() {
    if (!this.bookmark) return false;
    if (BookmarkStore.getCustomIcon(this.bookmark.id)) return true;
    if (this.bookmark.url) {
      const bg = BookmarkStore.getSiteIconBackground?.(this.bookmark.id);
      if (bg && (bg.mode !== 'raw' || (bg.scale !== undefined && bg.scale !== 1))) return true;
    }
    return false;
  }

  updateAll() {
    const isFolder = !this.bookmark?.url;
    this.dialog.querySelectorAll('[data-source-tab]').forEach(tab => {
      const key = tab.dataset.sourceTab;
      const isSite = key === 'site';
      tab.classList.toggle('hidden', isSite && isFolder);
      const active = this.activeTab === key;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
    });

    this.dialog.querySelectorAll('[data-tab-panel]').forEach(panel => {
      panel.classList.toggle('hidden', panel.dataset.tabPanel !== this.activeTab);
    });

    const canFetchSite = Boolean(this.bookmark?.url && /^https?:\/\//i.test(this.bookmark.url));
    this.dialog.querySelector('.icon-site-domain').textContent = this.domain() || t('iconStudioNoUrl');
    this.dialog.querySelector('.icon-site-state').textContent = !canFetchSite
      ? t('iconStudioSiteHttpOnly')
      : this.siteIcon
        ? t('iconStudioSiteCachedHint')
        : t('iconStudioSiteMissingHint');

    const current = this.currentIcon();
    const restoreBtn = this.dialog.querySelector('[data-action="restore-default"]');
    restoreBtn.classList.toggle('hidden', !this.hasCustomSettings());

    this.dialog.querySelector('.icon-background-composer').classList.toggle('hidden', !current);
    this.dialog.querySelectorAll('[data-background-mode]').forEach(button => {
      const mode = button.dataset.backgroundMode;
      const active = mode === 'custom'
        ? this.customEditing
        : mode === 'black'
          ? !this.customEditing && this.background.mode === 'solid' && this.background.color === '#111111'
          : mode === 'white'
            ? !this.customEditing && this.background.mode === 'solid' && this.background.color === '#ffffff'
            : mode === this.background.mode;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    this.dialog.querySelector('.icon-custom-color').classList.toggle('hidden', !current || !this.customEditing);
    this.dialog.querySelector('.icon-scale-control').classList.toggle('hidden', !current);

    const scaleInput = this.dialog.querySelector('.icon-scale-input');
    scaleInput.value = String(this.iconScale * 100);
    this.dialog.querySelector('.icon-scale-value').textContent = `${Math.round(this.iconScale * 100)}%`;

    this.renderPicker();
    this.renderPreview(current);
    this.updateBusyState();

    if (this.activeTab === 'site' && this.bookmark && this.siteIcon) {
      EventBus.emit('siteIcon:backgroundPreview', {
        id: this.bookmark.id,
        background: { ...cloneIconBackground(this.background), scale: this.iconScale }
      });
    }
  }

  updateBusyState() {
    const busy = this.uploadBusy || this.backgroundBusy || this.siteRefreshBusy;
    const apply = this.dialog.querySelector('[data-action="apply"]');
    apply.disabled = !this.currentIcon() || busy;
    apply.setAttribute('aria-busy', String(busy));
    this.dialog.querySelector('#icon-upload-input').setAttribute('aria-busy', String(this.uploadBusy));
    const refreshBtn = this.dialog.querySelector('[data-action="refresh-site-icon"]');
    const canFetchSite = Boolean(this.bookmark?.url && /^https?:\/\//i.test(this.bookmark.url));
    refreshBtn.disabled = !canFetchSite || busy;
    refreshBtn.setAttribute('aria-busy', String(this.siteRefreshBusy));
    this.dialog.querySelectorAll('[data-background-mode]').forEach(button => {
      button.disabled = this.uploadBusy || this.siteRefreshBusy;
      button.setAttribute('aria-busy', String(button.dataset.backgroundMode === 'auto' && this.backgroundBusy));
    });
    this.dialog.querySelectorAll('.icon-studio-local-tile').forEach(button => {
      button.disabled = this.uploadBusy || this.siteRefreshBusy;
    });
  }

  renderPicker() {
    this.dialog.querySelector('.icon-color-native').value = this.customColor;
    this.dialog.querySelector('.icon-color-hex').value = this.customColor;
  }

  renderPreview(current) {
    this.dialog.querySelector('.icon-studio-body').classList.add('has-preview');
    const preview = this.dialog.querySelector('.icon-studio-preview');
    const card = preview.querySelector('.icon-studio-preview-card');
    const icon = card.querySelector('.card-icon');
    icon.classList.toggle('icon-studio-placeholder', !current);
    preview.classList.remove('hidden');
    icon.innerHTML = '';

    const useBuiltinDefaultBg = this.activeTab === 'builtin' && this.background.mode === 'raw';
    icon.style.background = useBuiltinDefaultBg ? 'var(--color-builtin-icon-bg)' : backgroundCssValue(this.background);
    icon.style.setProperty('--icon-content-scale', String(this.iconScale));

    if (!current) {
      icon.innerHTML = iconSvg(this.bookmark?.url ? 'bookmark' : 'folder');
    } else if (current.kind === 'svg') {
      icon.innerHTML = current.value;
    } else {
      const image = document.createElement('img');
      image.className = 'card-icon-image';
      image.src = current.value;
      image.alt = '';
      icon.appendChild(image);
    }

    card.querySelector('.card-title').textContent = this.bookmark?.title || t('unnamedBookmark');
    card.querySelector('.card-meta').textContent = this.activeTab === 'site'
      ? this.domain()
      : this.activeTab === 'builtin' && this.selectedIcon
        ? this.selectedIcon.title
        : t('iconStudioKindUpload');
    preview.querySelector('.icon-studio-preview-source').textContent = !current
      ? t('iconStudioKindDefault')
      : this.activeTab === 'site'
        ? t('iconStudioKindSite')
        : this.activeTab === 'builtin'
          ? t('iconStudioKindBuiltin')
          : t('iconStudioKindCustom');
  }

  domain() {
    try {
      return new URL(this.bookmark.url).hostname;
    } catch {
      return '';
    }
  }

  applySelectedIcon() {
    const current = this.currentIcon();
    if (!current || !this.bookmark || this.uploadBusy || this.backgroundBusy || this.siteRefreshBusy) return;
    try {
      const background = this.background.mode === 'auto'
        ? { ...this.background, sourceValue: current.value }
        : cloneIconBackground(this.background);

      if (this.activeTab === 'site') {
        BookmarkStore.setSiteIconBackground(this.bookmark.id, { ...background, scale: this.iconScale }, this.bookmark);
        const matchesBuiltin = Boolean(resolveBookmarkIcon(this.bookmark, { storage: { getCustomIcon: () => null } }));
        if (matchesBuiltin) {
          BookmarkStore.setCustomIcon(this.bookmark.id, { version: 4, kind: 'site' }, this.bookmark);
        } else if (BookmarkStore.getCustomIcon(this.bookmark.id)) {
          BookmarkStore.removeCustomIcon?.(this.bookmark.id, this.bookmark);
          EventBus.emit('icon:applied', { id: this.bookmark.id, iconData: null });
        }
        EventBus.emit('siteIcon:backgroundApplied', { id: this.bookmark.id });
        this.hide({ skipPreviewReset: true });
        return;
      }

      const record = this.activeTab === 'builtin'
        ? { version: 4, kind: 'builtin', iconId: this.selectedIcon.id, background, scale: this.iconScale }
        : createCustomIconRecord({ kind: current.kind, data: current.value, background: this.background, scale: this.iconScale });
      BookmarkStore.setCustomIcon(this.bookmark.id, record, this.bookmark);
      EventBus.emit('icon:applied', { id: this.bookmark.id, iconData: record });
      this.hide({ skipPreviewReset: true });
    } catch {
      this.setStatus(t('iconStudioApplyFailed'), true);
    }
  }

  setStatus(message, isError = false) {
    const status = this.dialog.querySelector('.icon-studio-status');
    status.textContent = message;
    status.classList.toggle('error', isError);
  }

  escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text || '';
    return div.innerHTML;
  }
}

export default IconStudio;
