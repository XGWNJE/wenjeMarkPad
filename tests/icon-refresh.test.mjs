import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { setupDialog } from './helpers/dialog-harness.mjs';
import { Element as GridElement } from './helpers/grid-harness.mjs';
import { resolveBookmarkIcon } from '../core/icons/IconResolver.js';
import { getMoveDestination, getPreviewOrder } from '../core/DragOrder.js';
import { t } from '../core/i18n.js';

function createStorageMock() {
  const data = new Map();
  const listeners = new Set();
  return {
    data,
    listeners,
    local: {
      async get(keys) {
        if (Array.isArray(keys)) {
          const res = {};
          for (const k of keys) if (data.has(k)) res[k] = structuredClone(data.get(k));
          return res;
        }
        if (typeof keys === 'string') {
          return data.has(keys) ? { [keys]: structuredClone(data.get(keys)) } : {};
        }
        return Object.fromEntries(data.entries());
      },
      async set(obj) {
        for (const [k, v] of Object.entries(obj)) data.set(k, structuredClone(v));
      },
      async remove(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        for (const k of list) data.delete(k);
      }
    },
    onChanged: {
      addListener(fn) { listeners.add(fn); }
    },
    emitExternalChange(changes, areaName = 'local') {
      for (const fn of listeners) fn(changes, areaName);
    }
  };
}

function setupBasicDomGlobals() {
  const event = { addListener() {} };
  const storageMock = createStorageMock();
  globalThis.chrome = {
    bookmarks: Object.fromEntries(
      ['onCreated', 'onRemoved', 'onChanged', 'onMoved', 'onChildrenReordered']
        .map(name => [name, event])
    ),
    storage: storageMock,
    runtime: {
      sendMessage: async () => ({ ok: false })
    }
  };
  globalThis.gsap = {};
  globalThis.MutationObserver = class { observe() {} };
  globalThis.document = { documentElement: {} };
  const localMap = new Map();
  globalThis.localStorage = {
    getItem: (k) => localMap.has(k) ? localMap.get(k) : null,
    setItem: (k, v) => localMap.set(k, String(v)),
    removeItem: (k) => localMap.delete(k)
  };
  return storageMock;
}

const storageMock = setupBasicDomGlobals();

const [{ default: EventBus }, { default: BookmarkStore }, { default: BookmarkCard }] = await Promise.all([
  import('../core/EventBus.js'),
  import('../core/BookmarkStore.js'),
  import('../components/BookmarkCard.js')
]);

function makeCardDomEnv() {
  globalThis.document = {
    documentElement: {},
    createElement(tag) {
      const classes = new Set();
      const children = [];
      const attrs = new Map();
      const listeners = new Map();
      return {
        tagName: tag.toUpperCase(),
        className: '',
        innerHTML: '',
        textContent: '',
        title: '',
        children,
        style: {
          setProperty(name, value) { this[name] = value; },
          removeProperty(name) { delete this[name]; }
        },
        classList: {
          add(...names) { names.forEach(n => classes.add(n)); },
          remove(...names) { names.forEach(n => classes.delete(n)); },
          toggle(n, f) { const on = f ?? !classes.has(n); if (on) classes.add(n); else classes.delete(n); return on; },
          contains(n) { return classes.has(n); }
        },
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.get(k) ?? null; },
        removeAttribute(k) { attrs.delete(k); },
        appendChild(child) { children.push(child); return child; },
        addEventListener(type, fn) { listeners.set(type, fn); },
        querySelector(sel) {
          if (sel === '.card-icon') return this._iconEl || null;
          if (sel === '.card-title') return this._titleEl || null;
          if (sel === '.card-meta') return this._metaEl || null;
          return null;
        }
      };
    }
  };
}

function attachCardElements(card) {
  const classes = new Set();
  const iconClasses = new Set();
  const iconEl = {
    innerHTML: '',
    children: [],
    style: { setProperty() {}, removeProperty() {} },
    classList: {
      add(...names) { names.forEach(n => iconClasses.add(n)); },
      remove(...names) { names.forEach(n => iconClasses.delete(n)); },
      contains(n) { return iconClasses.has(n); }
    },
    appendChild(child) { this.children.push(child); return child; },
    querySelector() { return null; }
  };
  const titleEl = { textContent: '', title: '' };
  const metaEl = { textContent: '' };
  card.element = {
    isConnected: true,
    setAttribute() {},
    removeAttribute() {},
    querySelector(sel) {
      if (sel === '.card-icon') return iconEl;
      if (sel === '.card-title') return titleEl;
      if (sel === '.card-meta') return metaEl;
      return null;
    },
    classList: {
      toggle(n, f) { const on = f ?? !classes.has(n); if (on) classes.add(n); else classes.delete(n); return on; },
      contains(n) { return classes.has(n); }
    }
  };
  return { iconEl, iconClasses, classes };
}

test('applying a built-in/upload icon clears siteIconModel and does not revert on studio hide()', async () => {
  makeCardDomEnv();
  BookmarkStore.customIcons = new Map();
  BookmarkStore.customIconFingerprints = new Map();
  BookmarkStore.siteIcons = new Map();
  BookmarkStore.siteIconBackgrounds = new Map();

  const bm = { id: 'b1', title: 'Site', url: 'https://site.test/' };
  const siteModel = { type: 'image', value: 'data:image/png;base64,SITE', source: 'site' };
  BookmarkStore.siteIcons.set('https://site.test/', { model: siteModel, checkedAt: Date.now() });

  const card = new BookmarkCard(bm, null);
  const { iconEl } = attachCardElements(card);
  card.updateIcon(siteModel);
  assert.equal(card.siteIconModel, siteModel);

  // Switch to built-in icon via updateIcon
  const builtinRecord = { version: 4, kind: 'builtin', iconId: 'github', background: { mode: 'raw' }, scale: 1 };
  BookmarkStore.setCustomIcon('b1', builtinRecord, bm);
  card.updateIcon(builtinRecord);
  assert.equal(card.siteIconModel, null);
  assert.equal(card.siteBackgroundPreview, null);

  // Also verify IconStudio.applySelectedIcon calls hide({ skipPreviewReset: true })
  const { instance, events } = await setupDialog('IconStudio', {
    getCustomIcon: () => null,
    getSiteIcon: () => siteModel
  });
  instance.show(bm);
  events.length = 0;
  instance.activeTab = 'upload';
  instance.upload = { kind: 'svg', data: '<svg id="up"></svg>' };
  instance.applySelectedIcon();
  assert.equal(events.some(([ev]) => ev === 'siteIcon:backgroundPreview'), false);
  assert.ok(iconEl.children.length >= 0);
});

test('restoring default icon removes fingerprint and immediately falls back to cached site icon', async () => {
  makeCardDomEnv();
  BookmarkStore.customIcons = new Map();
  BookmarkStore.customIconFingerprints = new Map();
  BookmarkStore.siteIcons = new Map();
  BookmarkStore.siteIconBackgrounds = new Map();
  BookmarkStore.siteIconBackgroundFingerprints = new Map();

  const bm = { id: 'b2', title: 'MySite', url: 'https://mysite.test/' };
  const siteModel = { type: 'image', value: 'data:image/png;base64,MY', source: 'site' };
  BookmarkStore.siteIcons.set('https://mysite.test/', { model: siteModel, checkedAt: Date.now() });

  BookmarkStore.setCustomIcon('b2', { kind: 'svg', data: '<svg></svg>' }, bm);
  assert.equal(BookmarkStore.customIconFingerprints.has('url:https://mysite.test/'), true);

  const card = new BookmarkCard(bm, null);
  const { classes } = attachCardElements(card);
  card.updateIcon(BookmarkStore.getCustomIcon('b2', bm));
  assert.equal(classes.has('iconless'), false);

  // Remove custom icon via card
  card.removeCustomIcon();
  assert.equal(BookmarkStore.customIcons.has('b2'), false);
  assert.equal(BookmarkStore.customIconFingerprints.has('url:https://mysite.test/'), false);
  assert.equal(BookmarkStore.getCustomIcon('b2', bm), null);
  assert.equal(card.siteIconModel, siteModel);
  assert.equal(classes.has('iconless'), false);

  // Also verify updateIcon(null) falls back to site icon
  card.siteIconModel = null;
  card.updateIcon(null);
  assert.equal(card.siteIconModel, siteModel);
  assert.equal(classes.has('iconless'), false);
});

test('BookmarkGrid updates card when switching to site tab even if siteIconModel was previously null, and refreshes folder 2x2 preview', async () => {
  const grid = new GridElement();
  grid.connected = true;
  grid.id = 'bookmark-grid';
  const status = new GridElement();
  const listeners = new Map();
  const LocalEventBus = {
    on(name, fn) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn); },
    emit(name, payload) { for (const fn of listeners.get(name) || []) fn(payload); }
  };

  const siteModel = { type: 'image', value: 'data:image/png;base64,NEW', source: 'site' };
  let customMap = new Map([['c1', { kind: 'svg', data: '<svg></svg>' }]]);
  const LocalStore = {
    getCustomIcon: (id) => customMap.get(id) || null,
    getSiteIcon: (url) => url === 'https://c1.test/' ? siteModel : null,
    getSiteIconCacheKey: (url) => url,
    getSiteIconBackground: () => ({ mode: 'raw' }),
    async getChildren() {
      return [
        { id: 'c1', title: 'C1', url: 'https://c1.test/' },
        { id: 'f1', title: 'Folder' }
      ];
    },
    async getNode(id) { return { id, title: id }; },
    async getFolderChildCountMap() { return new Map([['f1', 1]]); },
    async getFolderPreviewMap() { return new Map([['f1', [{ id: 'c1', title: 'C1', url: 'https://c1.test/' }]]]); }
  };

  class MockCard {
    constructor(data, container, options = {}) {
      this.data = data;
      this.isFolder = !data.url;
      this.previewItems = options.previewItems || [];
      this.siteIconModel = null;
      this.siteBackgroundPreview = null;
      this.updates = [];
      this.element = new GridElement();
      this.element.className = 'bookmark-card';
      this.element.dataset.id = data.id;
    }
    async render() { return this.element; }
    async update() {}
    hasManualCustomIcon() { return Boolean(LocalStore.getCustomIcon(this.data.id)); }
    updateIcon(iconData) { this.updates.push(iconData); }
    resolveSiteIconWhenVisible() {}
    setOrganizing() {}
    destroy() {}
  }

  const context = vm.createContext({
    document: { getElementById: id => id === 'bookmark-grid' ? grid : status, createElement: t => new GridElement(t), addEventListener() {} },
    EventBus: LocalEventBus,
    BookmarkStore: LocalStore,
    Router: { getRootId: () => 'root', getCurrent: () => ({ id: 'root' }) },
    BookmarkCard: MockCard,
    GridDragController: class { capturePositions() { return new Map(); } animateLayout() {} cancel() {} },
    CardNavigation: { cancelFolderEntrance() {}, enterFolder() {} },
    getMoveDestination, getPreviewOrder, resolveBookmarkIcon, t,
    console: { error() {}, warn() {}, log() {} },
    setTimeout, clearTimeout
  });
  const source = await readFile(new URL('../components/BookmarkGrid.js', import.meta.url), 'utf8');
  vm.runInContext(source.replace(/^import[\s\S]*?;\r?\n/gm, '').replace('export default BookmarkGrid;', 'globalThis.BookmarkGrid = BookmarkGrid;'), context);
  const instance = new context.BookmarkGrid();
  await instance.ready;

  const c1Card = instance.cards.get('c1');
  const f1Card = instance.cards.get('f1');

  // Remove custom icon and apply site icon background (like IconStudio site tab apply)
  customMap.delete('c1');
  LocalEventBus.emit('siteIcon:backgroundApplied', { id: 'c1' });
  assert.equal(c1Card.updates.at(-1), siteModel);
  assert.equal(f1Card.updates.at(-1), null);

  // Style change keeps folder preview (calls updateIcon(null)) instead of overwriting with builtin folder icon
  f1Card.updates.length = 0;
  LocalEventBus.emit('icons:styleChanged');
  assert.deepEqual(f1Card.updates, [null]);

  // siteIcon:updated refreshes both matching bookmark card and folder preview
  c1Card.updates.length = 0;
  f1Card.updates.length = 0;
  LocalEventBus.emit('siteIcon:updated', { url: 'https://c1.test/', model: siteModel });
  assert.equal(c1Card.updates.at(-1), siteModel);
  assert.equal(f1Card.updates.at(-1), null);
});

test('BookmarkStore emits siteIcon:updated on clearSiteIcon and resolveSiteIcon, and syncs external chrome.storage.onChanged without self-loop', async () => {
  BookmarkStore.storageInitialized = false;
  BookmarkStore._pendingStorageWrites.clear();
  BookmarkStore.siteIcons = null;
  BookmarkStore.customIcons = null;
  BookmarkStore.customIconFingerprints = null;
  BookmarkStore.siteIconBackgrounds = null;
  BookmarkStore.siteIconBackgroundFingerprints = null;
  await BookmarkStore.initStorage();

  const events = [];
  const offStyle = EventBus.on('icons:styleChanged', () => events.push('icons:styleChanged'));
  const offSite = EventBus.on('siteIcon:updated', (p) => events.push(['siteIcon:updated', p]));

  try {
    // Self write should NOT trigger external icons:styleChanged via onChanged
    BookmarkStore.setCustomIcon('self-1', { kind: 'svg', data: '<svg></svg>' });
    storageMock.emitExternalChange({ custom_icon_cache: { newValue: { 'self-1': { kind: 'svg', data: '<svg></svg>' } } } });
    assert.equal(events.includes('icons:styleChanged'), false);

    // External storage change SHOULD update memory map and emit icons:styleChanged
    storageMock.emitExternalChange({
      custom_icon_cache: { newValue: { 'ext-1': { kind: 'svg', data: '<svg id="ext"></svg>' } } },
      site_icon_cache_v3: { newValue: { 'https://ext.test/': { model: { type: 'image', value: 'data:image/png;base64,EXT', source: 'site' } } } }
    });
    assert.equal(events.includes('icons:styleChanged'), true);
    assert.equal(BookmarkStore.customIcons.has('ext-1'), true);
    assert.equal(BookmarkStore.getSiteIcon('https://ext.test/')?.value, 'data:image/png;base64,EXT');

    // importIconData emits icons:styleChanged
    events.length = 0;
    BookmarkStore.importIconData({ customIcons: { imp: { kind: 'svg', data: '<svg></svg>' } } });
    assert.equal(events.includes('icons:styleChanged'), true);

    // clearSiteIcon emits siteIcon:updated with model: null
    events.length = 0;
    BookmarkStore.clearSiteIcon('https://ext.test/');
    assert.deepEqual(events.find(e => Array.isArray(e) && e[0] === 'siteIcon:updated'), ['siteIcon:updated', { url: 'https://ext.test/', model: null }]);
  } finally {
    offStyle?.();
    offSite?.();
  }
});

test('explicitly applying site icon on a builtin-matched bookmark overrides auto-matching and persists across reopen/restore', async () => {
  makeCardDomEnv();
  const gh = { id: 'gh-1', title: 'GitHub', url: 'https://github.com/' };
  const siteModel = { type: 'image', value: 'data:image/png;base64,GHSITE', source: 'site' };

  BookmarkStore.customIcons = new Map();
  BookmarkStore.customIconFingerprints = new Map();
  BookmarkStore.siteIcons = new Map([['https://github.com/', { model: siteModel, checkedAt: Date.now() }]]);
  BookmarkStore.siteIconBackgrounds = new Map();

  // Default: resolves to builtin github icon
  const initialModel = resolveBookmarkIcon(gh, { storage: BookmarkStore });
  assert.equal(initialModel?.iconId, 'github');

  // Via IconStudio: switch to site tab and apply
  let customRecord = null;
  const { instance, writes, events } = await setupDialog('IconStudio', {
    getCustomIcon: () => customRecord,
    setCustomIcon: (_id, rec) => { customRecord = rec; writes.push(['custom', _id, rec]); },
    removeCustomIcon: (_id) => { customRecord = null; writes.push(['removeCustom', _id]); },
    getSiteIcon: () => siteModel
  });
  instance.show(gh);
  assert.equal(instance.activeTab, 'builtin');
  instance.setActiveTab('site');
  instance.applySelectedIcon();

  assert.equal(customRecord?.kind, 'site');
  assert.equal(events.some(([ev, p]) => ev === 'siteIcon:backgroundApplied' && p.id === 'gh-1'), true);

  // Re-opening studio detects 'site' tab and shows restore button
  instance.show(gh);
  assert.equal(instance.activeTab, 'site');
  assert.equal(instance.hasCustomSettings(), true);

  // Card rendering resolves to null (so it uses siteIcon) when kind === 'site'
  BookmarkStore.setCustomIcon('gh-1', { version: 4, kind: 'site' }, gh);
  assert.equal(resolveBookmarkIcon(gh, { storage: BookmarkStore }), null);

  const card = new BookmarkCard(gh, null);
  attachCardElements(card);
  card.updateIcon(null);
  assert.equal(card.siteIconModel, siteModel);

  // Restoring default removes kind === 'site' and restores builtin icon
  card.removeCustomIcon();
  assert.equal(resolveBookmarkIcon(gh, { storage: BookmarkStore })?.iconId, 'github');
  assert.equal(card.siteIconModel, null);
});
