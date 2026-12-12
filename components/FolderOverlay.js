import EventBus from '../core/EventBus.js';
import BookmarkStore from '../core/BookmarkStore.js';
import Router from '../core/Router.js';
import { iconSvg } from '../core/IconLibrary.js';
import { showActionMenu } from '../core/ActionMenu.js';
import { closeMenus } from '../core/MenuInteraction.js';
import BookmarkCard from './BookmarkCard.js';
import GridDragController from './GridDragController.js';
import { getMoveDestination, getPreviewOrder } from '../core/DragOrder.js';
import { resolveBookmarkIcon } from '../core/icons/IconResolver.js';
import { t } from '../core/i18n.js';

function reducedMotion() {
  return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
}

/**
 * FolderOverlay - 居中悬浮毛玻璃文件夹展开层
 */
export default class FolderOverlay {
  constructor(rootGrid) {
    this.rootGrid = rootGrid;
    this.overlay = document.getElementById('folder-overlay');
    this.backdrop = document.getElementById('folder-overlay-backdrop');
    this.panel = document.getElementById('folder-overlay-panel');
    this.backBtn = document.getElementById('folder-overlay-back');
    this.breadcrumbEl = document.getElementById('folder-overlay-breadcrumb');
    this.titleBtn = document.getElementById('folder-overlay-title');
    this.titleInput = document.getElementById('folder-overlay-title-input');
    this.closeBtn = document.getElementById('folder-overlay-close');
    this.scrollEl = document.getElementById('folder-overlay-scroll');
    this.grid = document.getElementById('folder-overlay-grid');

    this.cards = new Map();
    this.selectedCards = new Set();
    this.organizing = false;
    this.isLoading = false;
    this.isOpen = false;
    this.currentFolderId = null;
    this.currentTitle = '';
    this.loadGeneration = 0;
    this.pendingMoves = new Map();
    this.pendingDeletes = new Set();
    this.moveQueue = Promise.resolve();
    this.originFolderId = null;
    this.originElement = null;
    this.lastDepth = 0;
    this.panelAnimation = null;
    this.dragOutState = null;
    this.editingTitle = false;

    this.dragController = new GridDragController(this);
    this.init();
  }

  init() {
    if (!this.overlay || !this.grid) return;
    if (this.rootGrid) this.rootGrid.overlayMode = true;

    this.backdrop?.addEventListener('click', () => Router.close());
    this.closeBtn?.addEventListener('click', () => Router.close());
    this.backBtn?.addEventListener('click', () => Router.back());

    this.titleBtn?.addEventListener('click', () => this.startTitleEdit());
    this.titleInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        this.commitTitleEdit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.cancelTitleEdit();
      }
    });
    this.titleInput?.addEventListener('blur', () => {
      if (this.editingTitle) this.commitTitleEdit();
    });

    if (typeof ResizeObserver !== 'undefined' && this.breadcrumbEl) {
      new ResizeObserver(() => {
        if (this.isOpen) this.renderBreadcrumb();
      }).observe(this.breadcrumbEl);
    }

    EventBus.on('card:openFolder', ({ id, title, sourceElement }) => {
      if (!Router.isFolderOpen()) {
        this.originFolderId = id;
        this.originElement = sourceElement || this.rootGrid?.cards.get(id)?.element || null;
      }
      Router.push(id, title);
    });

    EventBus.on('navigate', async (current) => {
      const folderPath = Router.getFolderPath();
      if (folderPath.length > 0 && current?.id) {
        const prevDepth = this.lastDepth;
        const nextDepth = folderPath.length;
        this.lastDepth = nextDepth;
        await this.openFolder(current, nextDepth - prevDepth);
      } else {
        this.lastDepth = 0;
        this.closeOverlay();
      }
    });

    EventBus.on('grid:organize', (active) => {
      if (!active || this.isOpen) this.setOrganizing(active);
    });

    EventBus.on('grid:refresh', () => {
      if (this.isOpen) this.refresh();
    });

    EventBus.on('created', () => { if (this.isOpen) this.refresh(); });
    EventBus.on('removed', ({ id }) => {
      if (this.isOpen && !this.pendingDeletes.has(id)) this.refresh();
    });
    EventBus.on('changed', ({ id, changeInfo } = {}) => {
      if (!this.isOpen) return;
      if (id === this.currentFolderId && changeInfo?.title) {
        this.currentTitle = changeInfo.title;
        Router.updateTitle(id, changeInfo.title);
        this.updateHeader();
      } else {
        this.refresh();
      }
    });
    EventBus.on('moved', (move) => {
      if (!this.isOpen) return;
      const pending = this.pendingMoves.get(move.id);
      if (pending && move.parentId === pending.parentId && move.oldParentId === pending.oldParentId) {
        pending.eventSeen = true;
        return;
      }
      this.refresh();
    });
    EventBus.on('childrenReordered', () => { if (this.isOpen) this.refresh(); });

    EventBus.on('card:delete', ({ id, isFolder }) => {
      if (this.isOpen && this.cards.has(id)) this.deleteCard(id, isFolder);
    });

    EventBus.on('card:rename', ({ id, title }) => {
      if (this.isOpen && (this.cards.has(id) || id === this.currentFolderId)) {
        BookmarkStore.update(id, title).catch((err) => {
          console.error('Rename failed:', err);
          this.dragController.showStatus(t('dragRenameFailed'));
        });
      }
    });

    EventBus.on('i18n:changed', () => {
      if (this.isOpen && !this.isLoading) {
        this.updateHeader();
        void this.refresh();
      }
    });

    EventBus.on('icon:applied', ({ id, iconData }) => {
      const card = this.cards.get(id);
      if (card) card.updateIcon(iconData);
      this.refreshFolderPreviewsFor({ id });
    });

    EventBus.on('icons:styleChanged', () => {
      if (!this.isOpen) return;
      for (const card of this.cards.values()) {
        if (card.isFolder) {
          card.updateIcon(null);
          continue;
        }
        const local = resolveBookmarkIcon(card.data, { storage: BookmarkStore });
        if (local) {
          card.updateIcon(local);
        } else if (card.data.url) {
          const siteIcon = BookmarkStore.getSiteIcon?.(card.data.url) ?? null;
          card.updateIcon(siteIcon);
          if (!siteIcon) card.resolveSiteIconWhenVisible?.();
        } else {
          card.updateIcon(null);
        }
      }
    });

    EventBus.on('siteIcon:backgroundApplied', ({ id }) => {
      const card = this.cards.get(id);
      if (card) {
        card.siteBackgroundPreview = null;
        if (card.isFolder) {
          card.updateIcon(null);
        } else {
          const local = resolveBookmarkIcon(card.data, { storage: BookmarkStore });
          const siteIcon = local ? null : (BookmarkStore.getSiteIcon?.(card.data.url) ?? null);
          card.updateIcon(local || siteIcon);
          if (!local && !siteIcon) card.resolveSiteIconWhenVisible?.();
        }
      }
      this.refreshFolderPreviewsFor({ id });
    });

    EventBus.on('siteIcon:backgroundPreview', ({ id, background }) => {
      const card = this.cards.get(id);
      if (!card || card.isFolder) return;
      if (background === null) {
        card.siteBackgroundPreview = null;
        if (resolveBookmarkIcon(card.data, { storage: BookmarkStore })) return;
        const siteIcon = card.siteIconModel || BookmarkStore.getSiteIcon?.(card.data.url);
        if (siteIcon) card.updateIcon(siteIcon);
        return;
      }
      const siteIcon = card.siteIconModel || BookmarkStore.getSiteIcon?.(card.data.url);
      if (!siteIcon) return;
      card.siteBackgroundPreview = background;
      card.updateIcon(siteIcon);
    });

    EventBus.on('siteIcon:updated', ({ url, model } = {}) => {
      if (!this.isOpen || !url) return;
      for (const card of this.cards.values()) {
        if (card.isFolder || !card.data?.url) continue;
        if (BookmarkStore.getSiteIconCacheKey?.(card.data.url) !== url) continue;
        if (resolveBookmarkIcon(card.data, { storage: BookmarkStore })) continue;
        if (model) {
          card.updateIcon(model);
        } else {
          card.siteIconModel = null;
          card.updateIcon(null);
          card.resolveSiteIconWhenVisible?.({ force: true });
        }
      }
      this.refreshFolderPreviewsFor({ url });
    });

    EventBus.on('card:select', ({ id, selected }) => {
      if (!this.cards.has(id)) return;
      if (selected) this.selectedCards.add(id);
      else this.selectedCards.delete(id);
      EventBus.emit('selection:changed');
    });

    EventBus.on('card:drop', (operation) => {
      if (this.isOpen && this.cards.has(operation.draggedId)) {
        this.moveCard(operation);
      }
    });

    this.bindDragOut();
  }

  bindDragOut() {
    const clearDragOutTimer = () => {
      if (this.dragOutState?.timer) {
        clearTimeout(this.dragOutState.timer);
        this.dragOutState.timer = null;
      }
      this.panel?.classList.remove('drag-leaving');
    };

    const restoreAfterCancelledDragOut = () => {
      clearDragOutTimer();
      if (!this.dragOutState) return;
      const wasHidden = this.dragOutState.handedOff;
      this.dragOutState = null;
      this.overlay.classList.remove('drag-out-hidden');
      if (wasHidden && this.isOpen) {
        document.body.classList.add('folder-overlay-open');
      }
    };

    EventBus.on('card:dragstart', ({ id, isFolder }) => {
      clearDragOutTimer();
      if (!this.isOpen || !this.cards.has(id)) {
        this.dragOutState = null;
        return;
      }
      this.dragOutState = { id, isFolder: Boolean(isFolder), timer: null, handedOff: false };
    });

    const handleDragMove = (event) => {
      const state = this.dragOutState;
      if (!state || state.handedOff || !this.isOpen) return;

      const panelRect = this.panel?.getBoundingClientRect();
      const insidePanel = panelRect &&
        event.clientX >= panelRect.left && event.clientX <= panelRect.right &&
        event.clientY >= panelRect.top && event.clientY <= panelRect.bottom;
      const inSideZone = Boolean(event.target?.closest?.('#drag-move-panel, #drag-delete-zone'));
      const w = window.innerWidth || 1280;
      const inEdgeTrigger = event.clientX <= w * 0.18 || event.clientX >= w * 0.82;

      if (insidePanel || inSideZone || inEdgeTrigger) {
        clearDragOutTimer();
        return;
      }

      if (!state.timer) {
        this.panel?.classList.add('drag-leaving');
        state.timer = setTimeout(() => {
          if (this.dragOutState !== state || state.handedOff || !this.isOpen) return;
          state.timer = null;
          state.handedOff = true;
          this.panel?.classList.remove('drag-leaving');
          const ghost = this.dragController.detachGhost?.();
          this.dragController.finish(true, { emitSessionEnd: false });
          this.overlay.classList.add('drag-out-hidden');
          document.body.classList.remove('folder-overlay-open');
          this.rootGrid?.dragController?.beginExternal?.(state.id, state.isFolder, { ghost, pointerDriven: true });
        }, 250);
      }
    };

    EventBus.on('card:dragmove', handleDragMove);
    document.addEventListener('dragover', handleDragMove, true);

    EventBus.on('drag:externalDropped', () => {
      clearDragOutTimer();
      this.dragOutState = null;
      this.overlay.classList.remove('drag-out-hidden');
      Router.close();
    });

    EventBus.on('card:dragend', restoreAfterCancelledDragOut);
    document.addEventListener('dragend', restoreAfterCancelledDragOut, true);
  }

  async openFolder({ id, title }, direction = 0) {
    const wasOpen = this.isOpen;
    this.cancelTitleEdit();
    this.setOrganizing(false);
    this.isOpen = true;
    this.currentFolderId = id;
    this.currentTitle = title || t('folderLabel');

    this.panelAnimation?.cancel();
    this.overlay.classList.remove('hidden', 'drag-out-hidden');
    this.overlay.inert = false;
    this.overlay.setAttribute('aria-hidden', 'false');
    document.body.classList.add('folder-overlay-open');

    this.updateHeader();
    await this.loadFolder(id);

    if (!wasOpen) {
      this.animateOpen();
      this.focusPanel();
    } else if (direction !== 0) {
      this.animateStep(direction);
    }
  }

  closeOverlay() {
    if (!this.isOpen) return;
    this.cancelTitleEdit();
    this.setOrganizing(false);
    this.isOpen = false;
    this.dragController.cancel();
    this.overlay.classList.remove('drag-out-hidden');

    const finishClose = () => {
      if (this.isOpen) return;
      this.overlay.classList.add('hidden');
      this.overlay.inert = true;
      this.overlay.setAttribute('aria-hidden', 'true');
      document.body.classList.remove('folder-overlay-open');
      this.destroyCards();
      this.currentFolderId = null;

      const returnEl = this.originFolderId
        ? this.rootGrid?.cards.get(this.originFolderId)?.element || this.originElement
        : this.originElement;
      if (returnEl?.isConnected && !returnEl.closest?.('[inert], [hidden], .hidden')) {
        returnEl.focus?.();
      }
      this.originFolderId = null;
      this.originElement = null;
      this.rootGrid?.refresh?.();
    };

    const targetRect = this.getOriginRect();
    if (!reducedMotion() && this.panel?.animate && targetRect) {
      const panelRect = this.panel.getBoundingClientRect();
      if (panelRect.width > 0 && panelRect.height > 0) {
        const dx = (targetRect.left + targetRect.width / 2) - (panelRect.left + panelRect.width / 2);
        const dy = (targetRect.top + targetRect.height / 2) - (panelRect.top + panelRect.height / 2);
        const sx = Math.max(0.18, Math.min(0.6, targetRect.width / panelRect.width));
        const sy = Math.max(0.18, Math.min(0.6, targetRect.height / panelRect.height));
        this.panelAnimation?.cancel();
        this.panelAnimation = this.panel.animate([
          { transform: 'translate(0, 0) scale(1)', opacity: 1 },
          { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0 }
        ], { duration: 210, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'forwards' });
        this.panelAnimation.finished.catch(() => {}).then(() => {
          this.panelAnimation?.cancel();
          this.panelAnimation = null;
          finishClose();
        });
        return;
      }
    }
    finishClose();
  }

  getOriginRect() {
    const el = this.originFolderId
      ? this.rootGrid?.cards.get(this.originFolderId)?.element || this.originElement
      : this.originElement;
    if (!el?.isConnected) return null;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 ? rect : null;
  }

  animateOpen() {
    if (reducedMotion() || !this.panel?.animate) return;
    const originRect = this.getOriginRect();
    const panelRect = this.panel.getBoundingClientRect();
    if (!panelRect.width || !panelRect.height) return;
    this.panelAnimation?.cancel();
    if (originRect) {
      const dx = (originRect.left + originRect.width / 2) - (panelRect.left + panelRect.width / 2);
      const dy = (originRect.top + originRect.height / 2) - (panelRect.top + panelRect.height / 2);
      const sx = Math.max(0.18, Math.min(0.6, originRect.width / panelRect.width));
      const sy = Math.max(0.18, Math.min(0.6, originRect.height / panelRect.height));
      this.panelAnimation = this.panel.animate([
        { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0.45 },
        { transform: 'translate(0, 0) scale(1)', opacity: 1 }
      ], { duration: 260, easing: 'cubic-bezier(0.22, 1.12, 0.36, 1)' });
    } else {
      this.panelAnimation = this.panel.animate([
        { transform: 'scale(0.94)', opacity: 0 },
        { transform: 'scale(1)', opacity: 1 }
      ], { duration: 220, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
    }
    this.panelAnimation.finished.catch(() => {}).then(() => {
      this.panelAnimation = null;
    });
  }

  animateStep(direction) {
    if (reducedMotion() || !this.grid?.animate) return;
    const offset = direction > 0 ? 18 : -18;
    this.grid.animate([
      { opacity: 0, transform: `translateX(${offset}px)` },
      { opacity: 1, transform: 'translateX(0)' }
    ], { duration: 180, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
  }

  focusPanel() {
    const firstCard = this.grid?.querySelector('.bookmark-card');
    (firstCard || this.closeBtn)?.focus?.();
  }

  updateHeader() {
    const folderPath = Router.getFolderPath();
    const isNested = folderPath.length > 1;
    if (this.backBtn) this.backBtn.hidden = !isNested;
    if (this.breadcrumbEl) {
      this.breadcrumbEl.hidden = !isNested;
      if (isNested) this.renderBreadcrumb();
      else this.breadcrumbEl.replaceChildren();
    }
    if (this.titleBtn && !this.editingTitle) {
      this.titleBtn.textContent = this.currentTitle || t('folderLabel');
    }
  }

  renderBreadcrumb() {
    if (!this.breadcrumbEl) return;
    const folderPath = Router.getFolderPath();
    if (folderPath.length <= 1) {
      this.breadcrumbEl.replaceChildren();
      return;
    }
    // 面包屑只展示上级路径，当前文件夹名称已在居中标题处展示
    const ancestors = folderPath.slice(0, -1);
    this.breadcrumbEl.replaceChildren();
    const available = this.breadcrumbEl.clientWidth || 180;
    if (ancestors.length > 1 && available < ancestors.length * 76) {
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'folder-overlay-crumb-more';
      more.innerHTML = iconSvg('ellipsis');
      more.setAttribute('aria-label', t('parentFolder'));
      more.setAttribute('aria-haspopup', 'menu');
      more.setAttribute('aria-expanded', 'false');
      more.onclick = () => showActionMenu(
        more,
        ancestors.map((item, index) => ({
          icon: 'folder',
          label: item.title,
          action: () => Router.goToIndex(index + 1)
        })),
        t('parentDirectory')
      );
      this.breadcrumbEl.appendChild(more);
      return;
    }
    ancestors.forEach((item, index) => {
      if (index > 0) {
        const sep = document.createElement('span');
        sep.className = 'folder-overlay-crumb-sep';
        sep.innerHTML = iconSvg('chevron-right');
        this.breadcrumbEl.appendChild(sep);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'folder-overlay-crumb';
      btn.textContent = item.title;
      btn.title = item.title;
      btn.onclick = () => Router.goToIndex(index + 1);
      this.breadcrumbEl.appendChild(btn);
    });
  }

  startTitleEdit() {
    if (!this.isOpen || !this.titleBtn || !this.titleInput || this.editingTitle) return;
    if (BookmarkStore.isMcpEditing?.() || (typeof document !== 'undefined' && document.body?.classList?.contains('mcp-editing-locked'))) return;
    closeMenus();
    this.editingTitle = true;
    this.titleBtn.hidden = true;
    this.titleInput.hidden = false;
    this.titleInput.value = this.currentTitle || '';
    this.titleInput.focus();
    this.titleInput.select();
  }

  cancelTitleEdit() {
    if (!this.editingTitle) return;
    this.editingTitle = false;
    if (this.titleInput) {
      this.titleInput.hidden = true;
      this.titleInput.value = this.currentTitle || '';
    }
    if (this.titleBtn) {
      this.titleBtn.hidden = false;
      this.titleBtn.textContent = this.currentTitle || t('folderLabel');
      this.titleBtn.focus?.();
    }
  }

  async commitTitleEdit() {
    if (!this.editingTitle || !this.titleInput) return;
    const nextTitle = this.titleInput.value.trim();
    const prevTitle = this.currentTitle;
    const folderId = this.currentFolderId;
    this.editingTitle = false;
    this.titleInput.hidden = true;
    if (this.titleBtn) this.titleBtn.hidden = false;

    if (!nextTitle || nextTitle === prevTitle || !folderId) {
      if (this.titleBtn) this.titleBtn.textContent = prevTitle || t('folderLabel');
      return;
    }

    this.currentTitle = nextTitle;
    if (this.titleBtn) this.titleBtn.textContent = nextTitle;
    Router.updateTitle(folderId, nextTitle);

    try {
      await BookmarkStore.update(folderId, nextTitle);
      this.rootGrid?.refresh?.();
    } catch (err) {
      console.error('Folder title rename failed:', err);
      this.currentTitle = prevTitle;
      if (this.titleBtn) this.titleBtn.textContent = prevTitle || t('folderLabel');
      Router.updateTitle(folderId, prevTitle);
      this.dragController.showStatus(t('dragRenameFailed'));
    }
  }

  destroyCards() {
    this.cards.forEach(card => card.destroy());
    this.cards.clear();
    this.selectedCards.clear();
    this.stateElement?.remove();
    this.stateElement = null;
    this.grid?.replaceChildren();
  }

  async loadFolder(folderId) {
    const generation = ++this.loadGeneration;
    this.isLoading = true;
    this.grid.inert = true;
    this.grid.setAttribute('aria-busy', 'true');
    const created = [];
    try {
      const node = await BookmarkStore.getNode(folderId);
      if (!node) {
        if (generation === this.loadGeneration) Router.back();
        return;
      }
      if (node.title && node.title !== this.currentTitle) {
        this.currentTitle = node.title;
        Router.updateTitle(folderId, node.title);
        this.updateHeader();
      }
      if (generation !== this.loadGeneration) return;
      const children = await BookmarkStore.getChildren(folderId);
      const hasFolder = children.some(child => !child.url);
      const [folderChildCounts, folderPreviewMap] = hasFolder
        ? await Promise.all([
            BookmarkStore.getFolderChildCountMap(),
            BookmarkStore.getFolderPreviewMap?.(4) ?? Promise.resolve(new Map())
          ])
        : [new Map(), new Map()];
      if (generation !== this.loadGeneration) return;
      const nextCards = new Map();
      await Promise.all(children.map(async (child) => {
        const childCount = folderChildCounts.get(child.id);
        const previewItems = folderPreviewMap.get(child.id) || [];
        let card = this.cards.get(child.id);
        if (card) {
          await card.update({ ...child, childCount, previewItems });
        } else {
          card = new BookmarkCard(child, this.grid, { childCount, previewItems });
          created.push(card);
          await card.render();
        }
        nextCards.set(child.id, card);
      }));
      if (generation !== this.loadGeneration) {
        created.forEach(card => card.destroy());
        return;
      }
      this.stateElement?.remove();
      this.dragController.cancel();
      const previous = this.dragController.capturePositions();
      this.cards.forEach((card, id) => {
        if (!nextCards.has(id)) {
          card.destroy();
          this.selectedCards.delete(id);
        }
      });
      this.cards = new Map(children.map(child => [child.id, nextCards.get(child.id)]));
      for (let index = 0; index < children.length; index++) {
        const card = this.cards.get(children[index].id);
        if (this.grid.children[index] !== card.element) {
          this.grid.insertBefore(card.element, this.grid.children[index] || null);
        }
        card.setOrganizing?.(this.organizing);
        card.resolveSiteIconWhenVisible();
      }
      const cols = Math.min(6, Math.max(3, children.length || 3));
      this.panel?.style.setProperty('--folder-panel-cols', String(cols));
      if (!children.length) this.renderState(t('folderEmpty'));
      EventBus.emit('selection:changed');
      this.currentFolderId = folderId;
      this.dragController.animateLayout(previous);
    } catch (err) {
      created.forEach(card => card.destroy());
      console.error('FolderOverlay loadFolder failed:', err);
      if (generation === this.loadGeneration) {
        this.dragController.cancel();
        this.destroyCards();
        this.renderState(t('bookmarkLoadError'), true);
      }
    } finally {
      if (generation === this.loadGeneration) {
        this.isLoading = false;
        this.grid.inert = false;
        this.grid.setAttribute('aria-busy', 'false');
      }
    }
  }

  refreshFolderPreviewsFor({ id, url } = {}) {
    for (const card of this.cards.values()) {
      if (!card.isFolder || card.hasManualCustomIcon?.() || !card.previewItems?.length) continue;
      const hitById = id && card.previewItems.some(item => item?.id === id);
      const hitByUrl = url && card.previewItems.some(
        item => item?.url && BookmarkStore.getSiteIconCacheKey?.(item.url) === url
      );
      if (hitById || hitByUrl) {
        card.updateIcon(null);
      }
    }
  }

  async refresh() {
    if (!this.isOpen || !this.currentFolderId) return;
    await this.loadFolder(this.currentFolderId);
  }

  moveCard(operation) {
    const task = this.moveQueue.then(() => this.performMove(operation));
    this.moveQueue = task.catch(() => {});
    return task;
  }

  async performMove({ draggedId, targetId, action, position }) {
    if (draggedId === targetId) return false;
    action = action === 'reorder' ? position : action;
    const previousFolderId = this.currentFolderId;
    const previousOrder = [...this.cards.keys()];
    try {
      const nodes = typeof BookmarkStore.get === 'function'
        ? await BookmarkStore.get([draggedId, targetId])
        : await chrome.bookmarks.get([draggedId, targetId]);
      const source = nodes.find(node => node.id === draggedId);
      const target = nodes.find(node => node.id === targetId);
      if (action === 'createFolder') {
        if (!source?.url || !target?.url) return false;
        const sourceParentId = source.parentId;
        const folder = await BookmarkStore.create(target.parentId, t('newFolderDefaultName'));
        if (target.index !== undefined) {
          await BookmarkStore.move(folder.id, target.parentId, target.index);
        }
        await BookmarkStore.move(target.id, folder.id);
        await BookmarkStore.move(source.id, folder.id);
        await this.pruneEmptyFolder(sourceParentId);
        await this.refresh();
        return true;
      }
      const destination = getMoveDestination(source, target, action);
      if (destination.noOp) return false;
      const sourceParentId = source.parentId;
      this.pendingMoves.set(draggedId, { ...destination, oldParentId: source.parentId });
      if (action !== 'into') this.applyOptimisticReorder(draggedId, targetId, action);
      await BookmarkStore.move(draggedId, destination.parentId, destination.index);
      await this.pruneEmptyFolder(sourceParentId);
      await this.refresh();
      return true;
    } catch (err) {
      console.error('FolderOverlay Move failed:', err);
      if (previousFolderId === this.currentFolderId) this.applyOrder(previousOrder);
      this.dragController.showStatus(t(action === 'createFolder' ? 'dragCreateFolderFailed' : 'dragMoveFailed'));
      await this.refresh();
      return false;
    } finally {
      this.pendingMoves.delete(draggedId);
    }
  }

  renderState(message, retry = false) {
    this.stateElement?.remove();
    const state = document.createElement('div');
    state.className = 'grid-state';
    state.setAttribute('role', 'status');
    const title = document.createElement('h2');
    title.textContent = message;
    state.appendChild(title);
    if (retry) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-secondary';
      button.textContent = t('retry');
      button.addEventListener('click', () => this.refresh());
      state.appendChild(button);
    }
    this.stateElement = state;
    this.grid.appendChild(state);
  }

  setOrganizing(active) {
    if (active && !this.organizing && !this.dragController.session && !this.dragController.saving) {
      this.dragController.clearMotion();
      this.cards.forEach(card => card.setInteractionPaused?.(false));
    }
    this.organizing = Boolean(active);
    if (!active) this.clearSelection();
    this.cards.forEach(card => card.setOrganizing?.(this.organizing));
    EventBus.emit('selection:changed');
  }

  async pruneEmptyFolder(folderId) {
    const rootId = Router.getRootId?.();
    if (!folderId || folderId === rootId || folderId === '0' || folderId === '1' || folderId === '2') return false;
    try {
      const children = await BookmarkStore.getChildren(folderId);
      if (children.length > 0) return false;
      this.pendingDeletes.add(folderId);
      await BookmarkStore.remove(folderId, true);
      if (this.currentFolderId === folderId) {
        Router.back();
      }
      return true;
    } catch {
      return false;
    } finally {
      this.pendingDeletes.delete(folderId);
    }
  }

  async deleteCard(id, isFolder) {
    const card = this.cards.get(id);
    if (!card) return false;

    const parentId = card.data?.parentId || this.currentFolderId;
    try {
      this.pendingDeletes.add(id);
      await BookmarkStore.remove(id, isFolder);
      await card.animateDelete();
      card.destroy();
      this.cards.delete(id);
      this.selectedCards.delete(id);
      const pruned = await this.pruneEmptyFolder(parentId);
      if (!pruned) await this.refresh();
      return true;
    } catch (err) {
      console.error('FolderOverlay Delete failed:', err);
      await this.refresh();
      return false;
    } finally {
      this.pendingDeletes.delete(id);
    }
  }

  applyOptimisticReorder(draggedId, targetId, position) {
    const dragged = this.cards.get(draggedId)?.element;
    const target = this.cards.get(targetId)?.element;
    if (!dragged || !target || dragged === target) return;
    const previous = this.dragController.capturePositions();
    const ids = getPreviewOrder([...this.cards.keys()], draggedId, targetId, position);
    this.applyOrder(ids, previous);
  }

  applyOrder(ids, previous = this.dragController.capturePositions()) {
    const existing = ids.filter(id => this.cards.has(id));
    this.cards.forEach((_card, id) => { if (!existing.includes(id)) existing.push(id); });
    this.cards = new Map(existing.map(id => [id, this.cards.get(id)]));
    existing.forEach((id, index) => {
      const element = this.cards.get(id).element;
      if (this.grid.children[index] !== element) this.grid.insertBefore(element, this.grid.children[index] || null);
    });
    this.dragController.animateLayout(previous);
  }

  clearSelection() {
    this.selectedCards.forEach((id) => {
      const card = this.cards.get(id);
      if (card) {
        card.setSelected ? card.setSelected(false) : (card.selected = false);
        card.element.classList.remove('selected');
      }
    });
    this.selectedCards.clear();
    EventBus.emit('selection:changed');
  }

  selectAll() {
    this.setOrganizing(true);
    this.cards.forEach((card, id) => {
      card.setSelected ? card.setSelected(true) : (card.selected = true);
      card.element.classList.add('selected');
      this.selectedCards.add(id);
    });
    EventBus.emit('selection:changed');
  }

  deleteSelected() {
    EventBus.emit('selection:delete');
  }
}
