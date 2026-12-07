import assert from 'node:assert/strict';
import test from 'node:test';

import { DEFAULT_SPRING, stepSpring2D } from '../core/SpringPhysics.js';

test('stepSpring2D exhibits subtle underdamped overshoot and settles cleanly at target', () => {
  let state = { x: 0, y: 0, vx: 0, vy: 0 };
  let minX = 0;
  let steps = 0;

  while (steps < 200) {
    state = stepSpring2D(state, -140, 0, 1 / 60, DEFAULT_SPRING);
    if (state.x < minX) minX = state.x;
    steps += 1;
    if (state.settled) break;
  }

  assert.equal(state.settled, true);
  assert.equal(state.x, -140);
  assert.equal(state.y, 0);
  assert.equal(state.vx, 0);
  assert.ok(minX < -140, `expected slight overshoot past -140, got ${minX}`);
  assert.ok(steps > 10 && steps < 120, `expected natural spring duration, got ${steps} frames`);
});

test('stepSpring2D stays stable across large frame dt via substepping', () => {
  let state = { x: 0, y: 0, vx: 0, vy: 0 };
  for (let i = 0; i < 40; i++) {
    state = stepSpring2D(state, 280, -160, 0.05, DEFAULT_SPRING);
  }
  assert.equal(state.settled, true);
  assert.equal(state.x, 280);
  assert.equal(state.y, -160);
});
