import assert from 'node:assert/strict';
import test from 'node:test';
import { setupDialog } from './helpers/dialog-harness.mjs';
import { deferred } from './helpers/grid-harness.mjs';

const bookmark = { id: 'A', title: '书签', url: 'https://site.test/' };
const uploadEvent = name => ({ target: { files: [{ name }], value: name } });

test('icon upload busy state prevents applying the previous icon and read failure allows retry', async () => {
  const gate = deferred();
  const saved = { kind: 'svg', data: '<svg id="saved"></svg>', scale: 1.5, background: { mode: 'raw' } };
  const { instance, find, writes } = await setupDialog('IconStudio', { getCustomIcon: () => saved }, { readIconUpload: () => gate.promise });
  instance.show(bookmark);
  const apply = find('[data-action="apply"]'); const label = apply.textContent;
  const inputEvent = uploadEvent('broken.svg');
  const reading = instance.handleUpload(inputEvent);
  assert.equal(apply.disabled, true);
  assert.equal(apply.getAttribute('aria-busy'), 'true');
  instance.applySelectedIcon(); assert.equal(writes.length, 0);
  gate.reject(new Error('file read failed')); await reading;
  assert.equal(apply.disabled, false);
  assert.equal(apply.getAttribute('aria-busy'), 'false');
  assert.equal(apply.textContent, label);
  assert.equal(instance.currentIcon().value, saved.data);
  assert.equal(instance.iconScale, 1.5);
  assert.equal(find('.icon-studio-status').classList.contains('error'), true);
  assert.equal(inputEvent.target.value, '');
  instance.applySelectedIcon();
  assert.equal(writes[0][0], 'custom');
  assert.equal(writes[0][2].data, saved.data);
  assert.equal(writes[0][2].scale, 1.5);
});

test('only the latest upload updates the preview and rejected validation leaves the last valid icon', async () => {
  const first = deferred(); const second = deferred(); let call = 0;
  const { instance, find } = await setupDialog('IconStudio', {}, {
    readIconUpload: () => { call++; return call === 1 ? first.promise : call === 2 ? second.promise : Promise.resolve({ ok: false, reason: '尺寸不足' }); }
  });
  instance.show(bookmark);
  assert.equal(find('.icon-studio-results').classList.contains('hidden'), true);
  assert.equal(find('.icon-studio-body').classList.contains('has-preview'), true);
  const firstRead = instance.handleUpload(uploadEvent('first.svg'));
  const secondRead = instance.handleUpload(uploadEvent('second.svg'));
  first.resolve({ ok: true, kind: 'svg', data: '<svg id="first"></svg>' }); await firstRead;
  assert.equal(find('[data-action="apply"]').disabled, true);
  assert.equal(instance.currentIcon().value, 'https://site.test/icon.png');
  second.resolve({ ok: true, kind: 'svg', data: '<svg id="second"></svg>' }); await secondRead;
  assert.equal(instance.currentIcon().value, '<svg id="second"></svg>');
  assert.equal(instance.iconScale, 1);
  assert.equal(find('.icon-studio-body').classList.contains('has-preview'), true);
  assert.equal(find('[data-action="apply"]').disabled, false);
  await instance.handleUpload(uploadEvent('bad.png'));
  assert.equal(instance.currentIcon().value, '<svg id="second"></svg>');
  assert.match(find('.icon-studio-status').textContent, /尺寸不足/);
  assert.equal(find('[data-action="apply"]').disabled, false);
});

test('late upload results cannot alter a newly opened studio or its apply state', async () => {
  const gate = deferred();
  const { instance, find } = await setupDialog('IconStudio', {}, { readIconUpload: () => gate.promise });
  instance.show(bookmark); const reading = instance.handleUpload(uploadEvent('old.svg'));
  instance.hide(); instance.show({ ...bookmark, id: 'B', title: '新书签' });
  gate.resolve({ ok: true, kind: 'svg', data: '<svg id="old"></svg>' }); await reading;
  assert.equal(instance.bookmark.id, 'B');
  assert.equal(instance.currentIcon().value, 'https://site.test/icon.png');
  assert.equal(find('[data-action="apply"]').disabled, false);
  assert.equal(find('[data-action="apply"]').getAttribute('aria-busy'), 'false');
  assert.equal(find('.icon-studio-status').textContent, '');
});

test('changing background mode cancels an old analysis without disabling the current choice', async () => {
  const gate = deferred();
  const { instance, find } = await setupDialog('IconStudio', {}, { analyzeIconBackground: () => gate.promise });
  instance.showSiteBackground(bookmark);
  const analyzing = instance.applyAutoBackground();
  assert.equal(find('[data-action="apply"]').disabled, true);
  instance.setBackgroundMode('black');
  assert.equal(find('[data-action="apply"]').disabled, false);
  gate.resolve({ ok: true, result: { type: 'solid', color: '#abc123' } }); await analyzing;
  assert.equal(instance.background.mode, 'solid');
  assert.equal(instance.background.color, '#111111');
  assert.equal(find('[data-background-mode="black"]').getAttribute('aria-pressed'), 'true');
  assert.equal(find('.icon-studio-status').textContent, '');
});

test('analysis rejection leaves the current display usable and reports retry outside the apply button', async () => {
  const { instance, find, writes } = await setupDialog('IconStudio', {}, { analyzeIconBackground: async () => { throw new Error('decode failed'); } });
  instance.showSiteBackground(bookmark); instance.setIconScale(2);
  await instance.applyAutoBackground();
  assert.equal(find('[data-action="apply"]').disabled, false);
  assert.match(find('[data-action="apply"]').textContent, /Apply icon|应用图标/);
  assert.equal(find('.icon-studio-status').classList.contains('error'), true);
  instance.applySelectedIcon();
  assert.equal(writes[0][0], 'background');
  assert.equal(writes[0][2].scale, 2);
});

test('searching and applying an unmatched built-in stores a theme-following identity', async () => {
  const { instance, find, writes } = await setupDialog('IconStudio');
  instance.show({ ...bookmark, title: '控制台' });
  find('#icon-library-search').value = 'VisionGuard';
  instance.renderLibraryCandidates();
  find('.icon-studio-local-tile').click();
  assert.equal(instance.currentIcon().kind, 'image');
  instance.setIconScale(1.5);
  instance.applySelectedIcon();
  const record = writes[0][2];
  assert.equal(record.kind, 'builtin');
  assert.equal(record.iconId, 'visionguard');
  assert.equal(record.scale, 1.5);
  assert.equal(record.data, undefined);
  assert.equal(record.value, undefined);
});

test('reopening a built-in selection restores its preview, scale and generation prompt', async () => {
  const { instance, find, writes } = await setupDialog('IconStudio', {
    getCustomIcon: () => ({ kind: 'builtin', iconId: 'github', scale: 1.2 })
  });
  instance.show(bookmark);
  assert.equal(instance.selectedIcon.id, 'github');
  assert.equal(instance.upload, null);
  assert.equal(instance.currentIcon().kind, 'image');
  assert.equal(instance.iconScale, 1.2);
  assert.match(find('.icon-mcp-link').getAttribute('href'), /docs\/mcp-icon-guide\.md$/);
  assert.ok(find('[data-action="copy-mcp-config"]'));
  instance.applySelectedIcon();
  assert.equal(writes[0][2].iconId, 'github');
});

test('switching between builtin, site, and upload tabs preserves each draft and supports scale reset', async () => {
  const { instance, find, writes } = await setupDialog('IconStudio', {}, {
    readIconUpload: async () => ({ ok: true, kind: 'svg', data: '<svg id="up"></svg>' })
  });
  instance.show({ ...bookmark, title: 'GitHub' });
  find('#icon-library-search').value = 'GitHub';
  instance.renderLibraryCandidates();
  find('.icon-studio-local-tile').click();
  assert.equal(instance.activeTab, 'builtin');
  assert.equal(instance.selectedIcon.id, 'github');

  await instance.handleUpload(uploadEvent('up.svg'));
  assert.equal(instance.activeTab, 'upload');
  assert.equal(instance.upload.data, '<svg id="up"></svg>');

  // Switch to site tab and back to builtin without losing upload or builtin selection
  instance.setActiveTab('site');
  assert.equal(instance.activeTab, 'site');
  assert.equal(instance.currentIcon().value, 'https://site.test/icon.png');

  instance.setActiveTab('builtin');
  assert.equal(instance.selectedIcon.id, 'github');
  instance.setBackgroundMode('black');
  instance.setIconScale(1.8);
  find('[data-action="reset-scale"]').click();
  assert.equal(instance.iconScale, 1);

  instance.applySelectedIcon();
  assert.equal(writes[0][2].kind, 'builtin');
  assert.deepEqual(writes[0][2].background, { mode: 'solid', color: '#111111' });
});

test('studio can refresh website icon in place and restore default icon', async () => {
  const { instance, find, writes, events } = await setupDialog('IconStudio', {
    getCustomIcon: () => ({ kind: 'builtin', iconId: 'github', scale: 1.2 })
  });
  instance.show(bookmark);
  assert.equal(find('[data-action="restore-default"]').classList.contains('hidden'), false);

  await instance.refreshSiteIcon();
  assert.equal(instance.activeTab, 'site');
  assert.equal(instance.siteIcon.value, 'https://site.test/refreshed.png');
  assert.equal(writes.some(([op]) => op === 'clearSite'), true);
  assert.equal(writes.some(([op]) => op === 'resolveSite'), true);

  find('[data-action="restore-default"]').click();
  assert.equal(writes.some(([op]) => op === 'removeCustom'), true);
  assert.equal(events.some(([ev, p]) => ev === 'icon:applied' && p.iconData === null), true);
});
