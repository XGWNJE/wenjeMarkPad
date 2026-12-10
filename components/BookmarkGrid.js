/**
 * BookmarkGrid - 书签网格渲染与交互
 */
import EventBus from '../core/EventBus.js';
import BookmarkStore from '../core/BookmarkStore.js';
import Router from '../core/Router.js';
import BookmarkCard from './BookmarkCard.js';
import { getMoveDestination, getPreviewOrder } from '../core/DragOrder.js';
import GridDragController from './GridDragController.js';
import CardNavigation from './CardNavigation.js';
import { resolveBookmarkIcon } from '../core/icons/IconResolver.js';
import { t } from '../core/i18n.js';

class BookmarkGrid {
  constructor() {
    this.grid = document.getElementById('bookmark-grid');
    this.cards = new Map();
    this.selectedCards = new Set();
    this.isLoading = false;
    this.organizing = false;
    this.overlayMode = false;
    this.loadGeneration = 0;
    this.pendingMoves = new Map();
    this.pendingDeletes = new Set();
    this.moveQueue = Promise.resolve();
    this.dragController = new GridDragController(this);

    this.ready = this.init();
  }

  init() {
    const hasOverlay = () => Boolean(this.overlayMode);
    EventBus.on('grid:organize', (active) => {
      if (!active || !Router.isFolderOpen?.() || !hasOverlay()) this.setOrganizing(active);
    });
    EventBus.on('grid:refresh', () => this.refresh());
    // 监听导航：有悬浮文件夹层时主网格保持在根目录并在返回时刷新预览
    EventBus.on('navigate', async ({ id }) => {
      this.setOrganizing(false);
      if (hasOverlay()) {
        if (!Router.isFolderOpen?.()) await this.loadFolder(Router.getRootId());
        return;
      }
      await this.loadFolder(id);
    });

    // 监听书签变更
    EventBus.on('created', () => this.refresh());
    EventBus.on('removed', ({ id }) => {
      if (!this.pendingDeletes.has(id)) this.refresh();
    });
    EventBus.on('changed', () => this.refresh());
    EventBus.on('moved', (move) => {
      const pending = this.pendingMoves.get(move.id);
      if (pending && move.parentId === pending.parentId && move.oldParentId === pending.oldParentId) {
        pending.eventSeen = true;
        return; // 本次 API 完成后必定核对，包含没有 onMoved 的原地移动。
      }
      this.refresh();
    });
    EventBus.on('childrenReordered', () => this.refresh());

    // 监听卡片事件
    EventBus.on('card:openFolder', ({ id, title }) => {
      if (!hasOverlay()) Router.push(id, title);
    });

    EventBus.on('card:delete', ({ id, isFolder }) => {
      if (this.cards.has(id)) this.deleteCard(id, isFolder);
    });

    EventBus.on('card:rename', ({ id, title }) => {
      if (this.cards.has(id) || !hasOverlay()) {
        BookmarkStore.update(id, title).catch(err => {
          console.error('Rename failed:', err);
          this.dragController.showStatus(t('dragRenameFailed'));
        });
      }
    });

    EventBus.on('i18n:changed', () => {
      if (!this.isLoading) void this.refresh();
    });

    EventBus.on('icon:applied', ({ id, iconData }) => {
      const card = this.cards.get(id);
      if (card) {
        card.updateIcon(iconData);
      }
      this.refreshFolderPreviewsFor({ id });
    });

    EventBus.on('icons:styleChanged', () => {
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
      if (!url) return;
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
      if (selected) {
        this.selectedCards.add(id);
      } else {
        this.selectedCards.delete(id);
      }
      EventBus.emit('selection:changed');
    });

    EventBus.on('card:drop', (operation) => {
      if (!hasOverlay() || this.cards.has(operation.draggedId) || this.dragController.session?.external) {
        this.moveCard(operation);
      }
    });

    // 初始加载（根节点 ID 启动时已由 Router 解析）
    return this.loadFolder(Router.getRootId());
  }

  async loadFolder(folderId) {
    const generation = ++this.loadGeneration;
    this.isLoading = true;
    this.grid.inert = true;
    this.grid.setAttribute('aria-busy', 'true');
    const created = [];
    try {
      if (folderId !== Router.getRootId() && !await BookmarkStore.getNode(folderId)) {
        if (generation === this.loadGeneration) Router.goToIndex(0);
        return;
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
      await Promise.all(children.map(async child => {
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
      const changingFolder = this.currentFolderId !== undefined && this.currentFolderId !== folderId;
      CardNavigation.cancelFolderEntrance(this.grid);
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
      if (!children.length) this.renderState(t('bookmarkEmpty'));
      EventBus.emit('selection:changed');
      this.currentFolderId = folderId;
      this.dragController.animateLayout(previous);
      if (this.justPoppedFolderId) {
        const poppedCard = this.cards.get(this.justPoppedFolderId);
        this.justPoppedFolderId = null;
        if (poppedCard?.element) {
          poppedCard.element.classList.remove('folder-pop-in');
          void poppedCard.element.offsetWidth;
          poppedCard.element.classList.add('folder-pop-in');
          setTimeout(() => poppedCard.element?.classList.remove('folder-pop-in'), 420);
        }
      }
      if (changingFolder) CardNavigation.enterFolder(this.grid);
    } catch (err) {
      created.forEach(card => card.destroy());
      console.error('loadFolder failed:', err);
      if (generation === this.loadGeneration) {
        this.dragController.cancel();
        this.cards.forEach(card => card.destroy());
        this.cards.clear();
        this.clearSelection();
        this.currentFolderId = folderId;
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
    const targetId = this.overlayMode
      ? Router.getRootId()
      : Router.getCurrent()?.id;
    if (!targetId) return;

    await this.loadFolder(targetId);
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
        this.justPoppedFolderId = folder.id;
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
      if (action === 'into') this.justPoppedFolderId = destination.parentId;
      await this.pruneEmptyFolder(sourceParentId);
      await this.refresh();
      return true;
    } catch (err) {
      console.error('Move failed:', err);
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
      button.type = 'button'; button.className = 'btn btn-secondary'; button.textContent = t('retry');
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
        if (Router.getPath?.().length > 1) Router.pop();
        else if (rootId) Router.goToIndex(0);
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
      // 先确认写入成功；失败时卡片仍可操作。
      this.pendingDeletes.add(id);
      await BookmarkStore.remove(id, isFolder);
      await card.animateDelete();
      card.destroy();
      this.cards.delete(id);
      this.selectedCards.delete(id);
      await this.pruneEmptyFolder(parentId);
      await this.refresh();
      return true;
    } catch (err) {
      console.error('Delete failed:', err);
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
    this.selectedCards.forEach(id => {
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

export default BookmarkGrid;
