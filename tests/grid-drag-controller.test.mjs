import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

import { getCentralHoldOrder, getExternalPreviewOrder, getPreviewOrder, hitTestSlots } from '../core/DragOrder.js';
import { DEFAULT_SPRING, stepSpring2D } from '../core/SpringPhysics.js';
import DragFloatingCard from '../components/DragFloatingCard.js';
import { Element, deferred } from './helpers/grid-harness.mjs';
import { t } from '../core/i18n.js';

class FakeClock {
  constructor() { this.now = 0; this.nextId = 1; this.tasks = new Map(); }
  setTimeout(callback, delay = 0) {
    const id = this.nextId++;
    this.tasks.set(id, { callback, at: this.now + Math.max(0, delay) });
    return id;
  }
  clearTimeout(id) { this.tasks.delete(id); }
  advance(duration) {
    const until = this.now + duration;
    while (true) {
      const next = [...this.tasks].filter(([, task]) => task.at <= until)
        .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!next) break;
      this.tasks.delete(next[0]);
      this.now = next[1].at;
      next[1].callback(this.now);
    }
    this.now = until;
  }
}

class DragElement extends Element {
  constructor(clock) { super(); this.clock = clock; this.animationCalls = []; }
  closest(selectors) {
    for (let element = this; element; element = element.parentElement) {
      if (selectors.split(',').some(selector => {
        const value = selector.trim();
        return value.startsWith('.') ? element.classList.contains(value.slice(1)) : value === `#${element.id}`;
      })) return element;
    }
    return null;
  }
  getBoundingClientRect() {
    const base = this.rect || { left: 0, top: 0, width: 0, height: 0 };
    const translation = this.style.transform?.match(/translate(?:3d)?\((-?[\d.]+)px,\s*(-?[\d.]+)px/);
    const left = base.left + (translation ? Number(translation[1]) : 0) + (this.slot ? this.parentElement.rect.left : 0);
    const top = base.top + (translation ? Number(translation[2]) : 0) + (this.slot ? this.parentElement.rect.top : 0);
    return { left, top, width: base.width, height: base.height, right: left + base.width, bottom: top + base.height };
  }
  animate(keyframes, options) {
    const completion = deferred();
    const timer = this.clock.setTimeout(() => completion.resolve(), options.duration);
    const animation = {
      keyframes, options, finished: completion.promise,
      cancel: () => { this.clock.clearTimeout(timer); completion.reject(new Error('Animation cancelled')); }
    };
    this.animationCalls.push(animation);
    return animation;
  }
  fire(name, event = {}) {
    return Promise.all([...this.listeners.get(name) || []].map(listener => listener({ target: this, ...event })));
  }
  cloneNode(deep = false) {
    const copy = new DragElement(this.clock);
    copy.className = this.className;
    copy.rect = this.rect ? { ...this.rect } : undefined;
    if (deep) {
      for (const child of this.children) {
        copy.appendChild(typeof child.cloneNode === 'function' ? child.cloneNode(true) : new DragElement(this.clock));
      }
    }
    return copy;
  }
  replaceChildren(...nodes) {
    this.children = [];
    for (const node of nodes) this.appendChild(node);
  }
  removeAttribute(name) {
    if (name === 'id') this.id = '';
  }
  querySelector(selector) {
    const match = selector.startsWith('.') ? el => el.classList.contains(selector.slice(1)) : el => `#${el.id}` === selector;
    for (const child of this.children) {
      if (match(child)) return child;
      const nested = child.querySelector?.(selector);
      if (nested) return nested;
    }
    return null;
  }
}

async function setup({ reducedMotion = false, move = async () => true } = {}) {
  const clock = new FakeClock();
  const body = new DragElement(clock);
  body.connected = true;
  const grid = new DragElement(clock);
  grid.rect = { left: 0, top: 0, width: 540, height: 120 };
  body.appendChild(grid);
  const document = new DragElement(clock);
  document.body = body;
  document.hidden = false;
  document.createElement = () => new DragElement(clock);
  const windowEvents = new DragElement(clock);
  const window = {
    matchMedia: () => ({ matches: reducedMotion }),
    addEventListener: (...args) => windowEvents.addEventListener(...args)
  };
  const listeners = new Map();
  const emitted = [];
  const EventBus = {
    on(name, listener) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(listener);
    },
    emit(name, payload) {
      emitted.push([name, payload]);
      for (const listener of listeners.get(name) || []) listener(payload);
    }
  };
  const cards = new Map(['A', 'B', 'F', 'C'].map((id, index) => {
    const element = new DragElement(clock);
    element.slot = true;
    element.rect = { left: index * 140, top: 0, width: 120, height: 120 };
    element.dataset.id = id;
    element.className = 'bookmark-card';
    grid.appendChild(element);
    const card = { element, isFolder: id === 'F', paused: false, pauses: [],
      setInteractionPaused(value) { this.paused = value; this.pauses.push(value); } };
    return [id, card];
  }));
  const moves = [];
  const owner = {
    grid, cards, isLoading: false,
    moveCard: payload => { moves.push(structuredClone(payload)); return move(payload); }
  };
  const source = await readFile(new URL('../components/GridDragController.js', import.meta.url), 'utf8');
    const context = vm.createContext({
    EventBus, document, window, getPreviewOrder, getExternalPreviewOrder, getCentralHoldOrder, hitTestSlots,
    DEFAULT_SPRING, stepSpring2D, DragFloatingCard, queueMicrotask,
    performance: { now: () => clock.now },
    getComputedStyle: () => ({ getPropertyValue: key => ({
      '--card-motion-duration': '180ms', '--card-motion-ease': 'cubic-bezier(0.2, 0, 0, 1)'
    }[key] || '') }),
    setTimeout: clock.setTimeout.bind(clock), clearTimeout: clock.clearTimeout.bind(clock),
    requestAnimationFrame: callback => clock.setTimeout(() => callback(clock.now), 16),
    cancelAnimationFrame: clock.clearTimeout.bind(clock),
    t
  });
  vm.runInContext(source.replace(/^import .*;\r?\n/gm, '')
    .replace('export default class GridDragController', 'class GridDragController')
    + '\nglobalThis.GridDragController = GridDragController;', context);
  const controller = new context.GridDragController(owner);
  const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
  const advance = async duration => { clock.advance(duration); await flush(); };
  const event = (id, fraction = 0.5, extra = {}) => {
    const rect = cards.get(id).element.rect;
    return {
      target: grid, clientX: rect.left + grid.rect.left + rect.width * fraction,
      clientY: rect.top + grid.rect.top + rect.height / 2, prevented: false,
      preventDefault() { this.prevented = true; },
      dataTransfer: { dropEffect: '', getData: () => controller.session?.id || 'A' }, ...extra
    };
  };
  const begin = (id = 'A', extra = {}) => {
    const el = cards.get(id)?.element;
    el?.classList.add('is-dragging');
    EventBus.emit('card:dragstart', { id, sourceElement: el, clientX: (el?.rect?.left || 0) + 60, clientY: 60, ...extra });
  };
  const overlays = selector => body.querySelectorAll(selector);
  const assertCleared = () => {
    assert.equal(controller.session, null);
    assert.equal(grid.classList.contains('drag-active'), false);
    assert.equal(overlays('.grid-drop-placeholder').length, 0);
    assert.equal(overlays('.grid-drop-label').length, 0);
    for (const card of cards.values()) {
      for (const name of ['is-dragging', 'drop-pending', 'drop-into']) assert.equal(card.element.classList.contains(name), false);
    }
  };
  const assertIdle = () => {
    assertCleared();
    assert.equal(overlays('.drag-floating-card').length, 0);
    assert.equal(controller.animations.size, 0);
    assert.equal(controller.saving, false);
    for (const card of cards.values()) {
      assert.equal(card.paused, false);
      assert.equal(card.element.style.transform || '', '');
    }
  };
  return { controller, clock, owner, cards, grid, document, windowEvents, EventBus, emitted,
    moves, event, begin, advance, flush, overlays, assertCleared, assertIdle };
}

test('fixed slots keep the target stable while neighbors preview a new order and the drag source stays put', async () => {
  const h = await setup();
  h.begin();
  await h.document.fire('dragover', h.event('C', 0.9));
  await h.advance(900);
  assert.equal(h.cards.get('A').element.style.transform || '', '');
  for (const id of ['B', 'F', 'C']) assert.equal(h.cards.get(id).element.style.transform, 'translate3d(-140.00px, 0.00px, 0)');
  assert.deepEqual(h.grid.children.map(element => element.dataset.id), ['A', 'B', 'F', 'C'], 'preview must not reorder the native drag source DOM');
  assert.equal(h.overlays('.grid-drop-placeholder')[0].style.left, '420px');
  const placeholder = h.controller.placeholder;
  assert.equal(h.cards.get('C').element.getBoundingClientRect().left, 280, 'fake geometry must reflect the visual translation');
  await h.document.fire('dragover', h.event('C', 0.9));
  await h.advance(16);
  assert.equal(h.controller.session.candidate.targetId, 'C');
  assert.equal(h.controller.session.candidate.action, 'after');
  assert.equal(h.controller.placeholder, placeholder, 'a stable candidate should reuse its placeholder');
  h.controller.cancel();
  await h.advance(180);
  h.assertIdle();
});

test('folder center needs a continuous 180 ms dwell before into becomes available', async () => {
  const h = await setup();
  h.begin();
  await h.document.fire('dragover', h.event('F'));
  await h.advance(179);
  assert.equal(h.cards.get('F').element.classList.contains('drop-pending'), true);
  assert.notEqual(h.controller.session.candidate.action, 'into');
  assert.equal(h.overlays('.grid-drop-placeholder').length, 0);
  assert.equal(h.overlays('.grid-drop-label')[0].textContent, t('dragDropToMovePending'));
  await h.advance(1);
  assert.equal(h.cards.get('F').element.classList.contains('drop-into'), true);
  assert.equal(h.controller.session.candidate.action, 'into');
  assert.equal(h.overlays('.grid-drop-label')[0].textContent, t('dragDropToMoveReady'));
  await h.document.fire('drop', h.event('F'));
  await h.advance(180);
  assert.deepEqual(h.moves, [{ draggedId: 'A', targetId: 'F', action: 'into' }]);
  h.assertIdle();
});

test('bookmark center needs a continuous 180 ms dwell before createFolder becomes available', async () => {
  const h = await setup();
  h.begin();
  await h.document.fire('dragover', h.event('B'));
  await h.advance(179);
  assert.equal(h.cards.get('B').element.classList.contains('drop-pending'), true);
  assert.notEqual(h.controller.session.candidate.action, 'createFolder');
  assert.equal(h.overlays('.grid-drop-label')[0].textContent, t('dragDropToMergePending'));
  await h.advance(1);
  assert.equal(h.cards.get('B').element.classList.contains('drop-into'), true);
  assert.equal(h.controller.session.candidate.action, 'createFolder');
  assert.equal(h.overlays('.grid-drop-label')[0].textContent, t('dragDropToMergeReady'));
  await h.document.fire('drop', h.event('B'));
  await h.advance(180);
  assert.deepEqual(h.moves, [{ draggedId: 'A', targetId: 'B', action: 'createFolder' }]);
  h.assertIdle();
});

test('dropping in a bookmark center before its dwell finishes cancels without a move', async () => {
  const h = await setup();
  h.begin();
  await h.document.fire('dragover', h.event('B'));
  await h.advance(179);
  await h.document.fire('drop', h.event('B'));
  await h.advance(500);
  assert.equal(h.moves.length, 0);
  h.assertIdle();
});

test('dragging a folder over a bookmark center reorders without merging', async () => {
  const h = await setup();
  h.begin('F');
  await h.document.fire('dragover', h.event('B'));
  await h.advance(180);
  assert.equal(h.cards.get('B').element.classList.contains('drop-pending'), false);
  assert.equal(h.cards.get('B').element.classList.contains('drop-into'), false);
  await h.document.fire('drop', h.event('B', 0.2));
  await h.advance(180);
  assert.deepEqual(h.moves, [{ draggedId: 'F', targetId: 'B', action: 'before' }]);
  h.assertIdle();
});

test('a creation card on the next row resolves to the last bookmark slot without entering the sortable cards', async () => {
  const h = await setup();
  const creation = new DragElement(h.clock);
  creation.className = 'grid-create-card';
  creation.slot = true;
  creation.rect = { left: 0, top: 140, width: 120, height: 120 };
  h.grid.rect.height = 260;
  h.grid.appendChild(creation);
  h.begin();
  const event = h.event('C', 0.9, { target: creation, clientX: 60, clientY: 200 });
  await h.document.fire('dragover', event);
  await h.advance(16);
  assert.deepEqual(Array.from(h.controller.session.ids), ['A', 'B', 'F', 'C']);
  assert.equal(h.controller.session.candidate.targetId, 'C');
  assert.equal(h.controller.session.candidate.action, 'after');
  assert.equal(creation.style.transform || '', '');
  assert.equal(h.cards.get('A').element.style.transform || '', '');
  await h.document.fire('drop', event);
  await h.advance(180);
  assert.deepEqual(h.moves, [{ draggedId: 'A', targetId: 'C', action: 'after' }]);
  assert.equal(h.grid.children.at(-1), creation);
  h.assertIdle();
});

test('dropping in a folder center before its dwell finishes cancels without a move', async () => {
  const h = await setup();
  h.begin();
  await h.document.fire('dragover', h.event('F'));
  await h.advance(179);
  await h.document.fire('drop', h.event('F'));
  await h.advance(1000);
  assert.equal(h.moves.length, 0);
  h.assertIdle();
});

test('crossing a folder center then leaving revokes its dwell and restores the insertion preview', async () => {
  const h = await setup();
  h.begin();
  await h.document.fire('dragover', h.event('F'));
  await h.advance(100);
  await h.document.fire('dragover', h.event('F', 0.9));
  await h.advance(100);
  assert.equal(h.cards.get('F').element.classList.contains('drop-pending'), false);
  assert.equal(h.cards.get('F').element.classList.contains('drop-into'), false);
  assert.equal(h.overlays('.grid-drop-label').length, 0);
  assert.equal(h.controller.session.candidate.action, 'after');
  assert.equal(h.overlays('.grid-drop-placeholder').length, 1);
  await h.document.fire('drop', h.event('F', 0.9));
  await h.advance(180);
  assert.deepEqual(h.moves, [{ draggedId: 'A', targetId: 'F', action: 'after' }]);
  h.assertIdle();
});

test('leaving a ready folder center clears into and requires a fresh full dwell on reentry', async () => {
  const h = await setup();
  h.begin();
  await h.document.fire('dragover', h.event('F'));
  await h.advance(180);
  await h.document.fire('dragover', h.event('F', 0.05));
  await h.advance(16);
  assert.equal(h.cards.get('F').element.classList.contains('drop-into'), false);
  await h.document.fire('dragover', h.event('F'));
  await h.advance(179);
  assert.notEqual(h.controller.session.candidate.action, 'into');
  await h.document.fire('drop', h.event('F'));
  await h.advance(500);
  assert.equal(h.moves.length, 0);
  h.assertIdle();
});

test('drop rechecks current coordinates and invokes one move even if drop arrives twice', async () => {
  const gate = deferred();
  const h = await setup({ move: () => gate.promise });
  h.begin();
  await h.document.fire('dragover', h.event('C', 0.9));
  await h.advance(16);
  const first = h.document.fire('drop', h.event('B', 0.1));
  await h.flush();
  assert.equal(h.controller.saving, true);
  assert.deepEqual(h.moves, [{ draggedId: 'A', targetId: 'B', action: 'before' }]);
  await h.document.fire('drop', h.event('C', 0.9));
  assert.equal(h.moves.length, 1);
  h.assertCleared();
  gate.resolve(true);
  await first;
  await h.advance(180);
  h.assertIdle();
});

for (const phase of ['insertion', 'pending folder']) {
  for (const end of ['cancel', 'card:dragend', 'dragend', 'Escape', 'blur', 'visibilitychange', 'resize']) {
    test(`${end} clears an active ${phase} session and returns every card to idle`, async () => {
      const h = await setup();
      h.begin();
      await h.document.fire('dragover', h.event('C', 0.9));
      await h.advance(16);
      if (phase === 'pending folder') {
        await h.document.fire('dragover', h.event('F'));
        await h.advance(16);
        assert.equal(h.overlays('.grid-drop-label').length, 1);
      } else {
        assert.equal(h.overlays('.grid-drop-placeholder').length, 1);
      }
      if (end === 'cancel') h.controller.cancel();
      else if (end === 'card:dragend') h.EventBus.emit(end, { id: 'A' });
      else if (end === 'blur' || end === 'resize') await h.windowEvents.fire(end);
      else if (end === 'Escape') await h.document.fire('keydown', { key: 'Escape' });
      else {
        if (end === 'visibilitychange') h.document.hidden = true;
        await h.document.fire(end);
      }
      h.assertCleared();
      await h.advance(1000);
      assert.equal(h.moves.length, 0);
      h.assertIdle();
    });
  }
}

for (const kind of ['no session', 'external payload', 'outside grid', 'source slot', 'side panel']) {
  test(`${kind} drops cannot write bookmarks`, async () => {
    const h = await setup();
    if (kind !== 'no session') {
      h.begin();
      await h.document.fire('dragover', h.event('C', 0.9));
      await h.advance(16);
    }
    const drop = h.event('C', 0.9);
    if (kind === 'external payload') drop.dataTransfer.getData = () => 'external text';
    if (kind === 'outside grid') { drop.clientX = 900; drop.target = h.document.body; }
    if (kind === 'source slot') Object.assign(drop, h.event('A'));
    if (kind === 'side panel') {
      const panel = new DragElement(h.clock);
      panel.id = 'drag-move-panel';
      h.document.body.appendChild(panel);
      drop.target = panel;
    }
    await h.document.fire('drop', drop);
    await h.advance(1000);
    assert.equal(h.moves.length, 0);
    if (kind === 'no session') assert.equal(drop.prevented, false);
    else h.assertIdle();
  });
}

for (const [panelId, action, payload] of [
  ['drag-move-panel', 'card:drop', { draggedId: 'A', targetId: 'F', action: 'into' }],
  ['drag-delete-zone', 'card:requestDelete', { id: 'A', isFolder: false }]
]) {
  test(`${panelId} keeps its drag session through the capture-to-target microtask checkpoint`, async () => {
    const h = await setup();
    const panel = new DragElement(h.clock);
    panel.id = panelId;
    const child = new DragElement(h.clock);
    panel.appendChild(child);
    h.document.body.appendChild(panel);
    h.begin();
    await h.document.fire('drop', h.event('A', 0.5, { target: child }));
    // Native dispatch runs microtasks between the document capture listener and
    // the side panel listener; dispatchEvent alone does not reproduce that gap.
    await h.flush();
    assert.equal(h.controller.session?.id, 'A', 'the side panel must still be able to read its source');
    assert.equal(h.emitted.some(([name]) => name === 'drag:sessionEnd'), false);
    h.EventBus.emit(action, payload);
    await h.advance(0);
    assert.deepEqual(h.emitted.slice(-2).map(([name]) => name), [action, 'drag:sessionEnd']);
    await h.advance(180);
    h.assertIdle();
  });
}

test('cleanup from a side drop cannot cancel a subsequent drag session', async () => {
  const h = await setup();
  const panel = new DragElement(h.clock);
  panel.id = 'drag-move-panel';
  h.document.body.appendChild(panel);
  h.begin();
  await h.document.fire('drop', h.event('A', 0.5, { target: panel }));
  h.begin('B');
  await h.advance(0);
  assert.equal(h.controller.session?.id, 'B');
  h.controller.cancel();
  await h.advance(180);
  h.assertIdle();
});

test('a new drag is declined while its predecessor is being saved without leaving source styles behind', async () => {
  const gate = deferred();
  const h = await setup({ move: () => gate.promise });
  h.begin();
  await h.document.fire('dragover', h.event('C', 0.9));
  await h.advance(16);
  const operation = h.document.fire('drop', h.event('C', 0.9));
  await h.flush();
  h.begin('B');
  assert.equal(h.controller.session, null);
  assert.equal(h.controller.saving, true);
  assert.equal(h.cards.get('B').element.classList.contains('is-dragging'), false);
  await h.document.fire('drop', h.event('B'));
  assert.equal(h.moves.length, 1);
  gate.resolve(true);
  await operation;
  await h.advance(180);
  h.assertIdle();
});

test('reduced motion keeps the same preview and drop behavior with no animation tween or lingering pause', async () => {
  const h = await setup({ reducedMotion: true });
  h.begin();
  await h.document.fire('dragover', h.event('C', 0.9));
  await h.advance(16);
  assert.equal(h.controller.duration(), 0);
  assert.equal(h.cards.get('B').element.style.transition, 'none');
  assert.equal(h.cards.get('B').element.style.transform, 'translate(-140px, 0px)');
  assert.equal(h.cards.get('A').element.style.transform || '', '');
  await h.document.fire('drop', h.event('C', 0.9));
  await h.flush();
  assert.equal(h.moves.length, 1);
  assert.equal([...h.cards.values()].flatMap(card => card.element.animationCalls).length, 0);
  h.assertIdle();
});

test('pickup creates a floating card without showing a redundant placeholder at origin', async () => {
  const h = await setup();
  h.begin('A');
  assert.equal(h.overlays('.drag-floating-card').length, 1);
  assert.equal(h.controller.session.zoneState, 'pickup');
  assert.equal(h.overlays('.grid-drop-placeholder').length, 0);
  h.controller.cancel();
  await h.advance(250);
  h.assertIdle();
});

test('crossing central zones keeps already-shifted neighbors steady without snap-back', async () => {
  const h = await setup();
  h.begin('A');
  await h.document.fire('dragover', h.event('F'));
  await h.advance(900);
  assert.equal(h.controller.session.zoneState, 'central-ready');
  assert.equal(h.controller.ghost.mode, 'absorb');
  assert.equal(h.cards.get('B').element.style.transform, 'translate3d(-140.00px, 0.00px, 0)', 'B should stay shifted left without snapping back');
  assert.equal(h.cards.get('F').element.style.transform, 'translate3d(0.00px, 0.00px, 0)', 'target folder F must stay locked in its original slot');
  assert.equal(h.overlays('.grid-drop-placeholder').length, 0);
  h.controller.cancel();
  await h.advance(250);
  h.assertIdle();
});

test('returning over the source slot restores neighbor positions and hides placeholder', async () => {
  const h = await setup();
  h.begin('A');
  await h.document.fire('dragover', h.event('C', 0.9));
  await h.advance(900);
  assert.equal(h.overlays('.grid-drop-placeholder').length, 1);
  await h.document.fire('dragover', h.event('A', 0.5));
  await h.advance(900);
  assert.equal(h.controller.session.zoneState, 'pickup');
  assert.equal(h.cards.get('B').element.style.transform, 'translate3d(0.00px, 0.00px, 0)');
  assert.equal(h.overlays('.grid-drop-placeholder').length, 0);
  h.controller.cancel();
  await h.advance(250);
  h.assertIdle();
});

test('hovering side zones resets neighbor shifts, hides placeholder, and switches floating card mode', async () => {
  const h = await setup();
  const deleteZone = new DragElement(h.clock);
  deleteZone.id = 'drag-delete-zone';
  const movePanel = new DragElement(h.clock);
  movePanel.id = 'drag-move-panel';
  h.document.body.appendChild(deleteZone);
  h.document.body.appendChild(movePanel);

  h.begin('A');
  await h.document.fire('dragover', h.event('C', 0.9));
  await h.advance(900);
  await h.document.fire('dragover', h.event('C', 0.9, { target: deleteZone }));
  await h.advance(900);
  assert.equal(h.controller.session.zoneState, 'side-delete');
  assert.equal(h.controller.ghost.mode, 'delete');
  assert.equal(h.overlays('.grid-drop-placeholder').length, 0);
  assert.equal(h.cards.get('B').element.style.transform, 'translate3d(0.00px, 0.00px, 0)');

  await h.document.fire('dragover', h.event('A', 0.1, { target: movePanel }));
  await h.advance(16);
  assert.equal(h.controller.session.zoneState, 'side-move');
  assert.equal(h.controller.ghost.mode, 'move');
  h.controller.cancel(true);
  await h.advance(180);
  h.assertIdle();
});

test('pointer-driven dragmove and dragdrop reorder cards without HTML5 dataTransfer', async () => {
  const h = await setup();
  h.begin('A', { pointerDriven: true });
  const move = h.event('C', 0.9);
  delete move.dataTransfer;
  h.EventBus.emit('card:dragmove', move);
  await h.advance(900);
  assert.equal(h.overlays('.grid-drop-placeholder').length, 1);
  assert.equal(h.cards.get('B').element.style.transform, 'translate3d(-140.00px, 0.00px, 0)');
  h.EventBus.emit('card:dragdrop', move);
  await h.flush();
  await h.advance(250);
  assert.deepEqual(h.moves, [{ draggedId: 'A', targetId: 'C', action: 'after' }]);
  h.assertIdle();
});

test('detachGhost hands off live floating card to external grid session', async () => {
  const h = await setup();
  h.begin('A');
  const ghost = h.controller.detachGhost();
  assert.ok(ghost);
  h.controller.finish(true);
  h.controller.beginExternal('A', false, { ghost });
  assert.equal(h.controller.ghost, ghost);
  assert.equal(h.controller.session.external, true);
  h.controller.cancel(true);
  await h.advance(180);
  h.assertIdle();
});

test('floating card keeps fixed positioning and idle sibling controllers do not clear body drag state', async () => {
  const h = await setup();
  const gridCss = await readFile(new URL('../css/modules/grid.css', import.meta.url), 'utf8');
  assert.match(gridCss, /\.bookmark-card\.drag-floating-card\s*\{[^}]*position:\s*fixed;/s);

  const otherGrid = new DragElement(h.clock);
  const otherController = new h.controller.constructor({
    grid: otherGrid,
    cards: new Map(),
    isLoading: false,
    moveCard: async () => true
  });

  h.begin('A', { pointerDriven: true });
  assert.equal(h.controller.ghost.element.style.position, 'fixed');
  assert.equal(h.document.body.classList.contains('is-card-dragging'), true);
  assert.equal(Boolean(otherController.session), false);

  h.controller.cancel(true);
  await h.advance(180);
  assert.equal(h.document.body.classList.contains('is-card-dragging'), false);
  h.assertIdle();
});

test('pointer card:dragdrop on side zones defers cleanup or fades out when sideZoneHandled is set', async () => {
  const h = await setup();
  const movePanel = new DragElement(h.clock);
  movePanel.id = 'drag-move-panel';
  h.document.body.appendChild(movePanel);

  // 未标记 sideZoneHandled 时不立即发射 drag:sessionEnd，等待异步收尾或 card:dragend
  h.begin('A', { pointerDriven: true });
  const unflaggedDrop = h.event('A', 0.5, { target: movePanel });
  delete unflaggedDrop.dataTransfer;
  h.EventBus.emit('card:dragdrop', unflaggedDrop);
  assert.equal(h.controller.session?.id, 'A');
  assert.equal(h.emitted.some(([name]) => name === 'drag:sessionEnd'), false);
  await h.advance(200);
  h.assertIdle();

  // 标记 sideZoneHandled 时立即以 sideDropped = true 走 fadeOut 收尾
  h.emitted.length = 0;
  h.begin('A', { pointerDriven: true });
  const ghost = h.controller.ghost;
  const handledDrop = h.event('A', 0.5, { target: movePanel, sideZoneHandled: true });
  delete handledDrop.dataTransfer;
  h.EventBus.emit('card:dragdrop', handledDrop);
  assert.equal(h.controller.session, null);
  assert.equal(h.emitted.some(([name]) => name === 'drag:sessionEnd'), true);
  assert.ok(ghost.element.animationCalls.some(anim => anim.options.duration === 150));
  await h.advance(200);
  h.assertIdle();
});

test('finish with emitSessionEnd false hands off without emitting drag:sessionEnd', async () => {
  const h = await setup();
  h.begin('A', { pointerDriven: true });
  const ghost = h.controller.detachGhost();
  h.controller.finish(true, { emitSessionEnd: false });
  assert.equal(h.emitted.some(([name]) => name === 'drag:sessionEnd'), false);
  assert.equal(h.controller.session, null);
  assert.equal(h.document.body.classList.contains('is-card-dragging'), false);
  ghost?.destroy?.();
  h.assertCleared();
});
