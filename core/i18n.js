import EventBus from './EventBus.js';

export const LANGUAGE_STORAGE_KEY = 'language';
export const PREFERENCES_STORAGE_KEY = 'markpad_preferences_v1';
export const FALLBACK_LOCALE = 'en';

export const SUPPORTED_LOCALES = Object.freeze([
  'en',
  'zh_CN',
  'zh_TW',
  'ja',
  'ko',
  'es',
  'fr',
  'de',
  'pt_BR',
  'ru'
]);

export const LOCALE_DISPLAY_NAMES = Object.freeze({
  en: 'English',
  zh_CN: '简体中文',
  zh_TW: '繁體中文',
  ja: '日本語',
  ko: '한국어',
  es: 'Español',
  fr: 'Français',
  de: 'Deutsch',
  pt_BR: 'Português (Brasil)',
  ru: 'Русский'
});

const SUPPORTED_SET = new Set(SUPPORTED_LOCALES);
const messageCache = new Map();

let currentPreference = 'auto';
let currentLocale = FALLBACK_LOCALE;
let syncNodeLoadAttempted = false;

export function normalizeLocale(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/_/g, '-').toLowerCase();
  if (!cleaned || cleaned === 'auto') return null;

  if (cleaned.startsWith('zh')) {
    if (
      cleaned.includes('-hant') ||
      cleaned.includes('-tw') ||
      cleaned.includes('-hk') ||
      cleaned.includes('-mo')
    ) {
      return 'zh_TW';
    }
    return 'zh_CN';
  }
  if (cleaned.startsWith('pt')) return 'pt_BR';
  if (cleaned.startsWith('ja')) return 'ja';
  if (cleaned.startsWith('ko')) return 'ko';
  if (cleaned.startsWith('es')) return 'es';
  if (cleaned.startsWith('fr')) return 'fr';
  if (cleaned.startsWith('de')) return 'de';
  if (cleaned.startsWith('ru')) return 'ru';
  if (cleaned.startsWith('en')) return 'en';

  return null;
}

export function toBcp47(locale) {
  if (locale === 'zh_CN') return 'zh-CN';
  if (locale === 'zh_TW') return 'zh-TW';
  if (locale === 'pt_BR') return 'pt-BR';
  return SUPPORTED_SET.has(locale) ? locale : FALLBACK_LOCALE;
}

export function resolveBrowserLocale(candidates) {
  let list = candidates;
  if (!Array.isArray(list)) {
    list = [];
    try {
      if (typeof globalThis.chrome?.i18n?.getUILanguage === 'function') {
        list.push(globalThis.chrome.i18n.getUILanguage());
      }
    } catch {}
    try {
      if (Array.isArray(globalThis.navigator?.languages)) {
        list.push(...globalThis.navigator.languages);
      }
      if (globalThis.navigator?.language) {
        list.push(globalThis.navigator.language);
      }
    } catch {}
  }

  for (const item of list) {
    const normalized = normalizeLocale(item);
    if (normalized && SUPPORTED_SET.has(normalized)) {
      return normalized;
    }
  }
  return FALLBACK_LOCALE;
}

export function resolveEffectiveLocale(preference, browserCandidates) {
  if (preference && preference !== 'auto') {
    const normalized = normalizeLocale(preference);
    if (normalized && SUPPORTED_SET.has(normalized)) {
      return normalized;
    }
  }
  return resolveBrowserLocale(browserCandidates);
}

function extractMessages(rawJson) {
  const result = {};
  if (!rawJson || typeof rawJson !== 'object') return result;
  for (const [key, entry] of Object.entries(rawJson)) {
    if (entry && typeof entry.message === 'string') {
      result[key] = entry.message;
    }
  }
  return result;
}

function getLocaleFileUrl(locale) {
  const safeLocale = SUPPORTED_SET.has(locale) ? locale : FALLBACK_LOCALE;
  try {
    if (typeof globalThis.chrome?.runtime?.getURL === 'function') {
      return globalThis.chrome.runtime.getURL(`_locales/${safeLocale}/messages.json`);
    }
  } catch {}
  return new URL(`../_locales/${safeLocale}/messages.json`, import.meta.url);
}

function loadLocaleMessagesSyncInNode(locale) {
  const safeLocale = SUPPORTED_SET.has(locale) ? locale : FALLBACK_LOCALE;
  if (messageCache.has(safeLocale)) return messageCache.get(safeLocale);
  try {
    if (typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function') {
      const fs = process.getBuiltinModule('node:fs');
      if (fs?.readFileSync) {
        const fileUrl = new URL(`../_locales/${safeLocale}/messages.json`, import.meta.url);
        const text = fs.readFileSync(fileUrl, 'utf8');
        const parsed = extractMessages(JSON.parse(text));
        messageCache.set(safeLocale, parsed);
        return parsed;
      }
    }
  } catch {}
  return null;
}

export async function loadLocaleMessages(locale) {
  const safeLocale = SUPPORTED_SET.has(locale) ? locale : FALLBACK_LOCALE;
  if (messageCache.has(safeLocale)) {
    return messageCache.get(safeLocale);
  }

  // Node.js 环境优先用 fs 读取，避免 file:// fetch 限制
  if (typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function') {
    try {
      const fsPromises = process.getBuiltinModule('node:fs/promises');
      if (fsPromises?.readFile) {
        const fileUrl = new URL(`../_locales/${safeLocale}/messages.json`, import.meta.url);
        const text = await fsPromises.readFile(fileUrl, 'utf8');
        const parsed = extractMessages(JSON.parse(text));
        messageCache.set(safeLocale, parsed);
        return parsed;
      }
    } catch {}
  }

  try {
    const url = getLocaleFileUrl(safeLocale);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const parsed = extractMessages(data);
    messageCache.set(safeLocale, parsed);
    return parsed;
  } catch {
    return messageCache.get(safeLocale) || {};
  }
}

export function getLanguagePreference(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(LANGUAGE_STORAGE_KEY);
    if (!raw || raw === 'auto') return 'auto';
    return normalizeLocale(raw) || 'auto';
  } catch {
    return currentPreference;
  }
}

export function getCurrentLocale() {
  return currentLocale;
}

export function getCurrentPreference() {
  return currentPreference;
}

function ensureNodeFallbackLoaded() {
  if (syncNodeLoadAttempted) return;
  syncNodeLoadAttempted = true;
  if (typeof process === 'undefined' || typeof process.getBuiltinModule !== 'function') return;
  loadLocaleMessagesSyncInNode(FALLBACK_LOCALE);
  if (currentLocale !== FALLBACK_LOCALE) {
    loadLocaleMessagesSyncInNode(currentLocale);
  }
}

export function t(key, params = {}) {
  if (!key) return '';
  if (!messageCache.has(FALLBACK_LOCALE) || !messageCache.has(currentLocale)) {
    ensureNodeFallbackLoaded();
  }
  const activeDict = messageCache.get(currentLocale);
  const fallbackDict = messageCache.get(FALLBACK_LOCALE);
  let template = activeDict?.[key] ?? fallbackDict?.[key] ?? key;

  if (params && typeof params === 'object') {
    template = template.replace(/\{([A-Za-z0-9_]+)\}/g, (match, name) => {
      if (Object.hasOwn(params, name) && params[name] !== undefined && params[name] !== null) {
        return String(params[name]);
      }
      return match;
    });
  }
  return template;
}

export function applyTranslations(root = globalThis.document) {
  if (!root || typeof root.querySelectorAll !== 'function') return;

  try {
    if (root.documentElement) {
      root.documentElement.lang = toBcp47(currentLocale);
    }
  } catch {}

  root.querySelectorAll('[data-i18n]').forEach(el => {
    const key = el.getAttribute('data-i18n');
    if (key) el.textContent = t(key);
  });

  root.querySelectorAll('[data-i18n-html]').forEach(el => {
    const key = el.getAttribute('data-i18n-html');
    if (key) el.innerHTML = t(key);
  });

  root.querySelectorAll('[data-i18n-title]').forEach(el => {
    const key = el.getAttribute('data-i18n-title');
    if (key) el.setAttribute('title', t(key));
  });

  root.querySelectorAll('[data-i18n-aria-label]').forEach(el => {
    const key = el.getAttribute('data-i18n-aria-label');
    if (key) el.setAttribute('aria-label', t(key));
  });

  root.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
    const key = el.getAttribute('data-i18n-placeholder');
    if (key) el.setAttribute('placeholder', t(key));
  });
}

async function readPreferenceFromChromeStorage(chromeStorage) {
  if (!chromeStorage?.get) return null;
  try {
    const stored = await chromeStorage.get(PREFERENCES_STORAGE_KEY);
    const value = stored?.[PREFERENCES_STORAGE_KEY]?.[LANGUAGE_STORAGE_KEY];
    if (!value || value === 'auto') return value || null;
    return normalizeLocale(value) || null;
  } catch {
    return null;
  }
}

export async function initI18n({
  preference,
  storage = globalThis.localStorage,
  chromeStorage = globalThis.chrome?.storage?.local,
  browserCandidates
} = {}) {
  let pref = preference;
  if (!pref && storage?.getItem) {
    try {
      const raw = storage.getItem(LANGUAGE_STORAGE_KEY);
      if (raw) pref = raw;
    } catch {}
  }
  if (!pref && chromeStorage) {
    pref = await readPreferenceFromChromeStorage(chromeStorage);
  }

  currentPreference = (!pref || pref === 'auto') ? 'auto' : (normalizeLocale(pref) || 'auto');
  currentLocale = resolveEffectiveLocale(currentPreference, browserCandidates);

  const tasks = [loadLocaleMessages(FALLBACK_LOCALE)];
  if (currentLocale !== FALLBACK_LOCALE) {
    tasks.push(loadLocaleMessages(currentLocale));
  }
  await Promise.all(tasks);

  if (typeof globalThis.document !== 'undefined') {
    applyTranslations(globalThis.document);
  }
  return currentLocale;
}

export async function setLanguagePreference(value, {
  storage = globalThis.localStorage,
  chromeStorage = globalThis.chrome?.storage?.local,
  browserCandidates,
  emit = true
} = {}) {
  const nextPref = (!value || value === 'auto') ? 'auto' : (normalizeLocale(value) || 'auto');
  currentPreference = nextPref;

  try {
    storage?.setItem?.(LANGUAGE_STORAGE_KEY, nextPref);
  } catch {}

  if (chromeStorage?.get && chromeStorage?.set) {
    try {
      const stored = (await chromeStorage.get(PREFERENCES_STORAGE_KEY)) || {};
      const prefs = { ...(stored[PREFERENCES_STORAGE_KEY] || {}), [LANGUAGE_STORAGE_KEY]: nextPref };
      await chromeStorage.set({ [PREFERENCES_STORAGE_KEY]: prefs });
    } catch {}
  }

  const nextLocale = resolveEffectiveLocale(nextPref, browserCandidates);
  currentLocale = nextLocale;

  const tasks = [loadLocaleMessages(FALLBACK_LOCALE)];
  if (nextLocale !== FALLBACK_LOCALE) {
    tasks.push(loadLocaleMessages(nextLocale));
  }
  await Promise.all(tasks);

  if (typeof globalThis.document !== 'undefined') {
    applyTranslations(globalThis.document);
  }
  if (emit) {
    EventBus.emit('i18n:changed', { preference: nextPref, locale: nextLocale });
  }
  return nextLocale;
}

export function formatDateTime(timestamp, options = {}) {
  if (!timestamp) return '';
  try {
    const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat(toBcp47(currentLocale), {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      ...options
    }).format(date);
  } catch {
    return new Date(timestamp).toLocaleString();
  }
}

export function formatTime(timestamp, options = {}) {
  if (!timestamp) return '';
  try {
    const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat(toBcp47(currentLocale), {
      hour: '2-digit',
      minute: '2-digit',
      ...options
    }).format(date);
  } catch {
    return new Date(timestamp).toLocaleTimeString();
  }
}

export function resetI18nForTesting() {
  messageCache.clear();
  currentPreference = 'auto';
  currentLocale = FALLBACK_LOCALE;
  syncNodeLoadAttempted = false;
}
