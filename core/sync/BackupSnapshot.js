/**
 * BackupSnapshot - 统一备份包格式、偏好双写与结构校验
 */
import { createEmptyPortableTree, hashBookmarkTree, normalizePortableTree } from './BookmarkTreeModel.js';
import { t } from '../i18n.js';

export const BACKUP_SCHEMA = 'markpad-backup';
export const BACKUP_VERSION = 1;
export const PREFERENCES_STORAGE_KEY = 'markpad_preferences_v1';

export const PREFERENCE_KEYS = Object.freeze([
  'themeMode',
  'useBuiltinIcons',
  'cardTransparent',
  'cardSize',
  'cardRadiusPercent',
  'cardGap',
  'cardFontFamily',
  'cardTitleSize',
  'cardTitleTracking',
  'headerOpacity',
  'openMode',
  'language'
]);

const FORBIDDEN_SECRET_KEYS = new Set(['password', 'token', 'secret', 'secrets', 'auth', 'authorization']);

export function readPreferences(storage = globalThis.localStorage) {
  const prefs = {};
  if (!storage) return prefs;
  for (const key of PREFERENCE_KEYS) {
    try {
      const value = storage.getItem(key);
      if (value !== null && value !== undefined) prefs[key] = String(value);
    } catch {}
  }
  return prefs;
}

export function writePreferences(prefs, storage = globalThis.localStorage) {
  if (!prefs || typeof prefs !== 'object' || !storage) return;
  for (const key of PREFERENCE_KEYS) {
    if (Object.hasOwn(prefs, key) && prefs[key] !== null && prefs[key] !== undefined) {
      try {
        storage.setItem(key, String(prefs[key]));
      } catch {}
    }
  }
}

export async function syncPreferencesWithChromeStorage(chromeStorageArea, localStorageObj = globalThis.localStorage) {
  const localPrefs = readPreferences(localStorageObj);
  if (!chromeStorageArea) return localPrefs;

  let storedPrefs = null;
  try {
    const result = await chromeStorageArea.get(PREFERENCES_STORAGE_KEY);
    storedPrefs = result?.[PREFERENCES_STORAGE_KEY] || null;
  } catch {}

  const merged = { ...(storedPrefs || {}), ...localPrefs };
  // 若本地缺失而 Chrome 存储有值，则补齐 localStorage
  if (storedPrefs && localStorageObj) {
    for (const key of PREFERENCE_KEYS) {
      if (!Object.hasOwn(localPrefs, key) && Object.hasOwn(storedPrefs, key)) {
        try {
          localStorageObj.setItem(key, String(storedPrefs[key]));
        } catch {}
      }
    }
  }

  try {
    await chromeStorageArea.set({ [PREFERENCES_STORAGE_KEY]: merged });
  } catch {}
  return merged;
}

export function filterValidSiteIcons(siteIcons = {}) {
  const result = {};
  for (const [url, entry] of Object.entries(siteIcons || {})) {
    if (entry && entry.model && entry.model.value) {
      result[url] = entry;
    }
  }
  return result;
}

function stripForbiddenFields(obj) {
  if (Array.isArray(obj)) return obj.map(stripForbiddenFields);
  if (!obj || typeof obj !== 'object') return obj;
  const clean = {};
  for (const [k, v] of Object.entries(obj)) {
    if (FORBIDDEN_SECRET_KEYS.has(k.toLowerCase())) continue;
    clean[k] = stripForbiddenFields(v);
  }
  return clean;
}

function hashSortedObject(obj = {}) {
  const keys = Object.keys(obj || {}).sort();
  const entries = keys.map(key => [key, obj[key]]);
  const raw = JSON.stringify(entries);
  let hashNum = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    hashNum ^= raw.charCodeAt(i);
    hashNum = Math.imul(hashNum, 0x01000193) >>> 0;
  }
  return hashNum.toString(16).padStart(8, '0');
}

export function createBackupPayload({
  mode = 'independent',
  bookmarks,
  preferences = {},
  customIcons = {},
  customIconFingerprints = {},
  siteIconBackgrounds = {},
  siteIconBackgroundFingerprints = {},
  siteIcons = {},
  includeSiteIcons = true
} = {}) {
  const normalizedBookmarks = normalizePortableTree(bookmarks || createEmptyPortableTree());
  const cleanPrefs = {};
  for (const key of PREFERENCE_KEYS) {
    if (Object.hasOwn(preferences, key) && preferences[key] !== null && preferences[key] !== undefined) {
      cleanPrefs[key] = String(preferences[key]);
    }
  }

  const validSiteIcons = includeSiteIcons ? filterValidSiteIcons(siteIcons) : {};
  const bookmarkHash = hashBookmarkTree(normalizedBookmarks);
  const cleanCustomIcons = stripForbiddenFields({ ...(customIcons || {}) });
  const cleanCustomFps = stripForbiddenFields({ ...(customIconFingerprints || {}) });
  const cleanSiteBgs = stripForbiddenFields({ ...(siteIconBackgrounds || {}) });
  const cleanSiteBgFps = stripForbiddenFields({ ...(siteIconBackgroundFingerprints || {}) });
  const metaSeed = JSON.stringify({
    bookmarkHash,
    prefs: cleanPrefs,
    customCount: Object.keys(cleanCustomIcons).length,
    bgCount: Object.keys(cleanSiteBgs).length,
    siteCount: Object.keys(validSiteIcons).length,
    customHash: hashSortedObject(cleanCustomIcons),
    customFpHash: hashSortedObject(cleanCustomFps),
    bgHash: hashSortedObject(cleanSiteBgs),
    bgFpHash: hashSortedObject(cleanSiteBgFps)
  });

  let hashNum = 0x811c9dc5;
  for (let i = 0; i < metaSeed.length; i++) {
    hashNum ^= metaSeed.charCodeAt(i);
    hashNum = Math.imul(hashNum, 0x01000193) >>> 0;
  }
  const contentHash = `${bookmarkHash}-${hashNum.toString(16).padStart(8, '0')}`;
  const exportedAt = new Date().toISOString();

  return {
    schema: BACKUP_SCHEMA,
    version: BACKUP_VERSION,
    exportedAt,
    revisionId: `${Date.now().toString(36)}-${contentHash.slice(0, 8)}`,
    contentHash,
    mode: mode === 'chrome' ? 'chrome' : 'independent',
    bookmarks: normalizedBookmarks,
    preferences: cleanPrefs,
    icons: {
      customIcons: cleanCustomIcons,
      customIconFingerprints: cleanCustomFps,
      siteIconBackgrounds: cleanSiteBgs,
      siteIconBackgroundFingerprints: cleanSiteBgFps,
      siteIcons: validSiteIcons
    }
  };
}

export function validateBackupPayload(raw) {
  let data = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error(t('errBackupInvalidJson'));
    }
  }
  if (!data || typeof data !== 'object') {
    throw new Error(t('errBackupInvalidFormat'));
  }
  if (data.schema !== BACKUP_SCHEMA) {
    throw new Error(t('errBackupSchemaMismatch'));
  }
  if (Number(data.version) > BACKUP_VERSION) {
    throw new Error(t('errBackupVersionTooHigh', { version: data.version, supported: BACKUP_VERSION }));
  }

  const bookmarks = normalizePortableTree(data.bookmarks || createEmptyPortableTree());
  const preferences = {};
  for (const key of PREFERENCE_KEYS) {
    if (data.preferences && Object.hasOwn(data.preferences, key) && data.preferences[key] !== null && data.preferences[key] !== undefined) {
      preferences[key] = String(data.preferences[key]);
    }
  }

  const icons = data.icons && typeof data.icons === 'object' ? data.icons : {};
  return {
    schema: BACKUP_SCHEMA,
    version: BACKUP_VERSION,
    exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : new Date().toISOString(),
    revisionId: typeof data.revisionId === 'string' ? data.revisionId : '',
    contentHash: typeof data.contentHash === 'string' ? data.contentHash : hashBookmarkTree(bookmarks),
    mode: data.mode === 'chrome' ? 'chrome' : 'independent',
    bookmarks,
    preferences,
    icons: {
      customIcons: icons.customIcons && typeof icons.customIcons === 'object' ? icons.customIcons : {},
      customIconFingerprints: icons.customIconFingerprints && typeof icons.customIconFingerprints === 'object' ? icons.customIconFingerprints : {},
      siteIconBackgrounds: icons.siteIconBackgrounds && typeof icons.siteIconBackgrounds === 'object' ? icons.siteIconBackgrounds : {},
      siteIconBackgroundFingerprints: icons.siteIconBackgroundFingerprints && typeof icons.siteIconBackgroundFingerprints === 'object' ? icons.siteIconBackgroundFingerprints : {},
      siteIcons: icons.siteIcons && typeof icons.siteIcons === 'object' ? filterValidSiteIcons(icons.siteIcons) : {}
    }
  };
}
