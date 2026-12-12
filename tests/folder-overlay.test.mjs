import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { getExternalPreviewOrder, hitTestSlots } from '../core/DragOrder.js';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('DragOrder supports external drag-out hitTestSlots and getExternalPreviewOrder', () => {
  const slots = [
    { id: 'A', isFolder: false, rect: { left: 0, right: 100, top: 0, bottom: 100, width: 100, height: 100 } },
    { id: 'F', isFolder: true, rect: { left: 120, right: 220, top: 0, bottom: 100, width: 100, height: 100 } }
  ];

  // 外部书签拖到普通卡片中央允许触发合并
  assert.deepEqual(hitTestSlots(slots, 'ext-bookmark', 50, 50, false), {
    targetId: 'A',
    action: 'after',
    central: true
  });

  // 外部文件夹拖到普通卡片中央不触发合并
  assert.deepEqual(hitTestSlots(slots, 'ext-folder', 50, 50, true), {
    targetId: 'A',
    action: 'after',
    central: false
  });

  // 外部卡片插入到目标前后
  assert.deepEqual(getExternalPreviewOrder(['A', 'F'], 'ext', 'A', 'before'), ['ext', 'A', 'F']);
  assert.deepEqual(getExternalPreviewOrder(['A', 'F'], 'ext', 'F', 'after'), ['A', 'F', 'ext']);
});

test('Router tracks folder overlay state, nested folder path, title updates, and close/pop', async () => {
  const historyCalls = [];
  const listeners = {};
  globalThis.window = {
    addEventListener(type, fn) {
      listeners[type] = fn;
    }
  };
  globalThis.location = {
    href: 'chrome-extension://test/index.html',
    pathname: '/index.html',
    search: ''
  };
  globalThis.history = {
    replaceState(state, title, url) {
      historyCalls.push(['replace', state, url]);
    },
    pushState(state, title, url) {
      historyCalls.push(['push', state, url]);
    },
    back() {
      historyCalls.push(['back']);
      listeners.popstate?.({ state: { index: historyCalls.filter(c => c[0] === 'push').length - 1 } });
    }
  };

  const [{ default: Router }, { default: EventBus }] = await Promise.all([
    import('../core/Router.js'),
    import('../core/EventBus.js')
  ]);

  const navigated = [];
  EventBus.on('navigate', item => navigated.push(item));

  Router.setRoot('root-1', '书签栏');
  assert.equal(Router.isFolderOpen(), false);
  assert.deepEqual(Router.getFolderPath(), []);

  Router.push('f1', '工作');
  assert.equal(Router.isFolderOpen(), true);
  assert.deepEqual(Router.getFolderPath(), [{ id: 'f1', title: '工作' }]);

  Router.push('f2', '设计');
  assert.equal(Router.isFolderOpen(), true);
  assert.deepEqual(Router.getFolderPath(), [
    { id: 'f1', title: '工作' },
    { id: 'f2', title: '设计' }
  ]);

  Router.updateTitle('f2', 'UI 设计');
  assert.deepEqual(Router.getFolderPath().at(-1), { id: 'f2', title: 'UI 设计' });

  Router.pop();
  assert.equal(Router.isFolderOpen(), true);
  assert.equal(Router.getCurrent().id, 'f1');

  Router.close();
  assert.equal(Router.isFolderOpen(), false);
  assert.equal(Router.getCurrent().id, 'root-1');
  assert.deepEqual(Router.getFolderPath(), []);
  assert.equal(navigated.at(-1).id, 'root-1');
});

test('HTML and CSS define centered folder overlay without dock breadcrumb or fixed viewport breakpoints', async () => {
  const [html, overlayCss, toolbarCss, mainCss] = await Promise.all([
    read('index.html'),
    read('css/modules/folder-overlay.css'),
    read('css/modules/toolbar.css'),
    read('css/main.css')
  ]);

  assert.doesNotMatch(html, /id="breadcrumb"/);
  assert.match(html, /id="folder-overlay"/);
  assert.match(html, /id="folder-overlay-backdrop"/);
  assert.match(html, /id="folder-overlay-panel"/);
  assert.match(html, /id="folder-overlay-back"/);
  assert.match(html, /id="folder-overlay-breadcrumb"/);
  assert.match(html, /id="folder-overlay-title"/);
  assert.match(html, /id="folder-overlay-title-input"/);
  assert.match(html, /id="folder-overlay-close"/);
  assert.match(html, /id="folder-overlay-grid"/);

  assert.match(mainCss, /folder-overlay\.css/);
  assert.doesNotMatch(mainCss, /breadcrumb\.css/);
  assert.doesNotMatch(overlayCss, /@media[^{}]*max-width/);
  assert.doesNotMatch(toolbarCss, /@media[^{}]*max-width/);
  assert.match(overlayCss, /body\.folder-overlay-open \.content/);
  assert.match(overlayCss, /\.folder-overlay\.drag-out-hidden/);
});

test('FolderOverlay wires backdrop/close, back navigation, inline title rename, and 250ms drag-out handoff', async () => {
  const source = await read('components/FolderOverlay.js');
  assert.match(source, /this\.backdrop\?\.addEventListener\('click', \(\) => Router\.close\(\)\)/);
  assert.match(source, /this\.closeBtn\?\.addEventListener\('click', \(\) => Router\.close\(\)\)/);
  assert.match(source, /this\.backBtn\?\.addEventListener\('click', \(\) => Router\.back\(\)\)/);
  assert.match(source, /startTitleEdit\(\)/);
  assert.match(source, /commitTitleEdit\(\)/);
  assert.match(source, /cancelTitleEdit\(\)/);
  assert.match(source, /finish\(true,\s*\{\s*emitSessionEnd:\s*false\s*\}\)/);
  assert.match(source, /beginExternal\?\.\(state\.id, state\.isFolder/);
  assert.match(source, /250/);
  assert.match(source, /drag:externalDropped/);
});
