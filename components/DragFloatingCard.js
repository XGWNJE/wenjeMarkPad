const MODE_SCALES = {
  normal: 1.06,
  pending: 1.02,
  absorb: 0.86,
  move: 0.84,
  delete: 0.82
};

function cloneFloatingCard(sourceElement, originRect, doc) {
  const clone = sourceElement.cloneNode(true);
  const wrapper = doc.createElement('div');
  wrapper.className = 'bookmark-card drag-floating-card';
  if (clone.classList?.contains('folder')) wrapper.classList.add('folder');
  if (clone.classList?.contains('iconless')) wrapper.classList.add('iconless');
  wrapper.setAttribute('aria-hidden', 'true');
  wrapper.dataset.dragMode = 'normal';

  const surface = clone.querySelector?.('.card-surface');
  if (surface?.style) {
    surface.style.transform = '';
    surface.style.transition = '';
  }

  const children = [];
  if (clone.children?.length) {
    for (const child of Array.from(clone.children)) {
      if (child.classList?.contains('selection-mark')) continue;
      child.removeAttribute?.('id');
      children.push(child);
    }
  }
  if (children.length && typeof wrapper.replaceChildren === 'function') {
    wrapper.replaceChildren(...children);
  } else if (children.length) {
    children.forEach(child => wrapper.appendChild(child));
  }

  Object.assign(wrapper.style, {
    position: 'fixed',
    left: '0px',
    top: '0px',
    width: `${originRect.width}px`,
    height: `${originRect.height}px`
  });

  return wrapper;
}

/** 真实悬浮拖拽卡片：1:1 紧跟光标、按下 0.95 → 浮起 1.06 与非线性落位。 */
export default class DragFloatingCard {
  constructor(sourceElement, { clientX, clientY, reducedMotion = false, doc = null } = {}) {
    this.doc = doc || sourceElement?.ownerDocument || (typeof document !== 'undefined' ? document : null);
    this.reducedMotion = Boolean(reducedMotion);
    this.originRect = sourceElement.getBoundingClientRect();
    const hasPointer = Number.isFinite(clientX) && Number.isFinite(clientY) && (clientX !== 0 || clientY !== 0);
    this.grabOffsetX = hasPointer ? clientX - this.originRect.left : this.originRect.width / 2;
    this.grabOffsetY = hasPointer ? clientY - this.originRect.top : this.originRect.height / 2;

    this.x = this.originRect.left;
    this.y = this.originRect.top;
    this.mode = 'normal';
    this.surfaceScale = this.reducedMotion ? 1 : MODE_SCALES.normal;
    this.activeAnimation = null;
    this.surfaceAnimation = null;
    this.destroyed = false;

    this.element = cloneFloatingCard(sourceElement, this.originRect, this.doc);
    this.surface = this.element.querySelector?.('.card-surface') || null;
    this.doc.body.appendChild(this.element);
    this.applyPosition();
    this.playPickupLift();
  }

  applyPosition() {
    if (!this.element || this.destroyed) return;
    this.element.style.transform = `translate3d(${this.x.toFixed(2)}px, ${this.y.toFixed(2)}px, 0)`;
  }

  applySurfaceScale() {
    if (!this.surface || this.destroyed) return;
    this.surface.style.transform = `scale(${this.surfaceScale.toFixed(4)})`;
  }

  playPickupLift() {
    if (!this.surface || this.destroyed) return;
    if (this.reducedMotion || typeof this.surface.animate !== 'function') {
      this.applySurfaceScale();
      return;
    }
    this.surfaceScale = MODE_SCALES.normal;
    this.applySurfaceScale();
    const animation = this.surface.animate(
      [{ transform: 'scale(0.95)' }, { transform: `scale(${MODE_SCALES.normal})` }],
      { duration: 140, easing: 'cubic-bezier(0.22, 1.12, 0.36, 1)' }
    );
    animation.finished?.catch?.(() => {});
    this.surfaceAnimation = animation;
  }

  setMode(mode = 'normal') {
    if (this.destroyed || this.mode === mode) return;
    this.mode = mode;
    if (this.element?.dataset) this.element.dataset.dragMode = mode;
    this.surfaceScale = this.reducedMotion ? 1 : (MODE_SCALES[mode] ?? MODE_SCALES.normal);
    if (!this.surface) return;
    this.surfaceAnimation?.cancel?.();
    this.surfaceAnimation = null;
    this.surface.style.transition = this.reducedMotion
      ? 'none'
      : 'transform 180ms cubic-bezier(0.22, 1.12, 0.36, 1), box-shadow 180ms cubic-bezier(0.16, 1, 0.3, 1)';
    this.applySurfaceScale();
  }

  moveTo(clientX, clientY) {
    if (this.destroyed) return;
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
    if (clientX === 0 && clientY === 0) return;
    this.x = clientX - this.grabOffsetX;
    this.y = clientY - this.grabOffsetY;
    this.applyPosition();
  }

  async settleTo(targetRect, { duration = 220 } = {}) {
    if (this.destroyed) return;
    if (this.reducedMotion || !duration || !targetRect || typeof this.element?.animate !== 'function') {
      this.destroy();
      return;
    }
    const fromTransform = `translate3d(${this.x.toFixed(2)}px, ${this.y.toFixed(2)}px, 0)`;
    const toTransform = `translate3d(${targetRect.left.toFixed(2)}px, ${targetRect.top.toFixed(2)}px, 0)`;
    this.activeAnimation?.cancel?.();
    const animation = this.element.animate(
      [{ transform: fromTransform }, { transform: toTransform }],
      { duration, easing: 'cubic-bezier(0.22, 1.12, 0.36, 1)', fill: 'forwards' }
    );
    animation.finished?.catch?.(() => {});
    this.activeAnimation = animation;

    if (this.surface && typeof this.surface.animate === 'function') {
      this.surfaceAnimation?.cancel?.();
      this.surface.style.transition = 'none';
      const surfaceAnim = this.surface.animate(
        [
          { transform: `scale(${this.surfaceScale.toFixed(4)})` },
          { transform: 'scale(1)', boxShadow: 'none' }
        ],
        { duration, easing: 'cubic-bezier(0.22, 1.12, 0.36, 1)', fill: 'forwards' }
      );
      surfaceAnim.finished?.catch?.(() => {});
      this.surfaceAnimation = surfaceAnim;
    }

    try {
      await animation.finished;
    } catch {
      // 被中断时直接清理
    } finally {
      if (this.activeAnimation === animation) this.activeAnimation = null;
      this.destroy();
    }
  }

  async absorbInto(targetRect, { duration = 200 } = {}) {
    if (this.destroyed) return;
    if (this.reducedMotion || !duration || !targetRect || typeof this.element?.animate !== 'function') {
      this.destroy();
      return;
    }
    const destLeft = targetRect.left + (targetRect.width - this.originRect.width) / 2;
    const destTop = targetRect.top + (targetRect.height - this.originRect.height) / 2;
    const fromTransform = `translate3d(${this.x.toFixed(2)}px, ${this.y.toFixed(2)}px, 0) scale(${this.surfaceScale.toFixed(4)})`;
    const toTransform = `translate3d(${destLeft.toFixed(2)}px, ${destTop.toFixed(2)}px, 0) scale(0.24)`;
    this.activeAnimation?.cancel?.();
    const animation = this.element.animate(
      [
        { transform: fromTransform, opacity: 1 },
        { transform: toTransform, opacity: 0 }
      ],
      { duration, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' }
    );
    animation.finished?.catch?.(() => {});
    this.activeAnimation = animation;
    try {
      await animation.finished;
    } catch {
      // 被中断时直接清理
    } finally {
      if (this.activeAnimation === animation) this.activeAnimation = null;
      this.destroy();
    }
  }

  async fadeOut({ duration = 150 } = {}) {
    if (this.destroyed) return;
    if (this.reducedMotion || !duration || typeof this.element?.animate !== 'function') {
      this.destroy();
      return;
    }
    const fromTransform = `translate3d(${this.x.toFixed(2)}px, ${this.y.toFixed(2)}px, 0) scale(${this.surfaceScale.toFixed(4)})`;
    const toTransform = `translate3d(${this.x.toFixed(2)}px, ${this.y.toFixed(2)}px, 0) scale(${(this.surfaceScale * 0.72).toFixed(4)})`;
    this.activeAnimation?.cancel?.();
    const animation = this.element.animate(
      [
        { transform: fromTransform, opacity: 1 },
        { transform: toTransform, opacity: 0 }
      ],
      { duration, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'forwards' }
    );
    animation.finished?.catch?.(() => {});
    this.activeAnimation = animation;
    try {
      await animation.finished;
    } catch {
      // 被中断时直接清理
    } finally {
      if (this.activeAnimation === animation) this.activeAnimation = null;
      this.destroy();
    }
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.surfaceAnimation?.cancel?.();
    this.surfaceAnimation = null;
    this.activeAnimation?.cancel?.();
    this.activeAnimation = null;
    this.element?.remove?.();
    this.element = null;
    this.surface = null;
  }
}
