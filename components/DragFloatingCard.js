const MODE_SCALES = {
  normal: 1.07,
  pending: 1.02,
  absorb: 0.84,
  move: 0.84,
  delete: 0.8
};

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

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
    left: '0px',
    top: '0px',
    width: `${originRect.width}px`,
    height: `${originRect.height}px`
  });

  return wrapper;
}

/** 真实悬浮拖拽卡片：阻尼跟随、速度微倾、上下文缩放与非线性落位。 */
export default class DragFloatingCard {
  constructor(sourceElement, { clientX, clientY, reducedMotion = false, doc = null, raf = null, cancelRaf = null } = {}) {
    this.doc = doc || sourceElement?.ownerDocument || (typeof document !== 'undefined' ? document : null);
    this.raf = raf || (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null);
    this.cancelRaf = cancelRaf || (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : null);
    this.reducedMotion = Boolean(reducedMotion);
    this.originRect = sourceElement.getBoundingClientRect();
    const hasPointer = Number.isFinite(clientX) && Number.isFinite(clientY) && (clientX !== 0 || clientY !== 0);
    this.grabOffsetX = hasPointer ? clientX - this.originRect.left : this.originRect.width / 2;
    this.grabOffsetY = hasPointer ? clientY - this.originRect.top : this.originRect.height / 2;

    this.x = this.originRect.left;
    this.y = this.originRect.top;
    this.targetX = this.x;
    this.targetY = this.y;
    this.scale = this.reducedMotion ? 1 : MODE_SCALES.normal;
    this.targetScale = this.scale;
    this.tilt = 0;
    this.targetTilt = 0;
    this.mode = 'normal';
    this.rafId = null;
    this.lastTime = 0;
    this.lastMoveTime = 0;
    this.activeAnimation = null;
    this.destroyed = false;

    this.element = cloneFloatingCard(sourceElement, this.originRect, this.doc);
    this.doc.body.appendChild(this.element);
    this.applyTransform();
  }

  applyTransform() {
    if (!this.element || this.destroyed) return;
    this.element.style.transform =
      `translate3d(${this.x.toFixed(2)}px, ${this.y.toFixed(2)}px, 0) scale(${this.scale.toFixed(4)}) rotate(${this.tilt.toFixed(2)}deg)`;
  }

  setMode(mode = 'normal') {
    if (this.destroyed || this.mode === mode) return;
    this.mode = mode;
    if (this.element?.dataset) this.element.dataset.dragMode = mode;
    this.targetScale = this.reducedMotion ? 1 : (MODE_SCALES[mode] ?? MODE_SCALES.normal);
    if (mode !== 'normal') this.targetTilt = 0;
    this.ensureLoop();
  }

  moveTo(clientX, clientY) {
    if (this.destroyed) return;
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
    // 浏览器在拖出窗口或拖拽结束瞬间常发出 (0, 0) 坐标，忽略以避免瞬移闪烁。
    if (clientX === 0 && clientY === 0) return;

    const nextTargetX = clientX - this.grabOffsetX;
    const nextTargetY = clientY - this.grabOffsetY;
    const now = typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();

    if (this.reducedMotion) {
      this.x = nextTargetX;
      this.y = nextTargetY;
      this.targetX = nextTargetX;
      this.targetY = nextTargetY;
      this.tilt = 0;
      this.scale = 1;
      this.applyTransform();
      return;
    }

    if (this.lastMoveTime > 0) {
      const dt = clamp((now - this.lastMoveTime) / 1000, 0.008, 0.08);
      const vx = (nextTargetX - this.targetX) / dt;
      this.targetTilt = this.mode === 'normal' ? clamp(vx * 0.014, -5.5, 5.5) : 0;
    }
    this.lastMoveTime = now;
    this.targetX = nextTargetX;
    this.targetY = nextTargetY;
    this.ensureLoop();
  }

  ensureLoop() {
    if (this.destroyed || this.rafId !== null || typeof this.raf !== 'function') return;
    if (this.reducedMotion) {
      this.x = this.targetX;
      this.y = this.targetY;
      this.scale = 1;
      this.tilt = 0;
      this.applyTransform();
      return;
    }
    this.lastTime = 0;
    const tick = (now) => {
      this.rafId = null;
      if (this.destroyed) return;
      const timestamp = Number.isFinite(now) ? now : Date.now();
      const dt = this.lastTime ? clamp((timestamp - this.lastTime) / 1000, 0.004, 0.05) : 0.016;
      this.lastTime = timestamp;

      const posAlpha = 1 - Math.exp(-28 * dt);
      const scaleAlpha = 1 - Math.exp(-22 * dt);
      this.x += (this.targetX - this.x) * posAlpha;
      this.y += (this.targetY - this.y) * posAlpha;
      this.scale += (this.targetScale - this.scale) * scaleAlpha;
      this.tilt += (this.targetTilt - this.tilt) * scaleAlpha;
      // 悬停静止后轻微回正倾斜角，避免长时间停在斜角状态。
      if (this.lastMoveTime > 0 && timestamp - this.lastMoveTime > 48) {
        this.targetTilt *= 0.8;
        if (Math.abs(this.targetTilt) < 0.05) this.targetTilt = 0;
      }

      this.applyTransform();

      const settled =
        Math.abs(this.targetX - this.x) < 0.25 &&
        Math.abs(this.targetY - this.y) < 0.25 &&
        Math.abs(this.targetScale - this.scale) < 0.002 &&
        Math.abs(this.targetTilt - this.tilt) < 0.05 &&
        this.targetTilt === 0;
      if (!settled) {
        this.rafId = (this.raf)(tick);
      } else {
        this.x = this.targetX;
        this.y = this.targetY;
        this.scale = this.targetScale;
        this.tilt = 0;
        this.applyTransform();
      }
    };
    this.rafId = (this.raf)(tick);
  }

  stopLoop() {
    if (this.rafId !== null && typeof this.cancelRaf === 'function') {
      (this.cancelRaf)(this.rafId);
    }
    this.rafId = null;
  }

  async settleTo(targetRect, { duration = 220 } = {}) {
    if (this.destroyed) return;
    this.stopLoop();
    if (this.reducedMotion || !duration || !targetRect || typeof this.element?.animate !== 'function') {
      this.destroy();
      return;
    }
    const fromTransform =
      `translate3d(${this.x.toFixed(2)}px, ${this.y.toFixed(2)}px, 0) scale(${this.scale.toFixed(4)}) rotate(${this.tilt.toFixed(2)}deg)`;
    const toTransform = `translate3d(${targetRect.left.toFixed(2)}px, ${targetRect.top.toFixed(2)}px, 0) scale(1) rotate(0deg)`;
    this.activeAnimation?.cancel?.();
    const animation = this.element.animate(
      [{ transform: fromTransform }, { transform: toTransform }],
      { duration, easing: 'cubic-bezier(0.2, 1.08, 0.32, 1)', fill: 'forwards' }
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

  async absorbInto(targetRect, { duration = 200 } = {}) {
    if (this.destroyed) return;
    this.stopLoop();
    if (this.reducedMotion || !duration || !targetRect || typeof this.element?.animate !== 'function') {
      this.destroy();
      return;
    }
    const destLeft = targetRect.left + (targetRect.width - this.originRect.width) / 2;
    const destTop = targetRect.top + (targetRect.height - this.originRect.height) / 2;
    const fromTransform =
      `translate3d(${this.x.toFixed(2)}px, ${this.y.toFixed(2)}px, 0) scale(${this.scale.toFixed(4)}) rotate(${this.tilt.toFixed(2)}deg)`;
    const toTransform = `translate3d(${destLeft.toFixed(2)}px, ${destTop.toFixed(2)}px, 0) scale(0.24) rotate(0deg)`;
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
    this.stopLoop();
    if (this.reducedMotion || !duration || typeof this.element?.animate !== 'function') {
      this.destroy();
      return;
    }
    const fromTransform =
      `translate3d(${this.x.toFixed(2)}px, ${this.y.toFixed(2)}px, 0) scale(${this.scale.toFixed(4)}) rotate(${this.tilt.toFixed(2)}deg)`;
    const toTransform =
      `translate3d(${this.x.toFixed(2)}px, ${this.y.toFixed(2)}px, 0) scale(${(this.scale * 0.72).toFixed(4)}) rotate(0deg)`;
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
    this.stopLoop();
    this.activeAnimation?.cancel?.();
    this.activeAnimation = null;
    this.element?.remove?.();
    this.element = null;
  }
}
