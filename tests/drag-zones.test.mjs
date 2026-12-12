import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { containsRoundedPoint } from '../core/DropTargetGeometry.js';
import { getCentralHoldOrder, getExternalPreviewOrder, getPreviewOrder, hitTestSlots } from '../core/DragOrder.js';
import { DEFAULT_SPRING, stepSpring2D } from '../core/SpringPhysics.js';
import DragFloatingCard from '../components/DragFloatingCard.js';
import { Element, deferred } from './helpers/grid-harness.mjs';
import { t } from '../core/i18n.js';


class PanelElement extends Element {
  closest(selector) {
    for (let node = this; node; node = node.parentElement) {
      if (selector.startsWith('.') && node.classList.contains(selector.slice(1))) return node;
    }
    return null;
  }
  getBoundingClientRect() { return this.rect; }
  fire(name, event) { for (const listener of this.listeners.get(name) || []) listener(event); }
  prepend(child) { this.insertBefore(child, this.firstChild); }
  click() { if (!this.disabled) super.click(); }
}

async function setup() {
  const elements = new Map();
  const make = id => { const element = new PanelElement(); element.id = id; elements.set(id, element); return element; };
  const move = make('drag-move-panel');
  move.rect = { left: 16, top: 88, right: 276, bottom: 784 };
  const tree = make('drag-folder-tree');
  tree.rect = { left: 17, top: 140, right: 275, bottom: 783 };
  move.appendChild(tree);
  const folder = new PanelElement();
  folder.className = 'drag-folder-item';
  folder.dataset.id = 'F';
  tree.appendChild(folder);
  const remove = make('drag-delete-zone');
  remove.rect = { left: 744, top: 88, right: 984, bottom: 784 };
  const dialog = make('delete-confirm-dialog');
  dialog.classList.add('hidden');
  const cancel = new PanelElement();
  const overlay = new PanelElement();
  const heading = new PanelElement('h3');
  const footer = new PanelElement();
  dialog.querySelector = selector => selector === '.dialog-overlay' ? overlay : selector === '.dialog-footer' ? footer : selector === '.dialog-header h3' ? heading : cancel;
  dialog.querySelectorAll = () => [cancel];
  const confirm = make('delete-confirm-btn');
  const message = make('delete-confirm-message');
  footer.append(cancel, confirm);
  const menuTrigger = make('menu-trigger');
  menuTrigger.connected = true;

  const document = new PanelElement();
  document.getElementById = id => elements.get(id);
  document.createElement = () => new PanelElement();
  const grid = new PanelElement();
  grid.connected = true;
  document.querySelectorAll = selector => selector === '#bookmark-grid > .bookmark-card, #bookmark-grid > .grid-create-card'
    ? grid.children.filter(child => child.classList.contains('bookmark-card') || child.classList.contains('grid-create-card')) : [];
  const handlers = new Map();
  const emitted = [];
  const EventBus = {
    on(name, listener) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(listener);
    },
    emit(name, payload) {
      emitted.push([name, structuredClone(payload)]);
      for (const listener of handlers.get(name) || []) listener(payload);
    }
  };
  let now = 0;
  let sequence = 0;
  const timers = new Map();
  const setTimeout = (callback, delay) => {
    const id = ++sequence;
    timers.set(id, { callback, at: now + delay });
    return id;
  };
  const clearTimeout = id => timers.delete(id);
  const advance = amount => {
    now += amount;
    for (const [id, timer] of [...timers]) {
      if (timer.at <= now) { timers.delete(id); timer.callback(); }
    }
  };
  const bookmarkStore = { getNode: async id => ({ id, title: '当前文件夹', children: [] }), countDescendants: () => 11 };
  const windowListeners = new Map();
  const window = {
    innerWidth: 1000,
    matchMedia: () => ({ matches: false }),
    addEventListener(name, listener) { if (!windowListeners.has(name)) windowListeners.set(name, []); windowListeners.get(name).push(listener); },
    removeEventListener() {}
  };
  window.fire = (name, event) => { for (const listener of windowListeners.get(name) || []) listener({ target: document, ...event }); };
  const context = vm.createContext({
    document, window, EventBus, containsRoundedPoint,
    BookmarkStore: bookmarkStore,
    getComputedStyle: element => ({ display: 'flex', visibility: 'visible', opacity: element.opacity ?? '1', borderTopLeftRadius: '18px' }),
    setTimeout, clearTimeout,
    requestAnimationFrame: callback => setTimeout(callback, 16), cancelAnimationFrame: clearTimeout,
    t, applyTranslations() {}, initI18n: async () => 'en'
  });
  const source = await readFile(new URL('../main.js', import.meta.url), 'utf8');
  vm.runInContext(source.replace(/^import .*;\r?\n/gm, '')
    .replace(/new App\(\);\s*$/, 'globalThis.App = App;'), context);
  const app = Object.create(context.App.prototype);
  app.grid = { cards: new Map() };
  const deleteMessages = [];
  app._getDeleteConfirmMessage = async (...args) => { deleteMessages.push(args); return '确认删除'; };
  app.bindDragZones();
  const start = (id = 'A', isFolder = false) => EventBus.emit('card:dragstart', { id, isFolder });
  const event = (target, x, y, id = 'A') => ({
    target, clientX: x, clientY: y,
    dataTransfer: { dropEffect: 'none', getData: () => id },
    preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }
  });
  const status = footer.children[0];
  const retry = footer.children.find(child => child.textContent === '重试');
  return { app, actualDeleteMessage: context.App.prototype._getDeleteConfirmMessage, bookmarkStore, deleteMessages, move, tree, folder, remove, dialog, cancel, confirm, message, retry, status, document, window, EventBus, emitted, start, event, advance, grid, menuTrigger };
}

test('delete requires the visible rounded surface, excluding margins and clipped corners', async () => {
  const h = await setup();
  for (const [x, y] of [[990, 436], [864, 80], [864, 790], [745, 89], [983, 783]]) {
    h.start();
    h.remove.classList.add('visible');
    const event = h.event(h.remove, x, y);
    h.remove.fire('dragover', event);
    assert.equal(h.remove.classList.contains('over'), false);
    assert.equal(event.dataTransfer.dropEffect, 'none');
    h.remove.fire('drop', event);
  }
  assert.equal(h.emitted.some(([name]) => name === 'card:requestDelete'), false);
});

test('valid deletion requests confirmation without directly deleting', async () => {
  const h=await setup(); h.start('A',true); h.remove.classList.add('visible');
  const event=h.event(h.remove,864,436); h.remove.fire('dragover',event);
  assert.equal(h.remove.classList.contains('over'),true); h.remove.fire('drop',event);
  assert.deepEqual(h.emitted.filter(([name])=>name==='card:requestDelete'),[['card:requestDelete',{id:'A',isFolder:true}]]);
  assert.equal(h.emitted.some(([name])=>name==='card:delete'),false);
});
test('move uses the same painted boundary while preserving the folder event contract', async () => {
  const h = await setup();
  for (const [x, y] of [[8, 170], [20, 89], [280, 170]]) {
    h.start();
    h.move.classList.add('visible');
    h.tree.fire('drop', h.event(h.folder, x, y));
  }
  assert.equal(h.emitted.some(([name]) => name === 'card:drop'), false);
  h.start();
  h.move.classList.add('visible');
  h.tree.fire('drop', h.event(h.folder, 100, 170));
  assert.deepEqual(h.emitted.filter(([name]) => name === 'card:drop'), [
    ['card:drop', { draggedId: 'A', targetId: 'F', action: 'into' }]
  ]);
});

test('24px exit buffer keeps a panel open but never enlarges its accepted drop area', async () => {
  const h = await setup();
  h.start();
  h.remove.classList.add('visible');
  h.document.fire('dragover', h.event(h.document, 990, 436));
  assert.equal(h.remove.classList.contains('visible'), true);
  h.remove.fire('drop', h.event(h.remove, 990, 436));
  assert.equal(h.emitted.some(([name]) => name === 'card:requestDelete'), false);
});

test('the delete zone appears on the first edge dragover while the folder panel keeps its delay', async () => {
  const h = await setup();
  h.start();
  h.document.fire('dragover', h.event(h.document, 990, 436));
  assert.equal(h.remove.classList.contains('visible'), true);
  assert.equal(h.move.classList.contains('visible'), false);
  h.document.fire('dragover', h.event(h.document, 10, 436));
  h.advance(69);
  assert.equal(h.move.classList.contains('visible'), false);
  assert.equal(h.remove.classList.contains('visible'), false);
  h.advance(1);
  assert.equal(h.move.classList.contains('visible'), true);
  h.EventBus.emit('drag:sessionEnd');
  assert.equal(h.remove.classList.contains('visible'), false);
  assert.equal(h.move.classList.contains('visible'), false);
});

test('a drop whose hit test landed on a lower element still counts while the pointer is inside the zone', async () => {
  const h = await setup();
  h.app.grid.cards.set('A', { isFolder: true, data: { title: '待删除的文件夹' } });
  h.start('A', true);
  h.remove.classList.add('visible');
  const event = h.event(h.document, 864, 436);
  h.remove.fire('drop', event);
  assert.deepEqual(h.emitted.filter(([name]) => name === 'card:requestDelete'), [
    ['card:requestDelete', { id: 'A', isFolder: true }]
  ]);
  assert.equal(event.prevented, true);
});

test('a drag released inside the zone without a drop event still asks for confirmation once', async () => {
  const h = await setup();
  h.app.grid.cards.set('A', { isFolder: true, data: { title: '待删除的文件夹' } });
  h.start('A', true);
  h.remove.classList.add('visible');
  h.remove.fire('dragover', h.event(h.remove, 864, 436));
  h.document.fire('dragend', h.event(h.document, 864, 436));
  assert.deepEqual(h.emitted.filter(([name]) => name === 'card:requestDelete'), [
    ['card:requestDelete', { id: 'A', isFolder: true }]
  ]);
  h.document.fire('dragend', h.event(h.document, 864, 436));
  assert.equal(h.emitted.filter(([name]) => name === 'card:requestDelete').length, 1);
});

test('a drag that leaves the zone before release never asks for deletion through the dragend fallback', async () => {
  const h = await setup();
  h.start();
  h.remove.classList.add('visible');
  h.remove.fire('dragover', h.event(h.remove, 864, 436));
  h.document.fire('dragover', h.event(h.document, 400, 436));
  h.document.fire('dragend', h.event(h.document, 400, 436));
  assert.equal(h.emitted.some(([name]) => name === 'card:requestDelete'), false);
});

test('a drag canceled with Escape never asks for deletion through the dragend fallback', async () => {
  const h = await setup();
  h.start();
  h.remove.classList.add('visible');
  h.remove.fire('dragover', h.event(h.remove, 864, 436));
  h.document.fire('keydown', { key: 'Escape' });
  h.document.fire('dragend', h.event(h.document, 864, 436));
  assert.equal(h.emitted.some(([name]) => name === 'card:requestDelete'), false);
});

test('hidden, transparent, stale-source, and canceled panels cannot request deletion', async () => {
  const h = await setup();
  h.start();
  h.remove.fire('drop', h.event(h.remove, 864, 436));
  h.start();
  h.remove.classList.add('visible');
  h.remove.opacity = '0';
  h.remove.fire('drop', h.event(h.remove, 864, 436));
  h.remove.opacity = '1';
  h.start();
  h.remove.classList.add('visible');
  h.remove.fire('drop', h.event(h.remove, 864, 436, 'old-source'));
  h.EventBus.emit('drag:sessionEnd');
  h.remove.classList.add('visible');
  h.remove.fire('drop', h.event(h.remove, 864, 436));
  assert.equal(h.emitted.some(([name]) => name === 'card:requestDelete'), false);
});

async function setupPointerIntegration({ controllerFirst = false } = {}) {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  const setTimeout = (callback, delay = 0) => {
    const id = ++seq;
    timers.set(id, { callback, at: now + Math.max(0, delay) });
    return id;
  };
  const clearTimeout = id => timers.delete(id);
  const advance = async (amount) => {
    const until = now + amount;
    while (true) {
      const next = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!next) break;
      timers.delete(next[0]);
      now = next[1].at;
      next[1].callback(now);
    }
    now = until;
    for (let i = 0; i < 6; i++) await Promise.resolve();
  };

  class IntegrationElement extends PanelElement {
    constructor(tag = 'div') {
      super(tag);
      this.animationCalls = [];
    }
    closest(selector) {
      for (let node = this; node; node = node.parentElement) {
        if (selector.split(',').some(sel => {
          const s = sel.trim();
          return s.startsWith('.') ? node.classList.contains(s.slice(1)) : s === `#${node.id}`;
        })) return node;
      }
      return null;
    }
    animate(keyframes, options) {
      const d = deferred();
      const timer = setTimeout(() => d.resolve(), options.duration);
      const anim = { keyframes, options, finished: d.promise, cancel: () => { clearTimeout(timer); d.reject(new Error('cancelled')); } };
      this.animationCalls.push(anim);
      return anim;
    }
    cloneNode(deep = false) {
      const copy = new IntegrationElement(this.tagName);
      copy.className = this.className;
      copy.rect = this.rect ? { ...this.rect } : undefined;
      if (deep) {
        for (const child of this.children) copy.appendChild(child.cloneNode(true));
      }
      return copy;
    }
    replaceChildren(...nodes) {
      this.children = [];
      for (const node of nodes) this.appendChild(node);
    }
    removeAttribute(name) { if (name === 'id') this.id = ''; }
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

  const elements = new Map();
  const make = id => { const el = new IntegrationElement(); el.id = id; elements.set(id, el); return el; };
  const body = new IntegrationElement('body');
  body.connected = true;
  const grid = make('bookmark-grid');
  grid.rect = { left: 280, top: 100, right: 720, bottom: 260, width: 440, height: 160 };
  body.appendChild(grid);

  const move = make('drag-move-panel');
  move.rect = { left: 16, top: 88, right: 276, bottom: 784, width: 260, height: 696 };
  const tree = make('drag-folder-tree');
  tree.rect = { left: 17, top: 140, right: 275, bottom: 783, width: 258, height: 643 };
  move.appendChild(tree);
  const folderItem = new IntegrationElement();
  folderItem.className = 'drag-folder-item';
  folderItem.dataset.id = 'F';
  tree.appendChild(folderItem);
  body.appendChild(move);

  const remove = make('drag-delete-zone');
  remove.rect = { left: 744, top: 88, right: 984, bottom: 784, width: 240, height: 696 };
  body.appendChild(remove);

  const document = new IntegrationElement();
  document.body = body;
  document.hidden = false;
  document.getElementById = id => elements.get(id);
  document.createElement = tag => new IntegrationElement(tag);
  document.querySelectorAll = () => [];

  const windowListeners = new Map();
  const window = {
    innerWidth: 1000,
    matchMedia: () => ({ matches: false }),
    addEventListener(name, listener) {
      if (!windowListeners.has(name)) windowListeners.set(name, []);
      windowListeners.get(name).push(listener);
    },
    removeEventListener() {}
  };

  const handlers = new Map();
  const emitted = [];
  const EventBus = {
    on(name, listener) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(listener);
      return () => {
        const list = handlers.get(name);
        if (list) handlers.set(name, list.filter(fn => fn !== listener));
      };
    },
    emit(name, payload) {
      emitted.push([name, payload]);
      for (const listener of [...(handlers.get(name) || [])]) listener(payload);
    }
  };

  const cards = new Map(['A', 'B'].map((id, index) => {
    const el = new IntegrationElement();
    el.rect = { left: 280 + index * 140, top: 100, right: 400 + index * 140, bottom: 220, width: 120, height: 120 };
    el.dataset.id = id;
    el.className = 'bookmark-card';
    grid.appendChild(el);
    return [id, { element: el, isFolder: false, setInteractionPaused(v) { this.paused = v; } }];
  }));
  const moves = [];
  const owner = { grid, cards, isLoading: false, moveCard: payload => { moves.push(payload); return Promise.resolve(true); } };

  const context = vm.createContext({
    document, window, EventBus, containsRoundedPoint,
    BookmarkStore: {
      getTree: async () => [{ id: '0', children: [{ id: 'F', title: 'Folder F', children: [] }] }],
      getRootFolderIds: async () => ({ bookmarkBar: '1', other: null })
    },
    getPreviewOrder, getExternalPreviewOrder, getCentralHoldOrder, hitTestSlots,
    DEFAULT_SPRING, stepSpring2D, DragFloatingCard,
    performance: { now: () => now },
    getComputedStyle: element => ({
      display: 'flex', visibility: 'visible', opacity: element.opacity ?? '1',
      borderTopLeftRadius: '18px',
      getPropertyValue: key => ({ '--card-motion-duration': '180ms', '--card-motion-ease': 'cubic-bezier(0.2, 0, 0, 1)' }[key] || '')
    }),
    setTimeout, clearTimeout,
    requestAnimationFrame: callback => setTimeout(() => callback(now), 16),
    cancelAnimationFrame: clearTimeout,
    t, applyTranslations() {}, initI18n: async () => 'en'
  });

  const [mainSource, controllerSource] = await Promise.all([
    readFile(new URL('../main.js', import.meta.url), 'utf8'),
    readFile(new URL('../components/GridDragController.js', import.meta.url), 'utf8')
  ]);
  vm.runInContext(mainSource.replace(/^import .*;\r?\n/gm, '').replace(/new App\(\);\s*$/, 'globalThis.App = App;'), context);
  vm.runInContext(
    controllerSource.replace(/^import .*;\r?\n/gm, '').replace('export default class GridDragController', 'class GridDragController')
      + '\nglobalThis.GridDragController = GridDragController;',
    context
  );

  let controller;
  const app = Object.create(context.App.prototype);
  app.grid = owner;
  if (controllerFirst) {
    controller = new context.GridDragController(owner);
    app.bindDragZones();
  } else {
    app.bindDragZones();
    controller = new context.GridDragController(owner);
  }

  return { app, controller, move, tree, folderItem, remove, document, EventBus, emitted, moves, cards, advance };
}

test('pointer drag into left move panel and right delete zone emits sideZoneHandled and works', async () => {
  const h = await setupPointerIntegration({ controllerFirst: false });
  const srcEl = h.cards.get('A').element;

  // 右侧删除区
  h.EventBus.emit('card:dragstart', { id: 'A', isFolder: false, clientX: 340, clientY: 160, sourceElement: srcEl, pointerDriven: true });
  h.EventBus.emit('card:dragmove', { id: 'A', clientX: 864, clientY: 436, target: h.remove });
  const deleteDrop = { id: 'A', clientX: 864, clientY: 436, target: h.remove };
  h.EventBus.emit('card:dragdrop', deleteDrop);
  h.EventBus.emit('card:dragend', { id: 'A' });
  await h.advance(200);
  assert.equal(deleteDrop.sideZoneHandled, true);
  assert.deepEqual(structuredClone(h.emitted.filter(([name]) => name === 'card:requestDelete')), [
    ['card:requestDelete', { id: 'A', isFolder: false }]
  ]);
  assert.equal(h.moves.length, 0);
  assert.equal(h.controller.session, null);

  // 左侧移动面板
  h.emitted.length = 0;
  h.EventBus.emit('card:dragstart', { id: 'A', isFolder: false, clientX: 340, clientY: 160, sourceElement: srcEl, pointerDriven: true });
  h.EventBus.emit('card:dragmove', { id: 'A', clientX: 100, clientY: 170, target: h.folderItem });
  await h.advance(80);
  assert.equal(h.move.classList.contains('visible'), true);
  const moveDrop = { id: 'A', clientX: 100, clientY: 170, target: h.folderItem };
  h.EventBus.emit('card:dragdrop', moveDrop);
  h.EventBus.emit('card:dragend', { id: 'A' });
  await h.advance(200);
  assert.equal(moveDrop.sideZoneHandled, true);
  assert.deepEqual(structuredClone(h.emitted.filter(([name]) => name === 'card:drop')), [
    ['card:drop', { draggedId: 'A', targetId: 'F', action: 'into' }]
  ]);
  assert.equal(h.moves.length, 0);
  assert.equal(h.controller.session, null);
});

for (const controllerFirst of [false, true]) {
  test(`pointer drag integration (${controllerFirst ? 'controller-first' : 'zones-first'}) handles side move, delete, and lower-element drop`, async () => {
    const h = await setupPointerIntegration({ controllerFirst });
    const srcEl = h.cards.get('A').element;

    // 1. 删除区内部但命中测试落到下层 document（模拟快速拖入或子元素边界）
    h.EventBus.emit('card:dragstart', { id: 'A', isFolder: false, clientX: 340, clientY: 160, sourceElement: srcEl, pointerDriven: true });
    h.EventBus.emit('card:dragmove', { id: 'A', clientX: 900, clientY: 436, target: h.remove });
    const edgeDrop = { id: 'A', clientX: 745, clientY: 436, target: h.document };
    h.EventBus.emit('card:dragdrop', edgeDrop);
    h.EventBus.emit('card:dragend', { id: 'A' });
    await h.advance(200);
    assert.equal(edgeDrop.sideZoneHandled, true);
    assert.deepEqual(structuredClone(h.emitted.filter(([name]) => name === 'card:requestDelete')), [
      ['card:requestDelete', { id: 'A', isFolder: false }]
    ]);
    assert.equal(h.moves.length, 0);
    assert.equal(h.controller.session, null);

    // 2. 左侧移动面板
    h.emitted.length = 0;
    h.EventBus.emit('card:dragstart', { id: 'A', isFolder: false, clientX: 340, clientY: 160, sourceElement: srcEl, pointerDriven: true });
    h.EventBus.emit('card:dragmove', { id: 'A', clientX: 100, clientY: 170, target: h.folderItem });
    await h.advance(80);
    const moveDrop = { id: 'A', clientX: 100, clientY: 170, target: h.folderItem };
    h.EventBus.emit('card:dragdrop', moveDrop);
    h.EventBus.emit('card:dragend', { id: 'A' });
    await h.advance(200);
    assert.equal(moveDrop.sideZoneHandled, true);
    assert.deepEqual(structuredClone(h.emitted.filter(([name]) => name === 'card:drop')), [
      ['card:drop', { draggedId: 'A', targetId: 'F', action: 'into' }]
    ]);
    assert.equal(h.moves.length, 0);
    assert.equal(h.controller.session, null);
  });
}
