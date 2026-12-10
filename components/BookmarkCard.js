/**
 * BookmarkCard - 单个卡片（书签 + 文件夹通用）
 */
import EventBus from '../core/EventBus.js';
import BookmarkStore from '../core/BookmarkStore.js';
import { iconSvg } from '../core/IconLibrary.js';
import { activateMenu, bindMenuKeyboard, releaseMenu } from '../core/MenuInteraction.js';
import { resolveBookmarkIcon } from '../core/icons/IconResolver.js';
import { isSvgRaw } from '../core/icons/IconSanitizer.js';
import { backgroundCssValue, getIconScale, normalizeIconBackground } from '../core/icons/IconBackground.js';
import { normalizeIconScale } from '../core/icons/IconUploadProcessor.js';
import { analyzeIconBackground } from '../core/icons/IconBackgroundAnalyzer.js';
import CardEffects from './CardEffects.js';
import CardNavigation from './CardNavigation.js';
import { t } from '../core/i18n.js';

/** 将原始 SVG 文本应用到容器元素（注入 DOM，绕过 CSP） */
function applySvgToElement(el, svgText) {
  el.style.backgroundImage = '';
  el.style.backgroundSize = '';
  el.innerHTML = svgText;
  const svgEl = el.querySelector('svg');
  if (svgEl) {
    // 尺寸由 card.css 的 .card-icon svg 统一决定，这里只保证 SVG 以块级元素渲染
    svgEl.style.cssText = 'display:block;';
  }
}

/** 以受限图片元素展示位图或 SVG 图标，保留浏览器原生动画播放。 */
function applyImageToElement(el, url, options = {}) {
  el.innerHTML = '';
  el.style.backgroundImage = '';
  const image = document.createElement('img');
  image.className = 'card-icon-image';
  image.addEventListener('error', () => {
    if (options.fallbackValue && image.src !== options.fallbackValue) image.src = options.fallbackValue;
    else options.onError?.();
  });
  image.src = url;
  image.alt = '';
  image.referrerPolicy = 'no-referrer';
  el.appendChild(image);
}

function applyDefaultFolderIcon(el) {
  el.innerHTML = iconSvg('folder', { className: 'app-icon card-folder-svg' });
  el.style.background = '';
  el.style.backgroundImage = '';
  el.style.backgroundSize = '';
  el.style.removeProperty('--icon-content-scale');
}

function clearIconElement(el) {
  el.innerHTML = '';
  el.style.backgroundImage = 'none';
  el.style.backgroundSize = '';
  el.style.background = '';
  el.style.removeProperty('--icon-content-scale');
}

function applyIconModelToElement(el, model, options = {}) {
  if (!model) {
    clearIconElement(el);
    return;
  }

  const background = normalizeIconBackground(model.background);
  const scale = normalizeIconScale(model.scale ?? getIconScale(background));

  if (model.type === 'svg') {
    applySvgToElement(el, model.value);
  } else if (model.type === 'image') {
    applyImageToElement(el, model.value, { ...options, fallbackValue: model.fallbackValue });
  } else {
    clearIconElement(el);
  }
  const cssBackground = model.source === 'curated-library' && background.mode === 'raw'
    ? 'var(--color-builtin-icon-bg)'
    : backgroundCssValue(background);
  el.style.background = cssBackground;
  el.style.setProperty('--icon-content-scale', String(scale));
}

let activeMenuOwner = null;

class BookmarkCard {
  constructor(data, container, options = {}) {
    this.data = data;
    this.container = container;
    this.options = options;
    this.childCount = options.childCount ?? 0;
    this.previewItems = Array.isArray(options.previewItems) ? options.previewItems.slice(0, 4) : [];
    this.element = null;
    this.isFolder = !data.url;
    this.selected = false;
    this.longPressTimer = null;
    this.longPressStart = null;
    this.suppressNextClick = false;
    this.effects = null;
    this.siteIconModel = null;
    this.siteBackgroundPreview = null;
    this.siteIconRetried = false;
    this.destroyed = false;
    this.interactionPaused = false;
    this.opening = false;
    this.eventAbortController = null;
    this.timers = new Set();
    this.frames = new Set();
    this.deleteResolve = null;
    this.deletePromise = null;
    this.updateVersion = 0;
    this.contextMenu = null;
  }

  async render() {
    this.element = document.createElement(this.isFolder ? 'button' : 'a');
    if (this.isFolder) this.element.type = 'button';
    else this.element.setAttribute('href', this.data.url);
    this.element.setAttribute('aria-label', this.data.title || t(this.isFolder ? 'folderLabel' : 'bookmarkLabel'));
    this.element.className = 'bookmark-card';
    this.element.setAttribute('tabindex', '0');
    this.element.setAttribute('data-id', this.data.id);
    this.element.setAttribute('draggable', 'false');

    if (this.isFolder) {
      this.element.classList.add('folder');
    }

    // 图标包装
    const iconWrapper = document.createElement('div');
    iconWrapper.className = 'card-icon-wrapper';

    // 图标
    const icon = document.createElement('div');
    icon.className = 'card-icon';

    if (this.isFolder) {
      icon.classList.add('folder');
      this.applyFolderVisual(icon);
    } else {
      icon.classList.add('favicon');
      const iconModel = resolveBookmarkIcon(this.data, { storage: BookmarkStore });
      applyIconModelToElement(icon, iconModel);
      this.setIconAvailable(Boolean(iconModel));
    }

    iconWrapper.appendChild(icon);

    // 信息
    const info = document.createElement('div');
    info.className = 'card-info';

    const title = document.createElement('div');
    title.className = 'card-title';
    title.textContent = this.data.title;
    title.title = this.data.title;

    const meta = document.createElement('div');
    meta.className = 'card-meta';
    if (this.isFolder) {
      const count = this.childCount;
      meta.textContent = t('folderItemCount', { count });
    } else {
      meta.textContent = this.getDomain(this.data.url);
    }

    info.appendChild(title);
    info.appendChild(meta);

    const surface = document.createElement('div');
    surface.className = 'card-surface';
    surface.appendChild(iconWrapper);
    this.element.appendChild(surface);
    this.element.appendChild(info);
    const mark = document.createElement('span');
    mark.className = 'selection-mark';
    mark.setAttribute('aria-hidden', 'true');
    mark.innerHTML = iconSvg('check');
    this.element.appendChild(mark);
    if (this.element.classList.contains('iconless')) icon.innerHTML = iconSvg('bookmark');

    this.bindEvents();
    this.effects = CardEffects.attach(this.element);

    return this.element;
  }

  setIconAvailable(available) {
    this.element.classList.toggle('iconless', !available);
    if (!available) {
      const icon = this.element.querySelector('.card-icon');
      if (icon) icon.innerHTML = iconSvg('bookmark');
    }
  }

  resolveSiteIconWhenVisible({ force = false } = {}) {
    // 只能在卡片挂入页面后观察；在 render() 内观察脱离文档的节点，
    // Chrome 不会稳定地产生首个可见性交叉事件，结果就是网站图标永远不请求。
    if (this.destroyed || !this.element?.isConnected) return;
    if (this.isFolder) {
      if (this.hasManualCustomIcon() || !this.previewItems.length) return;
      const missingUrls = this.previewItems.slice(0, 4)
        .filter(child => child?.url
          && !resolveBookmarkIcon(child, { storage: BookmarkStore })
          && !BookmarkStore.getSiteIcon?.(child.url))
        .map(child => child.url);
      if (!missingUrls.length) return;
      const signature = missingUrls.join('\n');
      if (!force && this.previewIconSignature === signature) return;
      this.previewIconSignature = signature;
      const loadPreviewIcons = () => {
        missingUrls.forEach(url => {
          Promise.resolve(BookmarkStore.resolveSiteIcon?.(url)).catch(() => {});
        });
      };
      if (typeof window === 'undefined' || !('IntersectionObserver' in window)) {
        loadPreviewIcons();
        return;
      }
      this.siteIconObserver?.disconnect();
      this.siteIconObserver = new IntersectionObserver(entries => {
        if (this.destroyed || !entries.some(entry => entry.isIntersecting)) return;
        this.siteIconObserver?.disconnect();
        this.siteIconObserver = null;
        loadPreviewIcons();
      }, { rootMargin: '160px' });
      this.siteIconObserver.observe(this.element);
      return;
    }
    if (force) {
      this.siteIconObserver?.disconnect();
      this.siteIconObserver = null;
      this.siteIconLoading = false;
    }
    if (!this.data.url || this.siteIconObserver || (this.siteIconLoading && this.siteIconRequestedUrl === this.data.url)) return;
    const load = async () => {
      if (typeof BookmarkStore.resolveSiteIcon !== 'function') return;
      this.siteIconLoading = true;
      const requestedUrl = this.data.url;
      this.siteIconRequestedUrl = requestedUrl;
      try {
        // Custom and curated title icons can appear while this card waits.
        if (resolveBookmarkIcon(this.data, { storage: BookmarkStore })) return;
        const icon = await BookmarkStore.resolveSiteIcon(requestedUrl);
        if (icon && !this.destroyed && this.element?.isConnected && this.data.url === requestedUrl && !resolveBookmarkIcon(this.data, { storage: BookmarkStore })) {
          this.updateIcon(icon);
        }
      } catch (error) {
        console.warn('[MarkPad] Website icon background request failed; reload the extension and new tab.', error);
      } finally {
        if (this.siteIconRequestedUrl === requestedUrl) this.siteIconLoading = false;
      }
    };

    if (typeof window === 'undefined' || !('IntersectionObserver' in window)) {
      void load();
      return;
    }
    this.siteIconObserver = new IntersectionObserver(entries => {
      if (this.destroyed || !entries.some(entry => entry.isIntersecting)) return;
      this.siteIconObserver.disconnect();
      this.siteIconObserver = null;
      void load();
    }, { rootMargin: '160px' });
    this.siteIconObserver.observe(this.element);
  }

  /** 兼容入口：清除内层悬停效果；根卡片的排序变换由网格控制器管理。 */
  releaseEffectsTransform() {
    this.effects?.releaseTransform();
  }

  setInteractionPaused(paused) {
    if (this.destroyed) return;
    this.interactionPaused = Boolean(paused);
    if (this.interactionPaused) CardNavigation.cancel(this);
    this.element?.classList.toggle('interaction-paused', this.interactionPaused);
    this.effects?.setPaused(this.interactionPaused || this.opening);
    if (this.interactionPaused) {
      this.cancelLongPress();
      this.closeContextMenu();
    }
  }

  setOpening(opening) {
    this.opening = Boolean(opening);
    this.element?.classList.toggle('is-opening', this.opening);
    if (this.opening) this.element?.setAttribute('aria-busy', 'true');
    else this.element?.removeAttribute('aria-busy');
    this.effects?.setPaused(this.interactionPaused || this.opening);
  }

  schedule(callback, delay) {
    const timer = window.setTimeout(() => {
      this.timers.delete(timer);
      if (!this.destroyed) callback();
    }, delay);
    this.timers.add(timer);
    return timer;
  }

  scheduleFrame(callback) {
    const frame = requestAnimationFrame(() => {
      this.frames.delete(frame);
      if (!this.destroyed) callback();
    });
    this.frames.add(frame);
    return frame;
  }

  clearTimer(timer) {
    if (timer === null || timer === undefined) return;
    window.clearTimeout(timer);
    this.timers.delete(timer);
  }

  motionDuration(key, fallback) {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return 0;
    const value = getComputedStyle(this.element).getPropertyValue(key).trim();
    const duration = Number.parseFloat(value);
    return Number.isFinite(duration) && duration >= 0
      ? duration * (value.endsWith('ms') ? 1 : 1000)
      : fallback;
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    CardNavigation.cancel(this);
    this.cancelLongPress();
    this.cancelPointerDrag(false);
    this.closeContextMenu();
    this.siteIconObserver?.disconnect();
    this.siteIconObserver = null;
    this.eventAbortController?.abort();
    this.eventAbortController = null;
    this.timers.forEach(timer => window.clearTimeout(timer));
    this.timers.clear();
    this.frames.forEach(frame => cancelAnimationFrame(frame));
    this.frames.clear();
    CardEffects.detach(this.element);
    this.effects = null;
    this.element?.remove();
    const resolve = this.deleteResolve;
    this.deleteResolve = null;
    resolve?.();
  }

  getDomain(url) {
    try {
      return new URL(url).hostname;
    } catch {
      return url;
    }
  }

  isMcpLocked() {
    return Boolean(BookmarkStore.isMcpEditing?.() || (typeof document !== 'undefined' && document.body?.classList?.contains('mcp-editing-locked')));
  }

  bindEvents() {
    this.eventAbortController = new AbortController();
    const listenerOptions = { signal: this.eventAbortController.signal };
    // 点击打开
    this.element.addEventListener('click', (e) => {
      if (this.destroyed || this.interactionPaused || this.opening) {
        e.preventDefault();
        return;
      }
      if (this.suppressNextClick) {
        this.suppressNextClick = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      e.preventDefault();
      if (!this.isMcpLocked() && (this.organizing || e.ctrlKey || e.metaKey)) {
        EventBus.emit('grid:organize', true);
        this.toggleSelect();
      } else {
        this.open();
      }
    }, listenerOptions);

    // 阻断系统原生 HTML5 拖拽，鼠标拖拽完全由 Pointer Events 驱动。
    this.element.addEventListener('dragstart', (e) => {
      e.preventDefault();
    }, listenerOptions);

    // 键盘
    this.element.addEventListener('keydown', (e) => {
      if (this.destroyed || this.interactionPaused || this.opening) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.element.click();
      } else if (this.isMcpLocked()) {
        return;
      } else if (e.key === 'Delete') {
        if (this.organizing) {
          e.preventDefault();
          EventBus.emit('selection:delete');
          return;
        }
        EventBus.emit('card:requestDelete', {
          id: this.data.id,
          isFolder: this.isFolder,
          title: this.data.title
        });
      } else if (e.key === 'F2') {
        e.preventDefault();
        this.startEdit();
      } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
        e.preventDefault();
        const rect = this.element.getBoundingClientRect();
        this.showContextMenu(rect.left + 8, rect.top + 8);
      }
    }, listenerOptions);

    // 右键菜单
    this.element.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.isMcpLocked()) return;
      this.showContextMenu(e.clientX, e.clientY);
    }, listenerOptions);

    this.element.addEventListener('pointerdown', (e) => {
      // 上一次长按可能以取消结束，没有产生要抑制的 click。
      this.suppressNextClick = false;
      this.startLongPress(e);
      this.startPointerDrag(e);
    }, listenerOptions);
    this.element.addEventListener('pointermove', (e) => this.handleLongPressMove(e), listenerOptions);
    this.element.addEventListener('pointerup', () => this.cancelLongPress(), listenerOptions);
    this.element.addEventListener('pointercancel', () => {
      this.cancelLongPress();
      this.suppressNextClick = false;
    }, listenerOptions);
    this.element.addEventListener('pointerleave', () => this.cancelLongPress(), listenerOptions);
  }

  startPointerDrag(e) {
    if (this.destroyed || this.interactionPaused || this.opening || this.organizing || this.isMcpLocked()) return;
    if (e.button !== 0 || e.pointerType !== 'mouse') return;
    this.cancelPointerDrag(false);

    const state = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      started: false,
      cleanup: null
    };
    const dragSessionEnd = () => this.cancelPointerDrag(false);
    const onMove = (moveEvent) => {
      if (moveEvent.pointerId !== state.pointerId || this.pointerDrag !== state) return;
      if (!state.started) {
        if (this.destroyed || this.interactionPaused || this.opening || this.organizing) {
          this.cancelPointerDrag(false);
          return;
        }
        if (Math.hypot(moveEvent.clientX - state.startX, moveEvent.clientY - state.startY) < 5) return;
        state.started = true;
        this.suppressNextClick = true;
        try {
          this.element.setPointerCapture?.(state.pointerId);
        } catch {}
        this.cancelLongPress();
        this.closeContextMenu();
        this.releaseEffectsTransform();
        this.element.classList.add('is-dragging');
        EventBus.emit('card:dragstart', {
          id: this.data.id,
          isFolder: this.isFolder,
          clientX: moveEvent.clientX,
          clientY: moveEvent.clientY,
          sourceElement: this.element,
          pointerDriven: true
        });
      }
      const target = typeof document.elementFromPoint === 'function'
        ? (document.elementFromPoint(moveEvent.clientX, moveEvent.clientY) || moveEvent.target)
        : moveEvent.target;
      EventBus.emit('card:dragmove', {
        id: this.data.id,
        clientX: moveEvent.clientX,
        clientY: moveEvent.clientY,
        target
      });
    };
    const onUp = (upEvent) => {
      if (upEvent.pointerId !== state.pointerId || this.pointerDrag !== state) return;
      const wasStarted = state.started;
      this.cleanupPointerDragState(state);
      if (wasStarted) {
        const target = typeof document.elementFromPoint === 'function'
          ? (document.elementFromPoint(upEvent.clientX, upEvent.clientY) || upEvent.target)
          : upEvent.target;
        EventBus.emit('card:dragdrop', {
          id: this.data.id,
          clientX: upEvent.clientX,
          clientY: upEvent.clientY,
          target
        });
        EventBus.emit('card:dragend', { id: this.data.id });
      }
    };
    const onCancel = (cancelEvent) => {
      if (cancelEvent.pointerId !== undefined && cancelEvent.pointerId !== state.pointerId) return;
      if (this.pointerDrag !== state) return;
      this.cancelPointerDrag(true);
    };

    const unsubSessionEnd = EventBus.on('drag:sessionEnd', dragSessionEnd);
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
    state.cleanup = () => {
      unsubSessionEnd?.();
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
      try {
        if (this.element?.hasPointerCapture?.(state.pointerId)) {
          this.element.releasePointerCapture(state.pointerId);
        }
      } catch {}
    };
    this.pointerDrag = state;
  }

  cleanupPointerDragState(state) {
    if (!state) return;
    if (this.pointerDrag === state) this.pointerDrag = null;
    state.cleanup?.();
    state.cleanup = null;
    this.element?.classList?.remove('is-dragging');
  }

  cancelPointerDrag(emitEnd = true) {
    const state = this.pointerDrag;
    if (!state) return;
    const wasStarted = state.started;
    this.cleanupPointerDragState(state);
    if (wasStarted && emitEnd) {
      EventBus.emit('card:dragend', { id: this.data.id });
    }
  }

  startLongPress(e) {
    if (this.destroyed || this.interactionPaused || this.isMcpLocked()) return;
    if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return;
    this.cancelLongPress();
    this.longPressStart = { x: e.clientX, y: e.clientY };
    this.longPressTimer = this.schedule(() => {
      this.longPressTimer = null;
      this.longPressStart = null;
      this.suppressNextClick = true;
      this.showContextMenu(e.clientX, e.clientY);
    }, 550);
  }

  handleLongPressMove(e) {
    if (!this.longPressTimer || !this.longPressStart) return;
    const dx = Math.abs(e.clientX - this.longPressStart.x);
    const dy = Math.abs(e.clientY - this.longPressStart.y);
    if (dx > 10 || dy > 10) {
      this.cancelLongPress();
    }
  }

  cancelLongPress() {
    if (this.longPressTimer) {
      this.clearTimer(this.longPressTimer);
      this.longPressTimer = null;
    }
    this.longPressStart = null;
  }

  open() {
    if (this.destroyed || this.interactionPaused) return Promise.resolve(false);
    this.cancelLongPress();
    this.cancelPointerDrag(false);
    this.closeContextMenu();
    if (this.isFolder) {
      return CardNavigation.open(this, {
        mode: 'folder',
        navigate: () => EventBus.emit('card:openFolder', {
          id: this.data.id,
          title: this.data.title,
          sourceElement: this.element
        })
      });
    } else {
      const url = this.data.url;
      // 未保存偏好时默认在来源标签页打开，只有显式选择「新标签页」才后台新建。
      const openInCurrent = localStorage.getItem('openMode') !== 'new';
      if (openInCurrent) {
        return CardNavigation.open(this, {
          mode: 'current',
          prepare: () => chrome.tabs.getCurrent(),
          navigate: tab => {
            if (!Number.isInteger(tab?.id)) throw new Error(t('sourceTabMissing'));
            return chrome.tabs.update(tab.id, { url });
          }
        });
      } else {
        return CardNavigation.open(this, {
          mode: 'new',
          navigate: () => chrome.tabs.create({ url, active: false })
        });
      }
    }
  }

  setOrganizing(active) {
    this.organizing = active;
    if (active) {
      this.element.setAttribute('role', 'button');
      this.element.setAttribute('aria-pressed', String(this.selected));
    } else {
      this.element.removeAttribute('role');
      this.element.removeAttribute('aria-pressed');
    }
  }

  setSelected(selected) {
    this.selected = selected;
    this.element.classList.toggle('selected', selected);
    if (this.organizing) this.element.setAttribute('aria-pressed', String(selected));
  }

  toggleSelect() {
    this.setSelected(!this.selected);
    EventBus.emit('card:select', {
      id: this.data.id,
      selected: this.selected
    });
  }

  startEdit() {
    EventBus.emit('card:editTitle', {
      id: this.data.id,
      title: this.data.title,
      isFolder: this.isFolder,
      returnFocus: this.element
    });
  }

  async update(data) {
    if (this.destroyed) return;
    const updateVersion = ++this.updateVersion;
    const previousTitle = this.data.title;
    const previousUrl = this.data.url;
    const definedData = Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
    this.data = { ...this.data, ...definedData };
    const titleEl = this.element.querySelector('.card-title');
    titleEl.textContent = this.data.title;
    titleEl.title = this.data.title;
    this.element.setAttribute('aria-label', this.data.title || t(this.isFolder ? 'folderLabel' : 'bookmarkLabel'));
    if (!this.isFolder) this.element.setAttribute('href', this.data.url);

    const metaEl = this.element.querySelector('.card-meta');
    if (this.isFolder) {
      const previewChanged = definedData.previewItems !== undefined;
      if (previewChanged) {
        this.previewItems = Array.isArray(definedData.previewItems) ? definedData.previewItems.slice(0, 4) : [];
      }
      if (definedData.childCount !== undefined) {
        this.childCount = definedData.childCount;
      } else {
        const children = await BookmarkStore.getChildren(this.data.id);
        if (this.destroyed || updateVersion !== this.updateVersion) return;
        this.childCount = children.length;
        if (!previewChanged) this.previewItems = children.slice(0, 4);
      }
      metaEl.textContent = t('folderItemCount', { count: this.childCount });
      if (previousTitle !== this.data.title || previewChanged) this.updateIcon(null);
    } else {
      metaEl.textContent = this.getDomain(this.data.url);
      if (previousTitle !== this.data.title || previousUrl !== this.data.url) {
        if (previousUrl !== this.data.url) this.siteIconRetried = false;
        const localIcon = resolveBookmarkIcon(this.data, { storage: BookmarkStore });
        const siteIcon = localIcon ? null : BookmarkStore.getSiteIcon(this.data.url);
        this.siteIconModel = siteIcon;
        this.updateIcon(localIcon || siteIcon);
        if (!localIcon && !siteIcon) this.resolveSiteIconWhenVisible();
      }
    }
  }

  animateCreate() {
    this.element.classList.add('adding');
  }

  // ========== 右键菜单 ==========

  showContextMenu(x, y) {
    if (this.destroyed || this.interactionPaused) return;
    activeMenuOwner?.closeContextMenu();
    document.querySelectorAll('.context-menu').forEach(el => el.remove());

    const menu = document.createElement('div');
    menu.className = 'context-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', t('cardActionsLabel', { title: this.data.title || t('bookmarkLabel') }));
    this.contextMenu = menu;
    activeMenuOwner = this;

    const heading = document.createElement('div');
    heading.className = 'context-menu-title';
    heading.textContent = this.data.title || t(this.isFolder ? 'folderLabel' : 'bookmarkLabel');
    heading.title = heading.textContent;
    heading.setAttribute('aria-hidden', 'true');
    menu.appendChild(heading);

    const items = [
      {
        label: t('menuRenameEllipsis'),
        icon: 'pencil',
        shortcut: 'F2',
        action: () => this.startEdit()
      },
      {
        label: t('menuMoveEllipsis'),
        icon: 'folder-input',
        action: () => EventBus.emit('card:move', { id: this.data.id, returnFocus: this.element })
      },
      { type: 'separator' },
      {
        label: t('menuEditIconEllipsis'),
        icon: 'image',
        action: () => EventBus.emit('iconStudio:open', {
          bookmark: this.data,
          returnFocus: this.element
        })
      },
      { type: 'separator' },
      {
        label: t('actionDelete'),
        icon: 'trash',
        className: 'danger',
        action: () => EventBus.emit('card:requestDelete', {
          id: this.data.id,
          isFolder: this.isFolder,
          title: this.data.title,
          returnFocus: this.element
        })
      }
    ];

    items.forEach(item => {
      if (item.type === 'separator') {
        const sep = document.createElement('div');
        sep.className = 'context-menu-separator';
        sep.setAttribute('role', 'separator');
        menu.appendChild(sep);
      } else {
        const menuItem = document.createElement('button');
        menuItem.type = 'button';
        menuItem.setAttribute('role', 'menuitem');
        menuItem.className = `context-menu-item ${item.className || ''}`;
        const icon = document.createElement('span');
        icon.innerHTML = iconSvg(item.icon);
        const label = document.createElement('span');
        label.textContent = item.label;
        menuItem.append(icon, label);
        if (item.shortcut) {
          const shortcut = document.createElement('kbd');
          shortcut.className = 'context-menu-shortcut';
          shortcut.textContent = item.shortcut;
          shortcut.setAttribute('aria-hidden', 'true');
          menuItem.appendChild(shortcut);
          menuItem.setAttribute('aria-keyshortcuts', item.shortcut);
        }
        menuItem.addEventListener('click', (e) => {
          e.stopPropagation();
          this.closeContextMenu(true);
          item.action();
        });
        menu.appendChild(menuItem);
      }
    });

    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    activateMenu(menu, returnFocus => this.closeContextMenu(returnFocus));
    document.body.appendChild(menu);
    this.contextMenuKeyboardCleanup = bindMenuKeyboard(menu, returnFocus => this.closeContextMenu(returnFocus));

    this.scheduleFrame(() => {
      if (this.contextMenu !== menu) return;
      const rect = menu.getBoundingClientRect();
      menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
      menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;
    });

  }

  closeContextMenu(returnFocus = false) {
    releaseMenu(this.contextMenu);
    if (returnFocus && this.contextMenu && this.element?.isConnected) this.element.focus({ preventScroll: true });
    this.contextMenuKeyboardCleanup?.();
    this.contextMenuKeyboardCleanup = null;
    this.contextMenu?.remove();
    this.contextMenu = null;
    if (activeMenuOwner === this) activeMenuOwner = null;
  }

  /**
   * 移除自定义图标，恢复默认
   */
  removeCustomIcon() {
    BookmarkStore.removeCustomIcon(this.data.id, this.data);
    if (this.isFolder) {
      // 文件夹：恢复默认 SVG
      this.updateIcon(null);
    } else {
      const iconModel = resolveBookmarkIcon(this.data, { storage: BookmarkStore }) || BookmarkStore.getSiteIcon(this.data.url);
      this.updateIcon(iconModel);
      if (!iconModel) this.resolveSiteIconWhenVisible();
    }
  }

  refreshIcon() {
    if (this.destroyed) return;
    if (this.isFolder) {
      this.updateIcon(null);
      return;
    }
    const local = resolveBookmarkIcon(this.data, { storage: BookmarkStore });
    if (local) {
      this.updateIcon(local);
      return;
    }
    const siteIcon = BookmarkStore.getSiteIcon?.(this.data.url) ?? null;
    this.updateIcon(siteIcon);
    if (!siteIcon) this.resolveSiteIconWhenVisible();
  }

  async refreshWebsiteIcon() {
    const iconEl = this.element.querySelector('.card-icon');
    if (iconEl) iconEl.style.opacity = '0';
    BookmarkStore.clearSiteIcon(this.data.url);
    this.siteIconModel = null;
    this.siteIconRetried = false;
    const background = BookmarkStore.getSiteIconBackground(this.data.id);
    if (background.mode === 'auto') BookmarkStore.setSiteIconBackground(this.data.id, { mode: 'auto' });
    this.updateIcon(resolveBookmarkIcon(this.data, { storage: BookmarkStore }));
    this.resolveSiteIconWhenVisible();
    if (iconEl) {
      iconEl.style.transition = 'opacity var(--card-motion-duration) var(--card-motion-ease)';
      iconEl.style.opacity = '1';
    }
  }

  /**
   * 更新卡片图标显示
   * @param {object|string|null} iconData - 解析模型 / 原始 SVG 文本 / data URL / null（恢复默认）
   */
  updateIcon(iconData) {
    if (this.destroyed) return;
    const iconEl = this.element.querySelector('.card-icon');
    if (!iconEl) return;

    // 图标工坊保存的是 { kind, data, background } 记录，不是可直接赋给
    // <img src> 的渲染模型。先走解析器，避免浏览器把对象字符串化成
    // "[object Object]"，导致关闭弹窗后出现破图、刷新才恢复。
    if (iconData && typeof iconData === 'object' && !iconData.type && iconData.kind === 'site') {
      this.updateIcon(null);
      return;
    }

    if (iconData && typeof iconData === 'object' && !iconData.type && (iconData.data || iconData.kind === 'builtin')) {
      this.updateIcon(resolveBookmarkIcon(this.data, { storage: BookmarkStore }));
      return;
    }

    if (iconData && typeof iconData === 'object' && iconData.type) {
      const isSiteIcon = iconData.source === 'site';
      const displayIcon = isSiteIcon
        ? { ...iconData, background: this.siteBackgroundPreview || BookmarkStore.getSiteIconBackground(this.data.id) }
        : iconData;
      if (isSiteIcon) {
        this.siteIconModel = iconData;
      } else {
        this.siteIconModel = null;
        this.siteBackgroundPreview = null;
      }
      this.setIconAvailable(true);
      if (this.isFolder && iconData.type === 'initial') {
        iconEl.classList.add('folder-default');
        applyDefaultFolderIcon(iconEl);
      } else {
        iconEl.classList.remove('folder-default');
        applyIconModelToElement(iconEl, displayIcon, isSiteIcon
          ? { onError: () => this.handleSiteIconDisplayError(iconData) }
          : {});
        if (isSiteIcon && displayIcon.background?.mode === 'auto' && (!displayIcon.background.result || displayIcon.background.sourceValue !== iconData.value)) {
          void this.resolveAutoSiteBackground(iconData);
        }
      }
      return;
    }

    if (this.isFolder) {
      this.siteIconModel = null;
      this.siteBackgroundPreview = null;
      this.setIconAvailable(true);
      if (iconData) {
        iconEl.classList.remove('folder-default', 'folder-preview');
        if (isSvgRaw(iconData)) {
          applySvgToElement(iconEl, iconData);
        } else {
          applyImageToElement(iconEl, iconData);
        }
      } else {
        this.applyFolderVisual(iconEl);
      }
    } else {
      if (iconData) {
        this.siteIconModel = null;
        this.siteBackgroundPreview = null;
        if (isSvgRaw(iconData)) {
          applySvgToElement(iconEl, iconData);
        } else {
          applyImageToElement(iconEl, iconData);
        }
        this.setIconAvailable(true);
      } else {
        const localIcon = resolveBookmarkIcon(this.data, { storage: BookmarkStore });
        if (localIcon) {
          this.siteIconModel = null;
          this.siteBackgroundPreview = null;
          applyIconModelToElement(iconEl, localIcon);
          this.setIconAvailable(true);
          return;
        }
        const siteIcon = BookmarkStore.getSiteIcon?.(this.data.url) ?? null;
        if (siteIcon) {
          this.updateIcon(siteIcon);
          return;
        }
        this.siteIconModel = null;
        this.siteBackgroundPreview = null;
        applyIconModelToElement(iconEl, null);
        this.setIconAvailable(false);
        if (this.element?.isConnected) this.resolveSiteIconWhenVisible();
      }
    }
  }

  hasManualCustomIcon() {
    return Boolean(BookmarkStore.getCustomIcon?.(this.data.id, this.data));
  }

  applyFolderVisual(iconEl) {
    if (this.hasManualCustomIcon()) {
      const customModel = resolveBookmarkIcon(this.data, { storage: BookmarkStore });
      if (customModel) {
        iconEl.classList.remove('folder-default', 'folder-preview');
        applyIconModelToElement(iconEl, customModel);
        return;
      }
    }
    if (this.previewItems.length > 0) {
      this.renderFolderPreview(iconEl, this.previewItems);
      return;
    }
    const libraryIcon = resolveBookmarkIcon(this.data, { storage: BookmarkStore });
    if (libraryIcon) {
      iconEl.classList.remove('folder-default', 'folder-preview');
      applyIconModelToElement(iconEl, libraryIcon);
    } else {
      iconEl.classList.remove('folder-preview');
      iconEl.classList.add('folder-default');
      applyDefaultFolderIcon(iconEl);
    }
  }

  renderFolderPreview(iconEl, items) {
    iconEl.classList.remove('folder-default');
    iconEl.classList.add('folder-preview');
    clearIconElement(iconEl);

    const grid = document.createElement('div');
    grid.className = 'folder-preview-grid';

    for (const child of items.slice(0, 4)) {
      const cell = document.createElement('div');
      cell.className = 'folder-preview-cell';
      if (!child?.url) {
        cell.classList.add('is-subfolder');
        cell.innerHTML = iconSvg('folder', { className: 'app-icon' });
      } else {
        const localModel = resolveBookmarkIcon(child, { storage: BookmarkStore });
        const siteModel = localModel ? null : BookmarkStore.getSiteIcon?.(child.url) || null;
        const model = localModel || (siteModel
          ? { ...siteModel, background: BookmarkStore.getSiteIconBackground?.(child.id) }
          : null);
        if (model) {
          applyIconModelToElement(cell, model);
        } else {
          cell.classList.add('is-fallback');
          cell.innerHTML = iconSvg('bookmark', { className: 'app-icon' });
        }
      }
      grid.appendChild(cell);
    }

    iconEl.appendChild(grid);
  }

  /**
   * 本地字节也解不出来时保留标题、清除坏图，并把该地址降级为
   * 带退避的失败记录，避免每个新标签页重复下载同一份坏数据。
   */
  handleSiteIconDisplayError(iconData) {
    if (this.destroyed || iconData?.source !== 'site') return;
    // 迟到的旧图片错误不能影响当前显示的图标。
    if (this.siteIconModel?.value !== iconData.value) return;
    this.siteIconModel = null;
    const iconEl = this.element?.querySelector('.card-icon');
    if (iconEl) applyIconModelToElement(iconEl, null);
    this.setIconAvailable(false);
    if (this.siteIconRetried) return;
    this.siteIconRetried = true;
    BookmarkStore.markSiteIconDisplayFailure(this.data.url, iconData.value);
  }

  async resolveAutoSiteBackground(iconData) {
    const result = await analyzeIconBackground({ kind: iconData.type, value: iconData.value });
    if (!result.ok || this.destroyed || !this.element?.isConnected || this.siteIconModel?.value !== iconData.value) return;
    const background = { mode: 'auto', result: result.result, sourceValue: iconData.value, scale: getIconScale(BookmarkStore.getSiteIconBackground(this.data.id)) };
    BookmarkStore.setSiteIconBackground(this.data.id, background);
    this.updateIcon(iconData);
  }

  animateDelete() {
    if (this.destroyed) return Promise.resolve();
    if (this.deletePromise) return this.deletePromise;
    this.setInteractionPaused(true);
    this.deletePromise = new Promise((resolve) => {
      this.deleteResolve = resolve;
      this.element.classList.add('deleting');
      this.schedule(() => this.destroy(), this.motionDuration('--card-delete-duration', 200));
    });
    return this.deletePromise;
  }

  animateShake() {
    if (this.destroyed) return;
    this.element.classList.add('shake');
    this.schedule(() => {
      this.element.classList.remove('shake');
    }, this.motionDuration('--card-shake-duration', 280));
  }
}

export default BookmarkCard;
