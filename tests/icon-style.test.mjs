import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BUILTIN_ICON_MATCHING_KEY,
  getIconStyle,
  isBuiltinIconMatchingEnabled,
  setBuiltinIconMatchingEnabled
} from '../core/icons/IconStyle.js';
import { buildIconPrompt } from '../core/icons/IconPrompt.js';
import { resolveBookmarkIcon } from '../core/icons/IconResolver.js';

test('built-in icon matching defaults to enabled and persists independently of light/dark', () => {
  const values = new Map([['themeMode', 'dark']]);
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  assert.equal(getIconStyle(storage), 'flat');
  assert.equal(isBuiltinIconMatchingEnabled(storage), true);
  assert.equal(setBuiltinIconMatchingEnabled('off', storage), true);
  assert.equal(isBuiltinIconMatchingEnabled(storage), false);
  assert.equal(values.get('themeMode'), 'dark');
  assert.equal(setBuiltinIconMatchingEnabled('invalid', storage), false);
  assert.equal(values.get(BUILTIN_ICON_MATCHING_KEY), 'off');
  assert.equal(setBuiltinIconMatchingEnabled(true, storage), true);
  assert.equal(isBuiltinIconMatchingEnabled(storage), true);
});

test('a manual built-in choice resolves to flat SVG even when automatic matching is off', () => {
  const record = { kind: 'builtin', iconId: 'visionguard', scale: 1.25 };
  const storage = { getCustomIcon: () => record };
  const bookmark = { id: '1', title: '控制台', url: 'https://private.test/?secret=not-used' };
  const resolved = resolveBookmarkIcon(bookmark, { storage, useBuiltinIcons: false });
  assert.equal(resolved.iconId, 'visionguard');
  assert.equal(resolved.style, 'flat');
  assert.ok(resolved.value.endsWith('/flat/visionguard.svg'));
  assert.equal(resolved.scale, 1.25);
  assert.equal(resolved.matchReason, 'user-selected');
  assert.deepEqual(record, { kind: 'builtin', iconId: 'visionguard', scale: 1.25 });
});

test('disabling built-in matching skips auto-match and falls back to site/default icons', () => {
  const storage = { getCustomIcon: () => null };
  assert.equal(resolveBookmarkIcon({ id: '1', title: 'GitHub', url: 'https://example.test' }, { storage, useBuiltinIcons: true }).iconId, 'github');
  assert.equal(resolveBookmarkIcon({ id: '1', title: 'GitHub', url: 'https://example.test' }, { storage, useBuiltinIcons: false }), null);
  assert.equal(resolveBookmarkIcon({ id: '2', title: '长期留存' }, { storage, useBuiltinIcons: false }), null);
});

test('single-icon prompts preserve identity and flat vector contract without clay or URLs', () => {
  const flat = buildIconPrompt('新品牌', 'website');
  assert.match(flat, /ONE MarkPad/);
  assert.match(flat, /editable SVG/);
  assert.match(flat, /#f5f3ed/);
  assert.match(flat, /72–76%/);
  assert.match(flat, /256 × 256/);
  assert.doesNotMatch(flat, /matte polymer clay/);
  assert.doesNotMatch(flat, /https?:\/\//);
  const privateTitle = buildIconPrompt('https://private.test/path?token=private-value');
  assert.doesNotMatch(privateTitle, /private\.test|private-value|token=/);
  const folder = buildIconPrompt('工作', 'folder');
  assert.match(folder, /gray-green #7c8b88 folder/);
  assert.match(folder, /Change only the badge/);
});
