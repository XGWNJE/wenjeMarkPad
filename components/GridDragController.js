import EventBus from '../core/EventBus.js';
import { getExternalPreviewOrder, getPreviewOrder, hitTestSlots } from '../core/DragOrder.js';

/** 单次原生拖拽：固定插槽命中、可中断让位动画、松手一次写入。 */
export default class GridDragController {
  constructor(owner) {
    this.owner = owner;
    this.grid = owner.grid;
    this.animations = new Map();
    this.saving = false;
    EventBus.on('card:dragstart', ({ id }) => this.begin(id));
    EventBus.on('card:dragend', () => this.cancel());
    document.addEventListener('dragover', event => this.onDragOver(event), true);
    document.addEventListener('drop', event => this.onDrop(event), true);
    document.addEventListener('dragend', () => this.cancel(), true);
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') this.cancel();
    }, true);
    window.addEventListener('blur', () => this.cancel());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.cancel();
    });
    window.addEventListener('resize', () => this.cancel());
    document.addEventListener('scroll', () => {
      if (!this.session || !this.lastPointer) return;
      this.updateCandidate(this.candidateAt(this.lastPointer));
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

  clearMotion() {
    this.animations.forEach(animation => animation.cancel());
    this.animations.clear();
    this.owner.cards.forEach(card => {
      card.element.style.transition = '';
      card.element.style.transform = '';
      card.element.classList.remove('drag-saving-source');
    });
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

  begin(id) {
    this.cancel();
    if (this.saving || this.owner.isLoading || !this.owner.cards.has(id)) {
      this.owner.cards.get(id)?.element.classList.remove('is-dragging');
      return;
    }
    this.clearMotion();
    const rect = this.grid.getBoundingClientRect();
    const slots = [...this.owner.cards].map(([slotId, card]) => ({
      id: slotId, isFolder: card.isFolder, rect: card.element.getBoundingClientRect()
    }));
    this.session = { id, isFolder: Boolean(this.owner.cards.get(id)?.isFolder), external: false, slots, ids: slots.map(slot => slot.id), gridLeft: rect.left, gridTop: rect.top, candidate: null };
    this.owner.cards.forEach(card => card.setInteractionPaused(true));
    this.grid.classList.add('drag-active');
  }

  /** 接管从悬浮文件夹拖出的外部卡片拖拽会话。 */
  beginExternal(id, isFolder = false) {
    this.cancel();
    if (this.saving || this.owner.isLoading) return;
    this.clearMotion();
    const rect = this.grid.getBoundingClientRect();
    const slots = [...this.owner.cards].map(([slotId, card]) => ({
      id: slotId, isFolder: card.isFolder, rect: card.element.getBoundingClientRect()
    }));
    this.session = { id, isFolder: Boolean(isFolder), external: true, slots, ids: slots.map(slot => slot.id), gridLeft: rect.left, gridTop: rect.top, candidate: null };
    this.owner.cards.forEach(card => card.setInteractionPaused(true));
    this.grid.classList.add('drag-active');
  }

  isSideTarget(event) {
    return Boolean(event.target.closest?.('#drag-move-panel, #drag-delete-zone'));
  }

  currentSlots() {
    const rect = this.grid.getBoundingClientRect();
    const dx = rect.left - this.session.gridLeft;
    const dy = rect.top - this.session.gridTop;
    return this.session.slots.map(slot => ({ ...slot, rect: {
      left: slot.rect.left + dx, right: slot.rect.right + dx,
      top: slot.rect.top + dy, bottom: slot.rect.bottom + dy,
      width: slot.rect.width, height: slot.rect.height
    } }));
  }

  candidateAt(event) {
    if (!this.session?.slots.length) return null;
    const rect = this.grid.getBoundingClientRect();
    if (this.isSideTarget(event) || event.clientX < rect.left - 24 || event.clientX > rect.right + 24 ||
        event.clientY < rect.top - 24 || event.clientY > rect.bottom + 24) return null;
    if (event.target.closest?.('.grid-create-card')) {
      const lastId = this.session.ids[this.session.ids.length - 1];
      return lastId === this.session.id ? null : { targetId: lastId, action: 'after', central: false };
    }
    return hitTestSlots(this.currentSlots(), this.session.id, event.clientX, event.clientY, this.session.isFolder);
  }

  onDragOver(event) {
    if (!this.session) return;
    const candidate = this.candidateAt(event);
    if (candidate || this.grid.contains(event.target) || (this.session.external && !this.isSideTarget(event))) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
    }
    this.lastPointer = { clientX: event.clientX, clientY: event.clientY, target: event.target };
    this.updateCandidate(candidate);
  }

  updateCandidate(candidate) {
    const session = this.session;
    if (!session) return;
    const key = candidate ? `${candidate.targetId}:${candidate.central ? 'central' : candidate.action}` : '';
    if (session.key === key) return;
    session.key = key;
    clearTimeout(this.dwellTimer);
    this.clearFolderState();
    session.candidate = candidate;
    if (candidate?.central) {
      const card = this.owner.cards.get(candidate.targetId);
      const isFolder = Boolean(card?.isFolder);
      const pendingText = isFolder ? '停留后移入文件夹' : '停留后合并为文件夹';
      const readyText = isFolder ? '移入文件夹' : '松手创建文件夹';
      const readyAction = isFolder ? 'into' : 'createFolder';
      card.element.classList.add('drop-pending');
      this.setLabel(card.element.getBoundingClientRect(), pendingText);
      this.dwellTimer = setTimeout(() => {
        if (this.session !== session || session.key !== key) return;
        session.candidate = { ...candidate, action: readyAction };
        card.element.classList.remove('drop-pending');
        card.element.classList.add('drop-into');
        this.setLabel(card.element.getBoundingClientRect(), readyText);
        this.schedulePreview();
      }, 180);
    } else {
      this.label?.remove();
    }
    this.schedulePreview();
  }

  schedulePreview() {
    if (this.previewFrame) return;
    this.previewFrame = requestAnimationFrame(() => {
      this.previewFrame = null;
      this.preview();
    });
  }

  preview() {
    if (!this.session) return;
    const { ids, id, candidate } = this.session;
    if (!candidate && !this.session.previewed) return;
    this.session.previewed = true;
    const isDwellReady = candidate?.action === 'into' || candidate?.action === 'createFolder';
    // 移入或合并提示保留原排布，减少目标卡片在进入状态时移动。
    const orderFn = this.session.external ? getExternalPreviewOrder : getPreviewOrder;
    const previewIds = candidate && !candidate.central && !isDwellReady
      ? orderFn(ids, id, candidate.targetId, candidate.action) : ids;
    const slots = this.currentSlots();
    const original = new Map(slots.map(slot => [slot.id, slot.rect]));
    const overflowSlot = () => {
      const last = slots[slots.length - 1]?.rect;
      if (!last) return { left: 0, top: 0, width: 88, height: 88 };
      const step = slots.length >= 2 && slots[1].rect.top === slots[0].rect.top
        ? slots[1].rect.left - slots[0].rect.left
        : last.width + 24;
      return { left: last.left + step, top: last.top, width: last.width, height: last.height };
    };
    const duration = this.duration();
    previewIds.forEach((cardId, index) => {
      // 原生拖拽源在松手前保持原 DOM 位置，防止浏览器取消拖拽。
      if (cardId === id) return;
      const card = this.owner.cards.get(cardId);
      if (!card) return;
      const from = original.get(cardId);
      const to = slots[index]?.rect || overflowSlot();
      card.element.style.transition = duration ? 'transform var(--card-motion-duration) var(--card-motion-ease)' : 'none';
      card.element.style.transform = `translate(${to.left - from.left}px, ${to.top - from.top}px)`;
    });
    if (!candidate || isDwellReady) {
      this.placeholder?.remove();
      if (isDwellReady) {
        const isFolder = Boolean(this.owner.cards.get(candidate.targetId)?.isFolder);
        this.setLabel(original.get(candidate.targetId), isFolder ? '移入文件夹' : '松手创建文件夹');
      }
      return;
    }
    if (candidate.central) {
      this.placeholder?.remove();
      const isFolder = Boolean(this.owner.cards.get(candidate.targetId)?.isFolder);
      this.setLabel(original.get(candidate.targetId), isFolder ? '停留后移入文件夹' : '停留后合并为文件夹');
      return;
    }
    if (!this.placeholder) {
      this.placeholder = document.createElement('div');
      this.placeholder.className = 'grid-drop-placeholder';
      this.placeholder.setAttribute('aria-hidden', 'true');
    }
    const slot = slots[previewIds.indexOf(id)]?.rect || overflowSlot();
    this.position(this.placeholder, slot);
    document.body.appendChild(this.placeholder);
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

  async onDrop(event) {
    if (!this.session) return;
    if (this.isSideTarget(event)) {
      // 原生事件在捕获与目标监听器之间也会执行微任务；留到下一任务
      // 清理，确保侧栏先读取拖拽来源并派发动作，且不影响后续会话。
      const session = this.session;
      setTimeout(() => {
        if (this.session === session) this.cancel();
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
      this.cancel();
      return;
    }
    event.preventDefault();
    const draggedId = this.session.id;
    if (event.dataTransfer.getData('text/plain') !== draggedId) {
      this.cancel();
      return;
    }
    this.saving = true;
    const isAbsorbDrop = !dropToCurrentRoot && (candidate.action === 'into' || candidate.action === 'createFolder');
    if (!isAbsorbDrop && !dropToCurrentRoot) {
      const orderFn = isExternal ? getExternalPreviewOrder : getPreviewOrder;
      const order = orderFn(this.session.ids, draggedId, candidate.targetId, candidate.action);
      const rect = this.currentSlots()[order.indexOf(draggedId)]?.rect;
      if (rect) this.dropPosition = { id: draggedId, rect };
    }
    const draggedEl = this.owner.cards.get(draggedId)?.element;
    const targetEl = isAbsorbDrop ? this.owner.cards.get(candidate.targetId)?.element : null;
    if (isAbsorbDrop && draggedEl?.animate && targetEl && this.duration() > 0) {
      const fromRect = draggedEl.getBoundingClientRect();
      const toRect = targetEl.getBoundingClientRect();
      const dx = (toRect.left + toRect.width / 2) - (fromRect.left + fromRect.width / 2);
      const dy = (toRect.top + toRect.height / 2) - (fromRect.top + fromRect.height / 2);
      draggedEl.animate([
        { transform: 'translate(0, 0) scale(1)', opacity: 1 },
        { transform: `translate(${dx}px, ${dy}px) scale(0.32)`, opacity: 0 }
      ], { duration: 190, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' });
    }
    draggedEl?.classList.add('drag-saving-source');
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
      const positions = this.capturePositions();
      this.animateLayout(positions);
    }
  }

  finish(keepPreview = false) {
    if (!this.session) return;
    this.session = null;
    this.lastPointer = null;
    clearTimeout(this.dwellTimer);
    cancelAnimationFrame(this.previewFrame);
    this.previewFrame = null;
    this.placeholder?.remove();
    this.label?.remove();
    this.clearFolderState();
    this.grid.classList.remove('drag-active');
    this.owner.cards.forEach(card => card.element.classList.remove('is-dragging'));
    EventBus.emit('drag:sessionEnd');
    if (!keepPreview) {
      const previous = this.capturePositions();
      this.animateLayout(previous);
    }
  }

  cancel() {
    this.finish();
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
