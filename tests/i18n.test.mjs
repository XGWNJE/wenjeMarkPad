import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  FALLBACK_LOCALE,
  LANGUAGE_STORAGE_KEY,
  SUPPORTED_LOCALES,
  applyTranslations,
  formatDateTime,
  getCurrentLocale,
  initI18n,
  normalizeLocale,
  resetI18nForTesting,
  resolveBrowserLocale,
  setLanguagePreference,
  t,
  toBcp47
} from '../core/i18n.js';
import { PREFERENCE_KEYS } from '../core/sync/BackupSnapshot.js';

const ROOT = new URL('../', import.meta.url);
const readProjectFile = path => readFile(new URL(path, ROOT), 'utf8');

function extractPlaceholders(text) {
  return [...String(text).matchAll(/\{([A-Za-z0-9_]+)\}/g)].map(m => m[1]).sort();
}

test('all 10 locale files are valid Chrome i18n dictionaries with identical keys and placeholders', async () => {
  const dicts = new Map();
  for (const locale of SUPPORTED_LOCALES) {
    const raw = await readProjectFile(`_locales/${locale}/messages.json`);
    const parsed = JSON.parse(raw);
    assert.equal(typeof parsed, 'object', `${locale} should parse to an object`);
    dicts.set(locale, parsed);
  }

  const base = dicts.get(FALLBACK_LOCALE);
  const baseKeys = Object.keys(base).sort();
  assert.ok(baseKeys.length > 100, 'fallback locale should contain full UI dictionary');

  for (const locale of SUPPORTED_LOCALES) {
    const dict = dicts.get(locale);
    const keys = Object.keys(dict).sort();
    assert.deepEqual(keys, baseKeys, `${locale} keys must match ${FALLBACK_LOCALE}`);

    for (const key of baseKeys) {
      const entry = dict[key];
      assert.equal(typeof entry?.message, 'string', `${locale}.${key}.message must be a string`);
      assert.ok(entry.message.trim().length > 0, `${locale}.${key}.message must not be empty`);
      assert.deepEqual(
        extractPlaceholders(entry.message),
        extractPlaceholders(base[key].message),
        `${locale}.${key} placeholders must match ${FALLBACK_LOCALE}.${key}`
      );
    }
  }
});

test('manifest.json declares default_locale and only valid __MSG_key__ references', async () => {
  const manifest = JSON.parse(await readProjectFile('manifest.json'));
  const base = JSON.parse(await readProjectFile(`_locales/${FALLBACK_LOCALE}/messages.json`));
  assert.equal(manifest.default_locale, FALLBACK_LOCALE);

  const refs = [...JSON.stringify(manifest).matchAll(/__MSG_([A-Za-z0-9_@]+)__/g)].map(m => m[1]);
  assert.ok(refs.length >= 2);
  for (const key of refs) {
    assert.ok(Object.hasOwn(base, key), `manifest.json references unknown i18n key: ${key}`);
  }
});

test('index.html data-i18n attributes reference valid dictionary keys without unreplaced placeholders', async () => {
  const html = await readProjectFile('index.html');
  const base = JSON.parse(await readProjectFile(`_locales/${FALLBACK_LOCALE}/messages.json`));
  const attrs = [
    'data-i18n',
    'data-i18n-html',
    'data-i18n-title',
    'data-i18n-aria-label',
    'data-i18n-placeholder'
  ];

  let foundCount = 0;
  for (const attr of attrs) {
    const pattern = new RegExp(`${attr}="([^"]+)"`, 'g');
    for (const match of html.matchAll(pattern)) {
      const key = match[1];
      foundCount++;
      assert.ok(Object.hasOwn(base, key), `index.html ${attr}="${key}" missing from _locales`);
      assert.equal(
        extractPlaceholders(base[key].message).length,
        0,
        `Static ${attr}="${key}" must not contain {placeholder}`
      );
    }
  }
  assert.ok(foundCount > 50, 'index.html should contain i18n annotations');
});

test('normalizeLocale, resolveBrowserLocale, and toBcp47 map browser languages accurately', () => {
  assert.equal(normalizeLocale('zh-CN'), 'zh_CN');
  assert.equal(normalizeLocale('zh-Hans-CN'), 'zh_CN');
  assert.equal(normalizeLocale('zh-TW'), 'zh_TW');
  assert.equal(normalizeLocale('zh-Hant-HK'), 'zh_TW');
  assert.equal(normalizeLocale('zh-MO'), 'zh_TW');
  assert.equal(normalizeLocale('pt-PT'), 'pt_BR');
  assert.equal(normalizeLocale('pt_BR'), 'pt_BR');
  assert.equal(normalizeLocale('ja-JP'), 'ja');
  assert.equal(normalizeLocale('ko-KR'), 'ko');
  assert.equal(normalizeLocale('es-419'), 'es');
  assert.equal(normalizeLocale('fr-CA'), 'fr');
  assert.equal(normalizeLocale('de-AT'), 'de');
  assert.equal(normalizeLocale('ru-RU'), 'ru');
  assert.equal(normalizeLocale('en-GB'), 'en');
  assert.equal(normalizeLocale('xx-Unknown'), null);

  assert.equal(resolveBrowserLocale(['xx', 'ja-JP', 'en-US']), 'ja');
  assert.equal(resolveBrowserLocale(['sv-SE', 'nl-NL']), 'en');

  assert.equal(toBcp47('zh_CN'), 'zh-CN');
  assert.equal(toBcp47('zh_TW'), 'zh-TW');
  assert.equal(toBcp47('pt_BR'), 'pt-BR');
  assert.equal(toBcp47('de'), 'de');
});

test('initI18n, setLanguagePreference, t, applyTranslations, and formatDateTime work across locales', async () => {
  resetI18nForTesting();
  const stored = new Map();
  const localStorage = {
    getItem: key => stored.get(key) ?? null,
    setItem: (key, val) => { stored.set(key, String(val)); }
  };

  const detected = await initI18n({
    storage: localStorage,
    browserCandidates: ['ja-JP']
  });
  assert.equal(detected, 'ja');
  assert.equal(getCurrentLocale(), 'ja');
  assert.equal(t('toolbarSettings'), '設定');

  await setLanguagePreference('de', { storage: localStorage, emit: false });
  assert.equal(stored.get(LANGUAGE_STORAGE_KEY), 'de');
  assert.equal(getCurrentLocale(), 'de');
  assert.equal(t('toolbarSettings'), 'Einstellungen');
  assert.equal(t('selectionCount', { count: 4 }), '4 ausgewählt');
  assert.equal(t('nonexistent_key_123'), 'nonexistent_key_123');

  const elements = [
    { attr: 'data-i18n', key: 'toolbarSettings', textContent: '', setAttribute() {}, getAttribute(a) { return a === 'data-i18n' ? this.key : null; } },
    { attr: 'data-i18n-title', key: 'close', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(a) { return a === 'data-i18n-title' ? this.key : null; } }
  ];
  const fakeDoc = {
    documentElement: { lang: '' },
    querySelectorAll(selector) {
      if (selector === '[data-i18n]') return [elements[0]];
      if (selector === '[data-i18n-title]') return [elements[1]];
      return [];
    }
  };
  applyTranslations(fakeDoc);
  assert.equal(fakeDoc.documentElement.lang, 'de');
  assert.equal(elements[0].textContent, 'Einstellungen');
  assert.equal(elements[1].attrs.title, 'Schließen');

  const formattedDe = formatDateTime('2026-12-09T12:30:00Z');
  assert.ok(formattedDe.length > 0);

  resetI18nForTesting();
});

test('PREFERENCE_KEYS includes language for backup and sync', () => {
  assert.ok(PREFERENCE_KEYS.includes(LANGUAGE_STORAGE_KEY));
});
