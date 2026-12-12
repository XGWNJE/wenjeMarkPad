import EventBus from '../core/EventBus.js';
import { getCentralHoldOrder, getExternalPreviewOrder, getPreviewOrder, hitTestSlots } from '../core/DragOrder.js';
import { DEFAULT_SPRING, stepSpring2D } from '../core/SpringPhysics.js';
import DragFloatingCard from './DragFloatingCard.js';
import { t } from '../core/i18n.js';

function getSurfaceBox(cardElement, cardRect) {
  const surface = cardElement?.querySelector?.('.card-surface');
  if (surface && typeof surface.getBoundingClientRect === 'function') {
    const sRect = surface.getBoundingClientRect();
    if (sRect.width > 0 && sRect.height > 0) {
      return {
        dx: sRect.left - cardRect.left,
        dy: sRect.top - cardRect.top,
        width: sRect.width,
        height: sRect.height
      };
    }
  }
  return { dx: 0, dy: 0, width: cardRect.width, height: cardRect.height };
}

function getSlotSurfaceRect(slot) {
  if (!slot) return null;
  const { rect, surfaceBox } = slot;
  if (!surfaceBox) return rect;
  return {
    left: rect.left + surfaceBox.dx,
    top: rect.top + surfaceBox.dy,
    width: surfaceBox.width,
    height: surfaceBox.height
  };
}

function isPointInRect(rect, x, y) {
  return Boolean(rect) && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

/** 单次拖拽：Pointer Events 驱动、真实悬浮卡片、物理弹簧补位与 Remotion 占位框。 */
export default class GridDragController {
  constructor(owner) {
    this.owner = owner;
    this.grid = owner.grid;
    this.animations = new Map();
    this.saving = false;
    this.ghost = null;
    this.returningCard = null;
    this.springRaf = null;
    this.springLastTime = 0;

    EventBus.on('card:dragstart', (payload) => this.begin(payload.id, payload));
    EventBus.on('card:dragmove', (payload) => this.handlePointerMove(payload));
    EventBus.on('card:dragdrop', (payload) => this.handleDrop(payload));
    EventBus.on('card:dragend', () => this.cancel());

    // 保留原生 drag 事件适配层，兼容测试沙箱与外部文件拖入边界。
    document.addEventListener('dragover', event => this.onDragOver(event), true);
    document.addEventListener('drop', event => this.onDrop(event), true);
    document.addEventListener('dragend', () => this.cancel(), true);
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') this.cancel();
    }, true);
    window.addEventListener('blur', () => this.cancel(true));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.cancel(true);
    });
    window.addEventListener('resize', () => this.cancel(true));
    document.addEventListener('scroll', () => {
      if (!this.session || !this.lastPointer) return;
      this.syncSessionState(this.lastPointer);
      this.schedulePreview();
    }, true);
  }

  duration() {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return 0;
    const token = getComputedStyle(this.grid).getPropertyValue('--card-motion-duration').trim();
    const value = parseFloat(token);
    return Number.isFinite(value) ? value * (token.endsWith('ms') ? 1 : 1000) : 180;
  }

  capturePositions() {
    const positions = new Map([...this.owner.cards].map(([id, card]) => [id, card.element.getBoundingClientRect()]));
    if (this.dropPosition) {
      positions.set(this.dropPosition.id, this.dropPosition.rect);
      this.dropPosition = null;
    }
    return positions;
  }

  stopSpringLoop() {
    if (this.springRaf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.springRaf);
    }
    this.springRaf = null;
    this.springLastTime = 0;
  }

  clearMotion() {
    this.stopSpringLoop();
    this.animations.forEach(animation => animation.cancel());
    this.animations.clear();
    this.owner.cards.forEach(card => {
      card.element.style.transition = '';
      card.element.style.transform = '';
      if (!this.settlingCards?.has(card.element)) {
        card.element.classList.remove('drag-saving-source', 'drag-returning-source');
      }
    });
  }

  clearReturningSource() {
    if (this.returningCard?.element) {
      this.returningCard.element.classList.remove('drag-returning-source');
    }
    this.returningCard = null;
  }

  animateLayout(previous) {
    this.clearMotion();
    const duration = this.duration();
    const easing = getComputedStyle(this.grid).getPropertyValue('--card-motion-ease').trim() || 'cubic-bezier(0.2, 0, 0, 1)';
    // 所有布局读取完成后再写动画，避免每张卡片轮流触发布局。
    const next = this.capturePositions();
    this.owner.cards.forEach((card, id) => {
      const before = previous.get(id);
      const after = next.get(id);
      const dx = before ? before.left - after.left : 0;
      const dy = before ? before.top - after.top : 0;
      if (!duration || (!dx && !dy) || !card.element.animate) {
        card.setInteractionPaused(Boolean(this.session || this.saving));
        return;
      }
      card.setInteractionPaused(true);
      const animation = card.element.animate([
        { transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }
      ], { duration, easing });
      this.animations.set(id, animation);
      animation.finished.catch(() => {}).then(() => {
        if (this.animations.get(id) !== animation) return;
        this.animations.delete(id);
        card.setInteractionPaused(Boolean(this.session || this.saving));
      });
    });
  }

  createGhost(sourceElement, meta = {}) {
    if (typeof DragFloatingCard !== 'function' || !sourceElement?.cloneNode) return null;
    return new DragFloatingCard(sourceElement, {
      clientX: meta.clientX,
      clientY: meta.clientY,
      reducedMotion: this.duration() === 0,
      doc: typeof document !== 'undefined' ? document : null
    });
  }

  detachGhost() {
    const ghost = this.ghost;
    this.ghost = null;
    return ghost;
  }

  setBodyDragging(active) {
    if (typeof document !== 'undefined' && document.body?.classList) {
      document.body.classList.toggle('is-card-dragging', Boolean(active));
    }
  }

  begin(id, meta = {}) {
    if (!this.owner.cards.has(id)) return;
    this.cancel(true);
    if (this.saving || this.owner.isLoading) {
      this.owner.cards.get(id)?.element.classList.remove('is-dragging');
      return;
    }
    this.clearMotion();
    this.clearReturningSource();
    const rect = this.grid.getBoundingClientRect();
    const slots = [...this.owner.cards].map(([slotId, card]) => {
      const cardRect = card.element.getBoundingClientRect();
      return {
        id: slotId,
        isFolder: card.isFolder,
        rect: cardRect,
        surfaceBox: getSurfaceBox(card.element, cardRect)
      };
    });
    const sourceEl = meta.sourceElement || this.owner.cards.get(id)?.element;
    this.ghost = this.createGhost(sourceEl, meta);
    this.session = {
      id,
      isFolder: Boolean(this.owner.cards.get(id)?.isFolder),
      external: false,
      pointerDriven: Boolean(meta.pointerDriven),
      slots,
      ids: slots.map(slot => slot.id),
      gridLeft: rect.left,
      gridTop: rect.top,
      candidate: null,
      zoneState: 'pickup',
      springs: new Map(),
      sideDropped: false
    };
    this.owner.cards.forEach(card => card.setInteractionPaused(true));
    this.grid.classList.add('drag-active');
    this.setBodyDragging(true);
  }

  /** 接管从悬浮文件夹拖出的外部卡片拖拽会话。 */
  beginExternal(id, isFolder = false, meta = {}) {
    this.cancel(true);
    if (this.saving || this.owner.isLoading) {
      meta.ghost?.destroy?.();
      return;
    }
    this.clearMotion();
    this.clearReturningSource();
    const rect = this.grid.getBoundingClientRect();
    const slots = [...this.owner.cards].map(([slotId, card]) => {
      const cardRect = card.element.getBoundingClientRect();
      return {
        id: slotId,
        isFolder: card.isFolder,
        rect: cardRect,
        surfaceBox: getSurfaceBox(card.element, cardRect)
      };
    });
    if (meta.ghost) {
      this.ghost = meta.ghost;
    } else if (meta.sourceElement) {
      this.ghost = this.createGhost(meta.sourceElement, meta);
    }
    this.session = {
      id,
      isFolder: Boolean(isFolder),
      external: true,
      pointerDriven: Boolean(meta.pointerDriven ?? true),
      slots,
      ids: slots.map(slot => slot.id),
      gridLeft: rect.left,
      gridTop: rect.top,
      candidate: null,
      zoneState: 'outside',
      springs: new Map(),
      sideDropped: false
    };
    this.owner.cards.forEach(card => card.setInteractionPaused(true));
    this.grid.classList.add('drag-active');
    this.setBodyDragging(true);
  }

  getSideZone(event) {
    const target = event?.target;
    if (target?.closest?.('#drag-delete-zone')) return 'delete';
    if (target?.closest?.('#drag-move-panel')) return 'move';
    return null;
  }

  isSideTarget(event) {
    return Boolean(this.getSideZone(event));
  }

  currentSlots() {
    const rect = this.grid.getBoundingClientRect();
    const dx = rect.left - this.session.gridLeft;
    const dy = rect.top - this.session.gridTop;
    return this.session.slots.map(slot => ({
      ...slot,
      rect: {
        left: slot.rect.left + dx,
        right: slot.rect.right + dx,
        top: slot.rect.top + dy,
        bottom: slot.rect.bottom + dy,
        width: slot.rect.width,
        height: slot.rect.height
      }
    }));
  }

  candidateAt(event) {
    if (!this.session?.slots.length) return null;
    const rect = this.grid.getBoundingClientRect();
    if (this.isSideTarget(event) || event.clientX < rect.left - 24 || event.clientX > rect.right + 24 ||
        event.clientY < rect.top - 24 || event.clientY > rect.bottom + 24) return null;
    if (event.target?.closest?.('.grid-create-card')) {
      const lastId = this.session.ids[this.session.ids.length - 1];
      return lastId === this.session.id ? null : { targetId: lastId, action: 'after', central: false };
    }
    return hitTestSlots(this.currentSlots(), this.session.id, event.clientX, event.clientY, this.session.isFolder);
  }

  resolveZoneState(event, candidate) {
    const sideZone = this.getSideZone(event);
    if (sideZone === 'delete') return 'side-delete';
    if (sideZone === 'move') return 'side-move';
    if (candidate) {
      if (candidate.action === 'into' || candidate.action === 'createFolder') return 'central-ready';
      if (candidate.central) return 'central-pending';
      return 'reorder';
    }
    if (!this.session.external) {
      const sourceSlot = this.currentSlots().find(slot => slot.id === this.session.id);
      if (sourceSlot && isPointInRect(sourceSlot.rect, event.clientX, event.clientY)) {
        return 'pickup';
      }
    }
    return 'outside';
  }

  syncGhostMode(zoneState) {
    if (!this.ghost) return;
    if (zoneState === 'central-ready') this.ghost.setMode('absorb');
    else if (zoneState === 'central-pending') this.ghost.setMode('pending');
    else if (zoneState === 'side-delete') this.ghost.setMode('delete');
    else if (zoneState === 'side-move') this.ghost.setMode('move');
    else this.ghost.setMode('normal');
  }

  handlePointerMove(event) {
    if (!this.session) return;
    this.ghost?.moveTo(event.clientX, event.clientY);
    const candidate = this.candidateAt(event);
    this.lastPointer = { clientX: event.clientX, clientY: event.clientY, target: event.target };
    this.syncSessionState(this.lastPointer, candidate);
    return candidate;
  }

  onDragOver(event) {
    if (!this.session) return;
    const candidate = this.handlePointerMove(event);
    if (candidate || this.grid.contains(event.target) || (this.session.external && !this.isSideTarget(event))) {
      event.preventDefault?.();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    }
  }

  syncSessionState(pointer, candidate = this.candidateAt(pointer)) {
    const session = this.session;
    if (!session) return;
    const nextZone = this.resolveZoneState(pointer, candidate);
    const key = candidate ? `${candidate.targetId}:${candidate.central ? 'central' : candidate.action}` : '';
    const candidateChanged = session.key !== key;
    const zoneChanged = session.zoneState !== nextZone;
    if (!candidateChanged && !zoneChanged) return;

    if (candidateChanged) {
      session.key = key;
      clearTimeout(this.dwellTimer);
      this.clearFolderState();
      session.candidate = candidate;
      if (candidate?.central) {
        const card = this.owner.cards.get(candidate.targetId);
        const isFolder = Boolean(card?.isFolder);
        const pendingText = t(isFolder ? 'dragDropToMovePending' : 'dragDropToMergePending');
        const readyText = t(isFolder ? 'dragDropToMoveReady' : 'dragDropToMergeReady');
        const readyAction = isFolder ? 'into' : 'createFolder';
        card.element.classList.add('drop-pending');
        this.setLabel(card.element.getBoundingClientRect(), pendingText);
        this.dwellTimer = setTimeout(() => {
          if (this.session !== session || session.key !== key) return;
          session.candidate = { ...candidate, action: readyAction };
          session.zoneState = 'central-ready';
          this.syncGhostMode('central-ready');
          card.element.classList.remove('drop-pending');
          card.element.classList.add('drop-into');
          this.setLabel(card.element.getBoundingClientRect(), readyText);
          this.schedulePreview();
        }, 180);
      } else {
        this.label?.remove();
      }
    }

    session.zoneState = this.resolveZoneState(pointer, session.candidate);
    this.syncGhostMode(session.zoneState);
    this.schedulePreview();
  }

  updateCandidate(candidate) {
    this.syncSessionState(this.lastPointer || { clientX: 0, clientY: 0, target: this.grid }, candidate);
  }

  schedulePreview() {
    if (this.previewFrame) return;
    this.previewFrame = requestAnimationFrame(() => {
      this.previewFrame = null;
      this.preview();
    });
  }

  ensureSpringLoop() {
    if (this.springRaf !== null || typeof requestAnimationFrame !== 'function') return;
    this.springLastTime = 0;
    const tick = (now) => {
      this.springRaf = null;
      const session = this.session;
      if (!session) return;

      const timestamp = Number.isFinite(now) ? now : Date.now();
      const dt = this.springLastTime ? Math.max(0.004, Math.min(0.05, (timestamp - this.springLastTime) / 1000)) : 0.016;
      this.springLastTime = timestamp;

      let anyActive = false;
      const stepFn = typeof stepSpring2D === 'function' ? stepSpring2D : null;
      const springConfig = typeof DEFAULT_SPRING === 'object' ? DEFAULT_SPRING : { damping: 18, stiffness: 170, mass: 0.9 };

      session.springs.forEach((springState, cardId) => {
        const card = this.owner.cards.get(cardId);
        if (!card) return;
        const next = stepFn
          ? stepFn(springState, springState.targetX, springState.targetY, dt, springConfig)
          : { x: springState.targetX, y: springState.targetY, vx: 0, vy: 0, settled: true };
        springState.x = next.x;
        springState.y = next.y;
        springState.vx = next.vx;
        springState.vy = next.vy;
        card.element.style.transition = 'none';
        card.element.style.transform = `translate3d(${next.x.toFixed(2)}px, ${next.y.toFixed(2)}px, 0)`;
        if (!next.settled) anyActive = true;
      });

      if (anyActive) {
        this.springRaf = requestAnimationFrame(tick);
      } else {
        this.springLastTime = 0;
      }
    };
    this.springRaf = requestAnimationFrame(tick);
  }

  preview() {
    if (!this.session) return;
    const { ids, id, candidate } = this.session;
    if (!candidate && !this.session.previewed) return;
    this.session.previewed = true;
    const isDwellReady = candidate?.action === 'into' || candidate?.action === 'createFolder';
    const isCentral = Boolean(candidate?.central || isDwellReady);
    const orderFn = this.session.external ? getExternalPreviewOrder : getPreviewOrder;

    let previewIds = ids;
    if (candidate && !isCentral) {
      previewIds = orderFn(ids, id, candidate.targetId, candidate.action);
    } else if (isCentral && !this.session.external) {
      // 移入或合并时锁定目标卡在原插槽不动，同时已让位邻卡保持当前位置不回弹。
      previewIds = getCentralHoldOrder(ids, id, candidate.targetId);
    }

    const slots = this.currentSlots();
    const original = new Map(slots.map(slot => [slot.id, slot.rect]));
    const overflowSlot = () => {
      const last = slots[slots.length - 1];
      if (!last) return { rect: { left: 0, top: 0, width: 88, height: 88 }, surfaceBox: null };
      const step = slots.length >= 2 && slots[1].rect.top === slots[0].rect.top
        ? slots[1].rect.left - slots[0].rect.left
        : last.rect.width + 24;
      return {
        rect: { left: last.rect.left + step, top: last.rect.top, width: last.rect.width, height: last.rect.height },
        surfaceBox: last.surfaceBox
      };
    };

    const duration = this.duration();
    let needsSpring = false;
    previewIds.forEach((cardId, index) => {
      // 拖拽源保留原 DOM 位置
      if (cardId === id) return;
      const card = this.owner.cards.get(cardId);
      if (!card) return;
      const from = original.get(cardId);
      const to = (slots[index] || overflowSlot()).rect;
      const targetX = to.left - from.left;
      const targetY = to.top - from.top;

      if (!duration) {
        card.element.style.transition = 'none';
        card.element.style.transform = `translate(${targetX}px, ${targetY}px)`;
        return;
      }

      let springState = this.session.springs.get(cardId);
      if (!springState) {
        springState = { x: 0, y: 0, vx: 0, vy: 0, targetX, targetY };
        this.session.springs.set(cardId, springState);
      } else {
        springState.targetX = targetX;
        springState.targetY = targetY;
      }
      if (Math.abs(springState.targetX - springState.x) >= 0.15 ||
          Math.abs(springState.targetY - springState.y) >= 0.15 ||
          Math.abs(springState.vx) >= 0.5 ||
          Math.abs(springState.vy) >= 0.5) {
        needsSpring = true;
      }
    });

    if (duration && needsSpring) {
      this.ensureSpringLoop();
    }

    if (isDwellReady) {
      this.removePlaceholder();
      const isFolder = Boolean(this.owner.cards.get(candidate.targetId)?.isFolder);
      this.setLabel(original.get(candidate.targetId), t(isFolder ? 'dragDropToMoveReady' : 'dragDropToMergeReady'));
      return;
    }
    if (candidate?.central) {
      this.removePlaceholder();
      const isFolder = Boolean(this.owner.cards.get(candidate.targetId)?.isFolder);
      this.setLabel(original.get(candidate.targetId), t(isFolder ? 'dragDropToMovePending' : 'dragDropToMergePending'));
      return;
    }

    // 仅在排序目标状态显示 Remotion 虚线圆角占位框；pickup/侧栏/网格外不显示多余框。
    if (!candidate || isCentral) {
      this.removePlaceholder();
      return;
    }

    const targetSlot = slots[previewIds.indexOf(id)] || overflowSlot();
    const placeholderRect = getSlotSurfaceRect(targetSlot);
    if (!placeholderRect) {
      this.removePlaceholder();
      return;
    }

    const isNew = !this.placeholder;
    if (isNew) {
      this.placeholder = document.createElement('div');
      this.placeholder.className = 'grid-drop-placeholder';
      this.placeholder.setAttribute('aria-hidden', 'true');
    }
    const prevRect = !isNew && this.placeholder.isConnected
      ? {
        left: parseFloat(this.placeholder.style.left),
        top: parseFloat(this.placeholder.style.top)
      }
      : null;

    this.position(this.placeholder, placeholderRect);
    if (!this.placeholder.isConnected) {
      document.body.appendChild(this.placeholder);
    }

    if (duration > 0 && prevRect && Number.isFinite(prevRect.left) && Number.isFinite(prevRect.top) &&
        (prevRect.left !== placeholderRect.left || prevRect.top !== placeholderRect.top) &&
        typeof this.placeholder.animate === 'function') {
      const dx = prevRect.left - placeholderRect.left;
      const dy = prevRect.top - placeholderRect.top;
      this.placeholderAnim?.cancel?.();
      this.placeholderAnim = this.placeholder.animate([
        { transform: `translate3d(${dx}px, ${dy}px, 0) scale(0.94)` },
        { transform: 'translate3d(0, 0, 0) scale(1)' }
      ], { duration: 200, easing: 'cubic-bezier(0.22, 1.12, 0.36, 1)' });
      this.placeholderAnim?.finished?.catch?.(() => {});
    }
  }

  removePlaceholder() {
    this.placeholderAnim?.cancel?.();
    this.placeholderAnim = null;
    this.placeholder?.remove();
  }

  position(element, rect) {
    Object.assign(element.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  }

  setLabel(rect, text) {
    if (!this.label) {
      this.label = document.createElement('div');
      this.label.className = 'grid-drop-label';
    }
    this.label.textContent = text;
    Object.assign(this.label.style, { left: `${rect.left + rect.width / 2}px`, top: `${rect.bottom + 8}px` });
    document.body.appendChild(this.label);
  }

  clearFolderState() {
    this.owner.cards.forEach(card => card.element.classList.remove('drop-pending', 'drop-into'));
  }

  async handleDrop(event) {
    if (!this.session) return;
    if (event?.sideZoneHandled) {
      this.session.sideDropped = true;
      this.cancel(false);
      return;
    }
    if (this.isSideTarget(event)) {
      const session = this.session;
      session.sideDropped = true;
      setTimeout(() => {
        if (this.session === session) this.cancel(false);
      }, 0);
      return;
    }
    const isExternal = Boolean(this.session.external);
    const hit = this.candidateAt(event);
    const previous = this.session.candidate;
    const readyAction = previous?.action === 'into' || previous?.action === 'createFolder' ? previous.action : null;
    const candidate = hit && readyAction && hit.central && hit.targetId === previous.targetId
      ? { ...hit, action: readyAction } : hit;
    const dropToCurrentRoot = isExternal && !candidate;
    if (!dropToCurrentRoot && (!candidate || (candidate.central && candidate.action !== 'into' && candidate.action !== 'createFolder'))) {
      if (this.session.pointerDriven) {
        const session = this.session;
        setTimeout(() => {
          if (this.session === session) this.cancel(false);
        }, 0);
      } else {
        this.cancel();
      }
      return;
    }
    event.preventDefault?.();
    const draggedId = this.session.id;
    if (event.dataTransfer && event.dataTransfer.getData('text/plain') !== draggedId) {
      this.cancel();
      return;
    }
    this.saving = true;
    const isAbsorbDrop = !dropToCurrentRoot && (candidate.action === 'into' || candidate.action === 'createFolder');
    let targetRect = null;
    if (!isAbsorbDrop && !dropToCurrentRoot) {
      const orderFn = isExternal ? getExternalPreviewOrder : getPreviewOrder;
      const order = orderFn(this.session.ids, draggedId, candidate.targetId, candidate.action);
      const rect = this.currentSlots()[order.indexOf(draggedId)]?.rect;
      if (rect) {
        targetRect = rect;
        this.dropPosition = { id: draggedId, rect };
      }
    }

    const draggedEl = this.owner.cards.get(draggedId)?.element;
    const targetEl = isAbsorbDrop ? this.owner.cards.get(candidate.targetId)?.element : null;
    const ghost = this.detachGhost();
    const duration = this.duration();
    let ghostSettling = false;

    if (isAbsorbDrop) {
      const targetBox = targetEl?.getBoundingClientRect?.();
      if (ghost && targetBox) {
        ghostSettling = true;
        void ghost.absorbInto(targetBox, { duration: duration ? Math.min(200, duration) : 0 });
      } else {
        ghost?.destroy?.();
        if (draggedEl?.animate && targetBox && duration > 0) {
          const fromRect = draggedEl.getBoundingClientRect();
          const dx = (targetBox.left + targetBox.width / 2) - (fromRect.left + fromRect.width / 2);
          const dy = (targetBox.top + targetBox.height / 2) - (fromRect.top + fromRect.height / 2);
          draggedEl.animate([
            { transform: 'translate(0, 0) scale(1)', opacity: 1 },
            { transform: `translate(${dx}px, ${dy}px) scale(0.32)`, opacity: 0 }
          ], { duration: 190, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' });
        }
      }
    } else if (ghost && targetRect && duration > 0) {
      ghostSettling = true;
      this.settlingCards = this.settlingCards || new Set();
      if (draggedEl) this.settlingCards.add(draggedEl);
      void ghost.settleTo(targetRect, { duration }).finally(() => {
        if (draggedEl) {
          this.settlingCards?.delete(draggedEl);
          draggedEl.classList?.remove('drag-saving-source');
        }
      });
    } else {
      ghost?.destroy?.();
    }

    if (draggedEl) draggedEl.classList.add('drag-saving-source');
    this.finish(true);
    try {
      if (dropToCurrentRoot) {
        await this.owner.moveCard({ draggedId, targetId: this.owner.currentFolderId, action: 'into' });
      } else {
        await this.owner.moveCard({ draggedId, targetId: candidate.targetId, action: candidate.action });
      }
      if (isExternal) EventBus.emit('drag:externalDropped', { id: draggedId });
    } finally {
      this.saving = false;
      if (!ghostSettling && draggedEl) {
        draggedEl.classList.remove('drag-saving-source');
      }
      const positions = this.capturePositions();
      this.animateLayout(positions);
    }
  }

  async onDrop(event) {
    if (!this.session) return;
    if (this.isSideTarget(event)) {
      const session = this.session;
      session.sideDropped = true;
      setTimeout(() => {
        if (this.session === session) this.cancel(true);
      }, 0);
      return;
    }
    return this.handleDrop(event);
  }

  finish(keepPreview = false, { immediate = false, emitSessionEnd = true } = {}) {
    if (!this.session) return;
    const session = this.session;
    this.session = null;
    this.lastPointer = null;
    this.stopSpringLoop();
    clearTimeout(this.dwellTimer);
    cancelAnimationFrame(this.previewFrame);
    this.previewFrame = null;
    this.removePlaceholder();
    this.label?.remove();
    this.clearFolderState();
    this.grid.classList.remove('drag-active');
    this.setBodyDragging(false);
    this.owner.cards.forEach(card => card.element.classList.remove('is-dragging'));

    const ghost = this.detachGhost();
    if (ghost) {
      const duration = this.duration();
      if (session.sideDropped && !immediate && duration > 0) {
        void ghost.fadeOut({ duration: 150 });
      } else if (!keepPreview && !immediate && !session.external && duration > 0) {
        const sourceCard = this.owner.cards.get(session.id);
        const originSlot = session.slots.find(slot => slot.id === session.id);
        const gridRect = this.grid.getBoundingClientRect();
        const originRect = originSlot
          ? {
            left: originSlot.rect.left + (gridRect.left - session.gridLeft),
            top: originSlot.rect.top + (gridRect.top - session.gridTop),
            width: originSlot.rect.width,
            height: originSlot.rect.height
          }
          : sourceCard?.element?.getBoundingClientRect?.();
        if (sourceCard?.element && originRect) {
          this.clearReturningSource();
          this.returningCard = sourceCard;
          sourceCard.element.classList.add('drag-returning-source');
          void ghost.settleTo(originRect, { duration }).finally(() => {
            if (this.returningCard === sourceCard) this.clearReturningSource();
            else sourceCard.element?.classList?.remove('drag-returning-source');
          });
        } else {
          ghost.destroy();
        }
      } else {
        ghost.destroy();
      }
    }

    if (emitSessionEnd) EventBus.emit('drag:sessionEnd');
    if (!keepPreview) {
      const previous = this.capturePositions();
      this.animateLayout(previous);
    }
  }

  cancel(immediate = false) {
    if (!this.session) {
      this.ghost?.destroy?.();
      this.ghost = null;
      return;
    }
    this.finish(false, { immediate });
  }

  showStatus(message) {
    if (!this.status) {
      this.status = document.createElement('div');
      this.status.className = 'grid-operation-status';
      this.status.setAttribute('role', 'status');
      document.body.appendChild(this.status);
    }
    this.status.textContent = message;
    this.status.hidden = false;
    clearTimeout(this.statusTimer);
    this.statusTimer = setTimeout(() => { this.status.hidden = true; }, 5000);
  }
}
