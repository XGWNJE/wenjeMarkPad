/** 与 Remotion 动画一致的物理弹簧参数（damping: 18, stiffness: 170, mass: 0.9）。 */
export const DEFAULT_SPRING = Object.freeze({
  damping: 18,
  stiffness: 170,
  mass: 0.9
});

/** 半隐式欧拉子步积分：帧率无关且不会因长帧发散。 */
export function stepSpring2D(state, targetX, targetY, dt, config = DEFAULT_SPRING) {
  const { damping, stiffness, mass } = config;
  const clampedDt = Math.max(0.001, Math.min(0.05, Number.isFinite(dt) ? dt : 0.016));
  const substeps = Math.max(1, Math.ceil(clampedDt / (1 / 120)));
  const h = clampedDt / substeps;

  let { x, y, vx = 0, vy = 0 } = state;
  for (let i = 0; i < substeps; i++) {
    const ax = (-stiffness * (x - targetX) - damping * vx) / mass;
    const ay = (-stiffness * (y - targetY) - damping * vy) / mass;
    vx += ax * h;
    vy += ay * h;
    x += vx * h;
    y += vy * h;
  }

  const settled =
    Math.abs(targetX - x) < 0.15 &&
    Math.abs(targetY - y) < 0.15 &&
    Math.abs(vx) < 0.5 &&
    Math.abs(vy) < 0.5;

  if (settled) {
    return { x: targetX, y: targetY, vx: 0, vy: 0, settled: true };
  }
  return { x, y, vx, vy, settled: false };
}
