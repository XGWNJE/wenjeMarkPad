import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { formatDateTime, t } from '../core/i18n.js';

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');

class SyncElement {
  constructor(tagName = 'div') {
    this.tagName = tagName;
    this.children = [];
    this.parentElement = null;
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.style = {};
    this._classes = new Set();
    this._text = '';
    this.value = '';
    this.disabled = false;
    this.checked = false;
    this.classList = {
      add: (...names) => names.forEach(n => this._classes.add(n)),
      remove: (...names) => names.forEach(n => this._classes.delete(n)),
      toggle: (name, force) => {
        const shouldAdd = force === undefined ? !this._classes.has(name) : Boolean(force);
        if (shouldAdd) this._classes.add(name);
        else this._classes.delete(name);
        return shouldAdd;
      },
      contains: name => this._classes.has(name)
    };
  }
  get hidden() { return this.attributes.has('hidden'); }
  set hidden(v) { if (v) this.attributes.set('hidden', ''); else this.attributes.delete('hidden'); }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v ?? ''); }
  get innerHTML() { return this._html || this._text; }
  set innerHTML(v) {
    this._html = String(v ?? '');
    if (this._html === '') {
      this.children = [];
      this._text = '';
    }
  }
  get isConnected() { return true; }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === 'class') {
      this._classes = new Set(String(value).split(/\s+/).filter(Boolean));
    }
  }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  appendChild(child) { child.parentElement = this; this.children.push(child); return child; }
  append(...nodes) { nodes.forEach(n => this.appendChild(n)); }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  click() { return this.dispatch('click'); }
  dispatch(type, data = {}) {
    const event = {
      target: this,
      defaultPrevented: false,
      propagationStopped: false,
      ...data,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; }
    };
    for (let node = this; node; node = node.parentElement) {
      for (const fn of node.listeners.get(type) || []) fn(event);
      if (event.propagationStopped) break;
    }
    return event;
  }
  matches(selector) {
    if (selector.startsWith('.')) return this._classes.has(selector.slice(1));
    const attr = selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
    if (attr) return attr[2] === undefined ? this.attributes.has(attr[1]) : this.getAttribute(attr[1]) === attr[2];
    return selector === this.tagName;
  }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) {
      if (node.matches(selector)) return node;
    }
    return null;
  }
  querySelector(selector) {
    if (selector.startsWith('#')) {
      return this.ownerDocument?.getElementById(selector.slice(1)) || null;
    }
    for (const child of this.children) {
      if (child.matches(selector)) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }
}

function parsePage(html) {
  const document = new SyncElement('document');
  document.ownerDocument = document;
  const ids = new Map();
  const stack = [document];
  const voidTags = new Set(['meta', 'link', 'input', 'img', 'br', 'hr']);
  for (const token of html.match(/<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>|[^<]+/g) || []) {
    if (token.startsWith('<!--')) continue;
    if (token.startsWith('</')) { stack.pop(); continue; }
    if (!token.startsWith('<')) {
      stack.at(-1)._text = (stack.at(-1)._text || '') + token.trim();
      continue;
    }
    const [, tag, attributes] = token.match(/^<([a-zA-Z][\w-]*)([^>]*)>/);
    const node = new SyncElement(tag.toLowerCase());
    node.ownerDocument = document;
    for (const [, name, value] of attributes.matchAll(/([^\s=/"'>]+)(?:="([^"]*)")?/g)) {
      node.setAttribute(name, value ?? '');
    }
    if (node.attributes.has('value')) node.value = node.getAttribute('value');
    const id = node.getAttribute('id');
    if (id) ids.set(id, node);
    stack.at(-1).appendChild(node);
    if (!voidTags.has(node.tagName)) stack.push(node);
  }
  document.getElementById = id => ids.get(id) || null;
  document.createElement = tag => {
    const el = new SyncElement(tag);
    el.ownerDocument = document;
    return el;
  };
  document.activeElement = null;
  return { document, ids };
}

async function setupSyncUI(initialStatus = {}) {
  const [html, syncUiSource, busSource, iconSource] = await Promise.all([
    read('index.html'),
    read('components/SyncUI.js'),
    read('core/EventBus.js'),
    read('core/IconLibrary.js')
  ]);
  const { document, ids } = parsePage(html);

  const state = {
    status: {
      mode: 'chrome',
      chromeBookmarksSupported: true,
      chromeBookmarksUnsupportedReason: '',
      provider: 'none',
      online: true,
      health: 'ok',
      hasBackupProtection: true,
      snapshotCount: 0,
      chromeAlert: null,
      remoteState: 'idle',
      remoteError: '',
      localDirty: false,
      lastRemoteSyncAt: null,
      lastSharedConfigSyncAt: null,
      sharedConfigState: 'unavailable',
      sharedConfigPath: '',
      sharedConfigSyncState: 'idle',
      sharedConfigError: '',
      hasPassword: false,
      hasToken: false,
      config: { webdavUrl: '', webdavUsername: '', gistId: '' },
      ...initialStatus
    },
    snapshots: [],
    calls: [],
    alerts: []
  };

  let eventBus;
  const mockSyncManager = {
    getStatus: () => state.status,
    getSnapshots: () => state.snapshots,
    switchMode: async (nextMode, resolution) => {
      state.calls.push(['switchMode', nextMode, resolution]);
      return { ok: true };
    },
    pullFromChromeToIndependent: async () => { state.calls.push(['pullFromChromeToIndependent']); return { ok: true }; },
    pushIndependentToChrome: async () => { state.calls.push(['pushIndependentToChrome']); return { ok: true }; },
    saveRemoteConfig: async (cfg) => {
      state.calls.push(['saveRemoteConfig', cfg]);
      state.status = {
        ...state.status,
        provider: cfg.provider,
        remoteState: cfg.provider === 'none' ? 'idle' : state.status.remoteState,
        remoteError: cfg.provider === 'none' ? '' : state.status.remoteError,
        config: { ...state.status.config, ...cfg }
      };
      eventBus.emit('sync:statusChanged', state.status);
    },
    testRemoteConnection: async () => { state.calls.push(['testRemoteConnection']); },
    pushRemoteNow: async () => { state.calls.push(['pushRemoteNow']); return { ok: true }; },
    checkRemoteNow: async () => { state.calls.push(['checkRemoteNow']); return { exists: true }; },
    pullRemoteNow: async () => { state.calls.push(['pullRemoteNow']); return { ok: true }; },
    connectSharedConfig: async () => { throw new Error('测试桥接未连接'); },
    checkSharedConfigNow: async () => ({ ok: true, exists: true }),
    syncToSharedConfigNow: async () => ({ ok: true }),
    pullSharedConfigNow: async () => ({ ok: true }),
    exportManualBackup: async () => ({}),
    importManualBackup: async () => ({}),
    saveInternalSnapshot: async (_tree, reason) => {
      state.calls.push(['saveInternalSnapshot', reason]);
      state.snapshots.unshift({ id: 'snap_1', reason, createdAt: '2026-12-03T10:00:00.000Z', payload: {} });
      eventBus.emit('sync:statusChanged', state.status);
    }
  };

  const context = vm.createContext({
    document,
    console,
    URL,
    alert: (msg) => state.alerts.push(msg),
    SyncManager: mockSyncManager,
    activateMenu: () => () => {},
    t,
    formatDateTime
  });

  vm.runInContext(
    'globalThis.EventBus = (() => {' + busSource.replace('export default new EventBus();', 'return new EventBus();') + '})()',
    context
  );
  eventBus = context.EventBus;
  vm.runInContext(
    iconSource.replace(/^export /gm, ''),
    context
  );
  vm.runInContext(
    syncUiSource
      .replace(/^import .*;\r?\n/gm, '')
      .replace('export default class SyncUI', 'globalThis.SyncUI = class SyncUI'),
    context
  );
  const ui = vm.runInContext('new SyncUI()', context);
  return { ui, ids, state, eventBus };
}

test('SyncManager avoids pending health when no backup target is configured and resets state on disable', async () => {
  const noop = () => {};
  if (!globalThis.chrome) {
    globalThis.chrome = {
      bookmarks: {
        onCreated: { addListener: noop },
        onRemoved: { addListener: noop },
        onChanged: { addListener: noop },
        onMoved: { addListener: noop },
        onChildrenReordered: { addListener: noop }
      },
      storage: { local: { get: async () => ({}), set: async () => {} } }
    };
  }
  const { SyncManager } = await import('../core/sync/SyncManager.js');
  const manager = new SyncManager();
  manager.onLocalMutation('bookmark');
  const statusNoTarget = manager.getStatus();
  assert.equal(statusNoTarget.health, 'ok');
  assert.equal(statusNoTarget.mode, 'independent');
  assert.equal(statusNoTarget.hasBackupProtection, false);

  manager.config.mode = 'chrome';
  assert.equal(manager.getStatus().hasBackupProtection, true);

  manager.config.provider = 'webdav';
  manager.remoteState = 'error';
  manager.remoteError = '网络超时';
  await manager.saveRemoteConfig({ provider: 'none' });

  const afterDisable = manager.getStatus();
  assert.equal(afterDisable.provider, 'none');
  assert.equal(afterDisable.remoteState, 'idle');
  assert.equal(afterDisable.remoteError, '');
});

test('SyncUI shows summary for configured remote sync and allows editing or disabling', async () => {
  const { ids, state } = await setupSyncUI({
    provider: 'webdav',
    config: { webdavUrl: 'https://dav.example.com/markpad/', webdavUsername: 'wen', gistId: '' },
    lastRemoteSyncAt: '2026-12-03T10:00:00.000Z'
  });

  assert.equal(ids.get('sync-remote-summary').hidden, false);
  assert.equal(ids.get('sync-remote-form').hidden, true);
  assert.match(ids.get('sync-remote-summary-text').textContent, /WebDAV · dav\.example\.com/);

  ids.get('sync-remote-edit').click();
  assert.equal(ids.get('sync-remote-summary').hidden, true);
  assert.equal(ids.get('sync-remote-form').hidden, false);
  assert.equal(ids.get('sync-remote-disable').hidden, false);

  ids.get('sync-remote-provider').value = 'none';
  ids.get('sync-remote-provider').dispatch('change');
  assert.equal(ids.get('sync-remote-form-actions').hidden, false);
  assert.equal(ids.get('sync-remote-save').hidden, true);
  assert.equal(ids.get('sync-remote-disable').hidden, false);

  await ids.get('sync-remote-disable').click();
  await new Promise(r => setTimeout(r, 0));
  assert.equal(state.status.provider, 'none');
  assert.equal(ids.get('sync-remote-status').textContent, t('syncStatusDisabled'));
});

test('SyncUI requires confirmation before overwriting Chrome or independent bookmarks', async () => {
  const { ids, state } = await setupSyncUI({ mode: 'independent' });

  ids.get('sync-pull-chrome').click();
  assert.equal(state.calls.length, 0, 'Clicking pull must open confirmation dialog first');
  assert.equal(ids.get('sync-dialog').classList.contains('hidden'), false);
  assert.equal(ids.get('sync-dialog-title').textContent, t('syncConfirmPullChromeTitle'));

  const confirmPull = ids.get('sync-dialog-footer').children[1];
  await confirmPull.click();
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(state.calls, [['pullFromChromeToIndependent']]);

  ids.get('sync-push-chrome').click();
  assert.equal(ids.get('sync-dialog-title').textContent, t('syncConfirmPushChromeTitle'));
  const confirmPush = ids.get('sync-dialog-footer').children[1];
  await confirmPush.click();
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(state.calls, [['pullFromChromeToIndependent'], ['pushIndependentToChrome']]);
});

test('SyncUI reports errors inline without calling alert()', async () => {
  const { ids, state } = await setupSyncUI();

  await ids.get('sync-shared-retry').click();
  await new Promise(r => setTimeout(r, 0));
  assert.equal(state.alerts.length, 0);
  assert.equal(ids.get('sync-local-feedback').textContent, '测试桥接未连接');
  assert.equal(ids.get('sync-local-feedback').dataset.tone, 'error');
});

test('SyncUI hides bookmark sync mode controls when chromeBookmarksSupported is false', async () => {
  const { ids } = await setupSyncUI({
    mode: 'independent',
    chromeBookmarksSupported: false,
    chromeBookmarksUnsupportedReason: 'api-missing',
    sharedConfigState: 'connected',
    sharedConfigPath: 'C:\\Users\\wen\\.markpad\\markpad-config.json'
  });

  assert.equal(ids.get('sync-mode-group').hidden, true);
  assert.equal(ids.get('sync-chrome-manual-actions').hidden, true);
  assert.equal(ids.get('sync-mode-badge').textContent, t('syncModeIndependentCardBadge'));
  assert.match(ids.get('sync-mode-hint').textContent, /independent storage|自动关闭书签同步并改用独立配置/);
  assert.equal(ids.get('sync-shared-badge').textContent, t('syncSharedBadgeAuto'));
  assert.equal(ids.get('sync-shared-path').hidden, false);
});

test('SyncUI shows MCP Gist backup status and prefills gistId when browser remote provider is none', async () => {
  const { ids } = await setupSyncUI({
    provider: 'none',
    mcpRemote: {
      gistId: 'eac68e93efef1ca470eabf87a26b89fa',
      lastBackupAt: '2026-12-10T14:48:11.384Z'
    }
  });

  assert.equal(ids.get('sync-remote-badge').textContent, t('syncRemoteBadgeMcp'));
  assert.equal(ids.get('sync-remote-badge').dataset.tone, 'ok');
  assert.equal(ids.get('sync-gist-id').value, 'eac68e93efef1ca470eabf87a26b89fa');
  assert.match(ids.get('sync-remote-status').textContent, /eac68e9/);
});

test('SyncUI renders changed bookmark titles in chromeAlert banner and hides banner when cleared', async () => {
  const { ids, ui } = await setupSyncUI({
    mode: 'chrome',
    chromeBookmarksSupported: true,
    chromeAlert: {
      kind: 'chrome-overwrite',
      diff: {
        added: [{ title: 'NewBookmark', url: 'https://new.example/' }],
        removed: [{ title: 'OldBookmark', url: 'https://old.example/' }],
        modified: [{ title: 'Renamed', oldTitle: 'Before', url: 'https://mod.example/' }],
        moved: []
      }
    }
  });

  const banner = ids.get('sync-alert-banner');
  assert.equal(banner.hidden, false);
  const textEl = ids.get('sync-alert-text');
  assert.equal(textEl.children.length, 1);
  assert.match(textEl.children[0].textContent, /\+ NewBookmark/);
  assert.match(textEl.children[0].textContent, /- OldBookmark/);
  assert.match(textEl.children[0].textContent, /~ Before → Renamed/);

  ui.render({
    mode: 'independent',
    chromeBookmarksSupported: true,
    chromeAlert: null,
    remoteState: 'idle',
    sharedConfigSyncState: 'idle',
    provider: 'none',
    online: true,
    health: 'ok',
    config: { mode: 'independent', provider: 'none' }
  });
  assert.equal(banner.hidden, true);
});
