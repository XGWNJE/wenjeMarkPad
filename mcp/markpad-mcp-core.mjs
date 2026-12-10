import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  PORTABLE_ROOT_ID,
  countTreeStats,
  createInTree,
  findNodeInTree,
  moveInTree,
  removeInTree,
  updateInTree
} from '../core/sync/BookmarkTreeModel.js';
import { createBackupPayload, validateBackupPayload } from '../core/sync/BackupSnapshot.js';
import { createRemoteSyncAdapter } from '../core/sync/RemoteSyncAdapter.js';
import { normalizeIconBackground } from '../core/icons/IconBackground.js';
import { normalizeIconScale } from '../core/icons/IconUploadProcessor.js';
import { SUPPORTED_LOCALES } from '../core/i18n.js';
import {
  SNAPSHOT_NAME_RE,
  acquireEditLock,
  applyBookmarkIcons,
  atomicWriteText,
  collectNodes,
  computeBookmarkFingerprint,
  createSnapshotIfExists,
  getIconDesignSpec,
  getMarkPadConfigPaths,
  listUncoveredBookmarks,
  normalizeUrlForMatch,
  readAndValidateConfig,
  readEditLock,
  releaseEditLock,
  validateSvgIcon,
  withMcpEditLock
} from './icon-mcp-core.mjs';

export {
  acquireEditLock,
  applyBookmarkIcons,
  getIconDesignSpec,
  getMarkPadConfigPaths,
  listUncoveredBookmarks,
  readEditLock,
  releaseEditLock,
  validateSvgIcon,
  withMcpEditLock
};

export async function beginEditSession({
  baseDir = getMarkPadConfigPaths().baseDir,
  operation = 'mcp-session',
  ttlMs = 60_000
} = {}) {
  return await acquireEditLock(baseDir, { operation, ttlMs, session: true });
}

export function endEditSession({
  baseDir = getMarkPadConfigPaths().baseDir
} = {}) {
  return releaseEditLock(baseDir);
}

const DEFAULT_PREFERENCES = Object.freeze({
  themeMode: 'dark',
  useBuiltinIcons: 'on',
  cardTransparent: 'off',
  cardSize: '88',
  cardRadiusPercent: '50',
  cardGap: '28',
  cardFontFamily: 'system',
  cardTitleSize: '14',
  cardTitleTracking: '0',
  headerOpacity: '94',
  openMode: 'current',
  language: 'auto'
});

const FONT_FAMILIES = new Set(['system', 'pingfang', 'yahei', 'noto', 'serif']);

const TOPIC_RULES = [
  { name: 'AI 工具', keywords: ['chatgpt', 'openai', 'claude', 'gemini', 'deepseek', 'kimi', 'huggingface', 'civitai', 'comfy', 'midjourney', 'grok', 'llm', 'ai'] },
  { name: '开发与代码', keywords: ['github', 'gitlab', 'stackoverflow', 'npmjs', 'developer', 'docs', 'api', 'vercel', 'cloudflare', 'docker', 'vscode'] },
  { name: '设计与灵感', keywords: ['figma', 'dribbble', 'behance', 'artstation', 'awwwards', 'stitch', 'canva', 'iconfont', 'unsplash'] },
  { name: '影音与社区', keywords: ['youtube', 'bilibili', 'netflix', 'spotify', 'discord', 'reddit', 'x.com', 'twitter'] }
];

function isValidHttpOrFileUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  try {
    const parsed = new URL(url.trim());
    return ['http:', 'https:', 'file:', 'ftp:'].includes(parsed.protocol);
  } catch {
    return false;
  }
}

async function saveUpdatedPayload({
  configPath,
  snapshotsDir,
  payload,
  bookmarks = payload.bookmarks,
  preferences = payload.preferences,
  icons = payload.icons,
  createSnapshot = true,
  operation = 'edit'
}) {
  return await withMcpEditLock(path.dirname(configPath), operation, async () => {
    if (createSnapshot) {
      await createSnapshotIfExists(configPath, snapshotsDir);
    }
    const nextPayload = createBackupPayload({
      mode: payload.mode,
      bookmarks,
      preferences,
      customIcons: icons?.customIcons || {},
      customIconFingerprints: icons?.customIconFingerprints || {},
      siteIconBackgrounds: icons?.siteIconBackgrounds || {},
      siteIconBackgroundFingerprints: icons?.siteIconBackgroundFingerprints || {},
      siteIcons: icons?.siteIcons || {},
      includeSiteIcons: true
    });
    await atomicWriteText(configPath, JSON.stringify(nextPayload, null, 2));
    return nextPayload;
  });
}

function pruneTreeView(node, maxDepth = Infinity, depth = 0) {
  if (!node) return null;
  if (node.url !== undefined) {
    return { id: node.id, title: node.title, url: node.url };
  }
  const children = Array.isArray(node.children) ? node.children : [];
  if (depth >= maxDepth) {
    return { id: node.id, title: node.title, childCount: children.length };
  }
  return {
    id: node.id,
    title: node.title,
    children: children.map(c => pruneTreeView(c, maxDepth, depth + 1)).filter(Boolean)
  };
}

// ========== 模块 1：书签与文件夹管理 ==========

export function listBookmarks({
  configPath = getMarkPadConfigPaths().configPath,
  folderId = PORTABLE_ROOT_ID,
  maxDepth = Infinity
} = {}) {
  const loaded = readAndValidateConfig(configPath);
  if (!loaded.ok) return loaded;

  const target = folderId === PORTABLE_ROOT_ID
    ? loaded.payload.bookmarks
    : findNodeInTree(loaded.payload.bookmarks, folderId);
  if (!target || target.url !== undefined) {
    return { ok: false, error: `未找到文件夹：${folderId}` };
  }
  const stats = countTreeStats(target);
  return {
    ok: true,
    configPath,
    stats,
    tree: pruneTreeView(target, Number.isFinite(Number(maxDepth)) ? Number(maxDepth) : Infinity)
  };
}

export function searchBookmarks({
  configPath = getMarkPadConfigPaths().configPath,
  query = ''
} = {}) {
  const loaded = readAndValidateConfig(configPath);
  if (!loaded.ok) return loaded;

  const q = String(query || '').trim().toLowerCase();
  if (!q) return { ok: false, error: '搜索关键词 query 不能为空。' };

  const matches = collectNodes(loaded.payload.bookmarks)
    .filter(({ node }) =>
      String(node.title || '').toLowerCase().includes(q)
      || String(node.url || '').toLowerCase().includes(q)
    )
    .map(({ node, path: nodePath }) => ({
      id: node.id,
      title: node.title,
      url: node.url || null,
      kind: node.url ? 'website' : 'folder',
      path: nodePath
    }));

  return { ok: true, query, count: matches.length, matches };
}

export async function createBookmark({
  configPath = getMarkPadConfigPaths().configPath,
  snapshotsDir = getMarkPadConfigPaths().snapshotsDir,
  title,
  url,
  parentId = PORTABLE_ROOT_ID,
  index
} = {}) {
  const loaded = readAndValidateConfig(configPath);
  if (!loaded.ok) return loaded;
  if (!String(title || '').trim()) return { ok: false, error: '书签标题不能为空。' };
  if (!isValidHttpOrFileUrl(url)) return { ok: false, error: '无效的书签 URL（需 http/https/file/ftp）。' };

  const { tree, node } = createInTree(loaded.payload.bookmarks, parentId, String(title).trim(), String(url).trim(), index);
  const next = await saveUpdatedPayload({ configPath, snapshotsDir, payload: loaded.payload, bookmarks: tree });
  return { ok: true, node, revisionId: next.revisionId, contentHash: next.contentHash };
}

export async function createFolder({
  configPath = getMarkPadConfigPaths().configPath,
  snapshotsDir = getMarkPadConfigPaths().snapshotsDir,
  title,
  parentId = PORTABLE_ROOT_ID,
  index
} = {}) {
  const loaded = readAndValidateConfig(configPath);
  if (!loaded.ok) return loaded;
  if (!String(title || '').trim()) return { ok: false, error: '文件夹名称不能为空。' };

  const { tree, node } = createInTree(loaded.payload.bookmarks, parentId, String(title).trim(), undefined, index);
  const next = await saveUpdatedPayload({ configPath, snapshotsDir, payload: loaded.payload, bookmarks: tree });
  return { ok: true, node, revisionId: next.revisionId, contentHash: next.contentHash };
}

export async function updateBookmark({
  configPath = getMarkPadConfigPaths().configPath,
  snapshotsDir = getMarkPadConfigPaths().snapshotsDir,
  id,
  title,
  url
} = {}) {
  const loaded = readAndValidateConfig(configPath);
  if (!loaded.ok) return loaded;
  if (!id || String(id) === PORTABLE_ROOT_ID) return { ok: false, error: '无效的节点 ID。' };

  const existing = findNodeInTree(loaded.payload.bookmarks, id);
  if (!existing) return { ok: false, error: `未找到节点：${id}` };
  const nextTitle = title !== undefined ? String(title).trim() : existing.title;
  if (!nextTitle) return { ok: false, error: '标题不能为空。' };
  if (url !== undefined && existing.url !== undefined && !isValidHttpOrFileUrl(url)) {
    return { ok: false, error: '无效的书签 URL。' };
  }

  const { tree, node } = updateInTree(
    loaded.payload.bookmarks,
    id,
    nextTitle,
    url !== undefined && existing.url !== undefined ? String(url).trim() : undefined
  );
  const next = await saveUpdatedPayload({ configPath, snapshotsDir, payload: loaded.payload, bookmarks: tree });
  return { ok: true, node, revisionId: next.revisionId, contentHash: next.contentHash };
}

export async function moveBookmark({
  configPath = getMarkPadConfigPaths().configPath,
  snapshotsDir = getMarkPadConfigPaths().snapshotsDir,
  id,
  parentId,
  index
} = {}) {
  const loaded = readAndValidateConfig(configPath);
  if (!loaded.ok) return loaded;
  if (!id || !parentId) return { ok: false, error: 'id 和 parentId 不能为空。' };

  const { tree, node, moveInfo } = moveInTree(loaded.payload.bookmarks, id, parentId, index);
  const next = await saveUpdatedPayload({ configPath, snapshotsDir, payload: loaded.payload, bookmarks: tree });
  return { ok: true, node, moveInfo, revisionId: next.revisionId, contentHash: next.contentHash };
}

export async function deleteBookmark({
  configPath = getMarkPadConfigPaths().configPath,
  snapshotsDir = getMarkPadConfigPaths().snapshotsDir,
  id
} = {}) {
  const loaded = readAndValidateConfig(configPath);
  if (!loaded.ok) return loaded;
  if (!id || String(id) === PORTABLE_ROOT_ID) return { ok: false, error: '不能删除根节点。' };

  const { tree, removeInfo } = removeInTree(loaded.payload.bookmarks, id);
  const icons = {
    ...(loaded.payload.icons || {}),
    customIcons: { ...(loaded.payload.icons?.customIcons || {}) },
    siteIconBackgrounds: { ...(loaded.payload.icons?.siteIconBackgrounds || {}) }
  };
  delete icons.customIcons[id];
  delete icons.siteIconBackgrounds[id];

  const next = await saveUpdatedPayload({ configPath, snapshotsDir, payload: loaded.payload, bookmarks: tree, icons });
  return { ok: true, deletedId: id, removeInfo, revisionId: next.revisionId, contentHash: next.contentHash };
}

export async function batchOrganizeBookmarks({
  configPath = getMarkPadConfigPaths().configPath,
  snapshotsDir = getMarkPadConfigPaths().snapshotsDir,
  operations = []
} = {}) {
  const loaded = readAndValidateConfig(configPath);
  if (!loaded.ok) return loaded;
  if (!Array.isArray(operations) || !operations.length) {
    return { ok: false, error: 'operations 不能为空。' };
  }

  let tree = loaded.payload.bookmarks;
  const icons = {
    ...(loaded.payload.icons || {}),
    customIcons: { ...(loaded.payload.icons?.customIcons || {}) },
    siteIconBackgrounds: { ...(loaded.payload.icons?.siteIconBackgrounds || {}) }
  };
  const tempIdMap = new Map();
  const resolveRef = (ref) => (ref && tempIdMap.has(ref) ? tempIdMap.get(ref) : ref);
  const applied = [];

  for (const op of operations) {
    if (!op || typeof op !== 'object') return { ok: false, error: '包含无效操作项。' };
    if (op.type === 'createFolder') {
      const parentId = resolveRef(op.parentId || PORTABLE_ROOT_ID);
      const res = createInTree(tree, parentId, String(op.title || '').trim(), undefined, op.index);
      tree = res.tree;
      if (op.tempId) tempIdMap.set(op.tempId, res.node.id);
      applied.push({ type: 'createFolder', id: res.node.id, title: res.node.title });
    } else if (op.type === 'move') {
      const id = resolveRef(op.id);
      const parentId = resolveRef(op.parentId || PORTABLE_ROOT_ID);
      const res = moveInTree(tree, id, parentId, op.index);
      tree = res.tree;
      applied.push({ type: 'move', id, parentId });
    } else if (op.type === 'rename') {
      const id = resolveRef(op.id);
      const res = updateInTree(tree, id, String(op.title || '').trim());
      tree = res.tree;
      applied.push({ type: 'rename', id, title: res.node.title });
    } else if (op.type === 'delete') {
      const id = resolveRef(op.id);
      const res = removeInTree(tree, id);
      tree = res.tree;
      delete icons.customIcons[id];
      delete icons.siteIconBackgrounds[id];
      applied.push({ type: 'delete', id });
    } else {
      return { ok: false, error: `不支持的批量操作类型：${String(op.type)}` };
    }
  }

  const next = await saveUpdatedPayload({ configPath, snapshotsDir, payload: loaded.payload, bookmarks: tree, icons });
  return {
    ok: true,
    appliedCount: applied.length,
    applied,
    createdFolderIds: Object.fromEntries(tempIdMap),
    revisionId: next.revisionId,
    contentHash: next.contentHash
  };
}

// ========== 模块 2：书签体检与归类建议 ==========

export function auditBookmarks({
  configPath = getMarkPadConfigPaths().configPath
} = {}) {
  const loaded = readAndValidateConfig(configPath);
  if (!loaded.ok) return loaded;

  const nodes = collectNodes(loaded.payload.bookmarks);
  const byNormalizedUrl = new Map();
  const emptyFolders = [];
  const domainCounts = new Map();
  const rootBookmarks = [];

  for (const { node, path: nodePath } of nodes) {
    if (!node.url) {
      if (!node.children || node.children.length === 0) {
        emptyFolders.push({ id: node.id, title: node.title, path: nodePath });
      }
      continue;
    }

    const normUrl = normalizeUrlForMatch(node.url);
    if (!byNormalizedUrl.has(normUrl)) byNormalizedUrl.set(normUrl, []);
    byNormalizedUrl.get(normUrl).push({ id: node.id, title: node.title, url: node.url, path: nodePath });

    let hostname = '';
    try {
      hostname = new URL(node.url).hostname.replace(/^www\./i, '');
    } catch {}
    if (hostname) {
      domainCounts.set(hostname, (domainCounts.get(hostname) || 0) + 1);
    }

    const isRootChild = !nodePath.includes(' / ');
    if (isRootChild) {
      rootBookmarks.push({ id: node.id, title: node.title, url: node.url, hostname });
    }
  }

  const duplicates = [];
  for (const [url, items] of byNormalizedUrl.entries()) {
    if (items.length > 1) duplicates.push({ url, count: items.length, items });
  }

  const domainStats = [...domainCounts.entries()]
    .map(([domain, count]) => ({ domain, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 20);

  const suggestedGroups = [];
  const assignedIds = new Set();

  for (const rule of TOPIC_RULES) {
    const matched = rootBookmarks.filter(bm => {
      if (assignedIds.has(bm.id)) return false;
      const hay = `${bm.title} ${bm.url}`.toLowerCase();
      return rule.keywords.some(kw => hay.includes(kw));
    });
    if (matched.length >= 2) {
      matched.forEach(m => assignedIds.add(m.id));
      suggestedGroups.push({
        suggestedFolderTitle: rule.name,
        reason: 'topic-match',
        bookmarkIds: matched.map(m => m.id),
        items: matched.map(m => ({ id: m.id, title: m.title, url: m.url }))
      });
    }
  }

  const byRootDomain = new Map();
  for (const bm of rootBookmarks) {
    if (assignedIds.has(bm.id) || !bm.hostname) continue;
    if (!byRootDomain.has(bm.hostname)) byRootDomain.set(bm.hostname, []);
    byRootDomain.get(bm.hostname).push(bm);
  }
  for (const [domain, items] of byRootDomain.entries()) {
    if (items.length >= 2) {
      suggestedGroups.push({
        suggestedFolderTitle: domain,
        reason: 'same-domain',
        bookmarkIds: items.map(m => m.id),
        items: items.map(m => ({ id: m.id, title: m.title, url: m.url }))
      });
    }
  }

  return {
    ok: true,
    stats: countTreeStats(loaded.payload.bookmarks),
    duplicates,
    emptyFolders,
    domainStats,
    suggestedGroups
  };
}

// ========== 模块 3：图标管理扩展 ==========

function findTargetsByIdOrUrl(payload, bookmarkId, url) {
  const nodes = collectNodes(payload.bookmarks).map(entry => entry.node);
  if (bookmarkId) {
    const found = nodes.find(n => String(n.id) === String(bookmarkId));
    return found ? [found] : [];
  }
  if (url) {
    const targetUrl = normalizeUrlForMatch(url);
    return nodes.filter(n => n.url && normalizeUrlForMatch(n.url) === targetUrl);
  }
  return [];
}

export async function setSiteIconBackground({
  configPath = getMarkPadConfigPaths().configPath,
  snapshotsDir = getMarkPadConfigPaths().snapshotsDir,
  bookmarkId,
  url,
  background = { mode: 'raw' },
  scale = 1
} = {}) {
  const loaded = readAndValidateConfig(configPath);
  if (!loaded.ok) return loaded;

  const targets = findTargetsByIdOrUrl(loaded.payload, bookmarkId, url);
  if (!targets.length) return { ok: false, error: '未找到匹配的书签。' };

  const normalizedBg = normalizeIconBackground(background);
  const normalizedScale = normalizeIconScale(scale);
  const value = normalizedScale !== 1 ? { ...normalizedBg, scale: normalizedScale } : normalizedBg;

  const icons = {
    ...(loaded.payload.icons || {}),
    siteIconBackgrounds: { ...(loaded.payload.icons?.siteIconBackgrounds || {}) },
    siteIconBackgroundFingerprints: { ...(loaded.payload.icons?.siteIconBackgroundFingerprints || {}) }
  };

  for (const target of targets) {
    const fp = computeBookmarkFingerprint(target);
    if (value.mode === 'raw' && value.scale === undefined) {
      delete icons.siteIconBackgrounds[target.id];
      if (fp) delete icons.siteIconBackgroundFingerprints[fp];
    } else {
      icons.siteIconBackgrounds[target.id] = value;
      if (fp) icons.siteIconBackgroundFingerprints[fp] = value;
    }
  }

  const next = await saveUpdatedPayload({ configPath, snapshotsDir, payload: loaded.payload, icons });
  return { ok: true, updatedIds: targets.map(t => t.id), revisionId: next.revisionId, contentHash: next.contentHash };
}

export async function removeCustomIcon({
  configPath = getMarkPadConfigPaths().configPath,
  snapshotsDir = getMarkPadConfigPaths().snapshotsDir,
  bookmarkId,
  url
} = {}) {
  const loaded = readAndValidateConfig(configPath);
  if (!loaded.ok) return loaded;

  const targets = findTargetsByIdOrUrl(loaded.payload, bookmarkId, url);
  if (!targets.length) return { ok: false, error: '未找到匹配的书签或文件夹。' };

  const icons = {
    ...(loaded.payload.icons || {}),
    customIcons: { ...(loaded.payload.icons?.customIcons || {}) },
    customIconFingerprints: { ...(loaded.payload.icons?.customIconFingerprints || {}) }
  };

  for (const target of targets) {
    delete icons.customIcons[target.id];
    const fp = computeBookmarkFingerprint(target);
    if (fp) delete icons.customIconFingerprints[fp];
  }

  const next = await saveUpdatedPayload({ configPath, snapshotsDir, payload: loaded.payload, icons });
  return { ok: true, removedIds: targets.map(t => t.id), revisionId: next.revisionId, contentHash: next.contentHash };
}

// ========== 模块 4：全部 12 项外观与行为偏好读写 ==========

export function getPreferences({
  configPath = getMarkPadConfigPaths().configPath
} = {}) {
  const loaded = readAndValidateConfig(configPath);
  if (!loaded.ok) return loaded;

  const stored = loaded.payload.preferences || {};
  const effective = { ...DEFAULT_PREFERENCES, ...stored };
  return { ok: true, preferences: effective, storedPreferences: stored, defaults: DEFAULT_PREFERENCES };
}

function validatePreferenceValue(key, rawValue) {
  if (rawValue === undefined || rawValue === null) return { ok: false, error: `${key} 不能为空` };
  const val = String(rawValue).trim();
  if (key === 'themeMode') return ['light', 'dark'].includes(val) ? { ok: true, value: val } : { ok: false, error: 'themeMode 仅支持 light 或 dark' };
  if (key === 'useBuiltinIcons') return ['on', 'off'].includes(val) ? { ok: true, value: val } : { ok: false, error: 'useBuiltinIcons 仅支持 on 或 off' };
  if (key === 'cardTransparent') return ['on', 'off'].includes(val) ? { ok: true, value: val } : { ok: false, error: 'cardTransparent 仅支持 on 或 off' };
  if (key === 'openMode') return ['current', 'new'].includes(val) ? { ok: true, value: val } : { ok: false, error: 'openMode 仅支持 current 或 new' };
  if (key === 'cardFontFamily') return FONT_FAMILIES.has(val) ? { ok: true, value: val } : { ok: false, error: 'cardFontFamily 不支持该字体' };
  if (key === 'language') return (val === 'auto' || SUPPORTED_LOCALES.includes(val)) ? { ok: true, value: val } : { ok: false, error: 'language 不受支持' };

  const num = Number(val);
  if (!Number.isFinite(num)) return { ok: false, error: `${key} 必须是数字` };
  if (key === 'cardSize') return { ok: true, value: String(Math.min(200, Math.max(80, Math.round(num)))) };
  if (key === 'cardRadiusPercent') return { ok: true, value: String(Math.min(50, Math.max(0, Math.round(num)))) };
  if (key === 'cardGap') return { ok: true, value: String(Math.min(64, Math.max(8, Math.round(num / 4) * 4))) };
  if (key === 'headerOpacity') return { ok: true, value: String(Math.min(100, Math.max(55, Math.round(num)))) };
  if (key === 'cardTitleSize') return { ok: true, value: String(Math.min(20, Math.max(14, Math.round(num)))) };
  if (key === 'cardTitleTracking') return { ok: true, value: String(Math.min(8, Math.max(-2, Math.round(num)))) };

  return { ok: false, error: `未知偏好项：${key}` };
}

export async function updatePreferences({
  configPath = getMarkPadConfigPaths().configPath,
  snapshotsDir = getMarkPadConfigPaths().snapshotsDir,
  preferences = {}
} = {}) {
  const loaded = readAndValidateConfig(configPath);
  if (!loaded.ok) return loaded;
  if (!preferences || typeof preferences !== 'object' || !Object.keys(preferences).length) {
    return { ok: false, error: 'preferences 不能为空。' };
  }

  const nextPrefs = { ...(loaded.payload.preferences || {}) };
  for (const [key, rawValue] of Object.entries(preferences)) {
    if (!Object.hasOwn(DEFAULT_PREFERENCES, key)) {
      return { ok: false, error: `未知偏好项：${key}` };
    }
    const checked = validatePreferenceValue(key, rawValue);
    if (!checked.ok) return checked;
    nextPrefs[key] = checked.value;
  }

  const next = await saveUpdatedPayload({ configPath, snapshotsDir, payload: loaded.payload, preferences: nextPrefs });
  return {
    ok: true,
    preferences: { ...DEFAULT_PREFERENCES, ...next.preferences },
    revisionId: next.revisionId,
    contentHash: next.contentHash
  };
}

// ========== 模块 5：快照与恢复管理 ==========

export function listSnapshots({
  snapshotsDir = getMarkPadConfigPaths().snapshotsDir
} = {}) {
  if (!fs.existsSync(snapshotsDir)) {
    return { ok: true, snapshotsDir, count: 0, snapshots: [] };
  }
  const names = fs.readdirSync(snapshotsDir)
    .filter(name => SNAPSHOT_NAME_RE.test(name))
    .sort()
    .reverse();

  const snapshots = names.map(filename => {
    const filePath = path.join(snapshotsDir, filename);
    try {
      const parsed = validateBackupPayload(fs.readFileSync(filePath, 'utf8'));
      const stats = countTreeStats(parsed.bookmarks);
      return {
        filename,
        exportedAt: parsed.exportedAt,
        contentHash: parsed.contentHash,
        bookmarkCount: stats.bookmarkCount,
        folderCount: stats.folderCount,
        customIconCount: Object.keys(parsed.icons?.customIcons || {}).length
      };
    } catch {
      return { filename, corrupted: true };
    }
  });

  return { ok: true, snapshotsDir, count: snapshots.length, snapshots };
}

export async function createSnapshot({
  configPath = getMarkPadConfigPaths().configPath,
  snapshotsDir = getMarkPadConfigPaths().snapshotsDir
} = {}) {
  return await withMcpEditLock(path.dirname(configPath), 'create_snapshot', async () => {
    const loaded = readAndValidateConfig(configPath);
    if (!loaded.ok) return loaded;
    const created = await createSnapshotIfExists(configPath, snapshotsDir);
    return { ok: true, ...created };
  });
}

export async function restoreSnapshot({
  configPath = getMarkPadConfigPaths().configPath,
  snapshotsDir = getMarkPadConfigPaths().snapshotsDir,
  filename,
  selection = { bookmarks: true, preferences: true, icons: true }
} = {}) {
  const name = String(filename || '').trim();
  if (!SNAPSHOT_NAME_RE.test(name)) {
    return { ok: false, error: '无效的快照文件名。' };
  }
  const snapPath = path.join(snapshotsDir, name);
  if (!fs.existsSync(snapPath)) {
    return { ok: false, error: `快照不存在：${name}` };
  }

  const snapPayload = validateBackupPayload(fs.readFileSync(snapPath, 'utf8'));
  const currentLoaded = readAndValidateConfig(configPath);
  const basePayload = currentLoaded.ok ? currentLoaded.payload : snapPayload;

  const sel = {
    bookmarks: selection?.bookmarks !== false,
    preferences: selection?.preferences !== false,
    icons: selection?.icons !== false
  };

  const next = await saveUpdatedPayload({
    configPath,
    snapshotsDir,
    payload: basePayload,
    bookmarks: sel.bookmarks ? snapPayload.bookmarks : basePayload.bookmarks,
    preferences: sel.preferences ? snapPayload.preferences : basePayload.preferences,
    icons: sel.icons ? snapPayload.icons : basePayload.icons,
    createSnapshot: currentLoaded.ok
  });

  return {
    ok: true,
    restoredFrom: name,
    selection: sel,
    revisionId: next.revisionId,
    contentHash: next.contentHash,
    configPath
  };
}

// ========== 模块 6：GitHub 私有 Gist 云端备份与恢复 ==========

const REMOTE_META_FILENAME = 'mcp-remote.json';

function resolveGithubToken({ token, env = process.env } = {}) {
  const direct = typeof token === 'string' && token.trim() ? token.trim() : '';
  if (direct) return direct;
  const fromEnv = (env?.GITHUB_TOKEN || env?.GH_TOKEN || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const cliToken = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', timeout: 5000 }).trim();
    if (cliToken) return cliToken;
  } catch {}
  return '';
}

function readRemoteMeta(baseDir) {
  const metaPath = path.join(baseDir, REMOTE_META_FILENAME);
  if (!fs.existsSync(metaPath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function writeRemoteMeta(baseDir, meta) {
  const metaPath = path.join(baseDir, REMOTE_META_FILENAME);
  const safeMeta = {
    gistId: typeof meta?.gistId === 'string' ? meta.gistId : '',
    lastBackupAt: typeof meta?.lastBackupAt === 'string' ? meta.lastBackupAt : ''
  };
  await atomicWriteText(metaPath, JSON.stringify(safeMeta, null, 2));
}

export async function backupToGithubGist({
  configPath = getMarkPadConfigPaths().configPath,
  baseDir = getMarkPadConfigPaths().baseDir,
  gistId,
  token,
  fetchImpl = globalThis.fetch
} = {}) {
  return await withMcpEditLock(baseDir, 'backup_to_github_gist', async () => {
    const loaded = readAndValidateConfig(configPath);
    if (!loaded.ok) return loaded;

    const resolvedToken = resolveGithubToken({ token });
    if (!resolvedToken) {
      return {
        ok: false,
        error: '未获取到 GitHub Token。请先运行 `gh auth login`（需 gist 权限）或设置 GITHUB_TOKEN 环境变量。'
      };
    }

    const meta = readRemoteMeta(baseDir);
    const targetGistId = (typeof gistId === 'string' && gistId.trim()) ? gistId.trim() : (meta.gistId || '');
    const adapter = createRemoteSyncAdapter(fetchImpl);
    const pushRes = await adapter.push(
      { provider: 'gist', gistId: targetGistId },
      { token: resolvedToken },
      { payload: loaded.payload, force: true }
    );

    const now = new Date().toISOString();
    await writeRemoteMeta(baseDir, { gistId: pushRes.gistId, lastBackupAt: now });

    const stats = countTreeStats(loaded.payload.bookmarks);
    return {
      ok: true,
      gistId: pushRes.gistId,
      gistUrl: `https://gist.github.com/${pushRes.gistId}`,
      visibility: 'secret',
      remoteRev: pushRes.remoteRev,
      bookmarkCount: stats.bookmarkCount,
      folderCount: stats.folderCount,
      customIconCount: Object.keys(loaded.payload.icons?.customIcons || {}).length,
      revisionId: loaded.payload.revisionId,
      contentHash: loaded.payload.contentHash,
      updatedAt: now
    };
  });
}

export async function restoreFromGithubGist({
  configPath = getMarkPadConfigPaths().configPath,
  snapshotsDir = getMarkPadConfigPaths().snapshotsDir,
  baseDir = getMarkPadConfigPaths().baseDir,
  gistId,
  token,
  selection = { bookmarks: true, preferences: true, icons: true },
  fetchImpl = globalThis.fetch
} = {}) {
  return await withMcpEditLock(baseDir, 'restore_from_github_gist', async () => {
    const resolvedToken = resolveGithubToken({ token });
    if (!resolvedToken) {
      return {
        ok: false,
        error: '未获取到 GitHub Token。请先运行 `gh auth login`（需 gist 权限）或设置 GITHUB_TOKEN 环境变量。'
      };
    }

    const meta = readRemoteMeta(baseDir);
    const targetGistId = (typeof gistId === 'string' && gistId.trim()) ? gistId.trim() : (meta.gistId || '');
    if (!targetGistId) {
      return { ok: false, error: '未指定 gistId，且本地 mcp-remote.json 中也没有已记录的 Gist ID。' };
    }

    const adapter = createRemoteSyncAdapter(fetchImpl);
    const pullRes = await adapter.pull(
      { provider: 'gist', gistId: targetGistId },
      { token: resolvedToken }
    );

    const remotePayload = pullRes.payload;
    const currentLoaded = readAndValidateConfig(configPath);
    const basePayload = currentLoaded.ok ? currentLoaded.payload : remotePayload;
    const sel = {
      bookmarks: selection?.bookmarks !== false,
      preferences: selection?.preferences !== false,
      icons: selection?.icons !== false
    };

    const next = await saveUpdatedPayload({
      configPath,
      snapshotsDir,
      payload: basePayload,
      bookmarks: sel.bookmarks ? remotePayload.bookmarks : basePayload.bookmarks,
      preferences: sel.preferences ? remotePayload.preferences : basePayload.preferences,
      icons: sel.icons ? remotePayload.icons : basePayload.icons,
      createSnapshot: currentLoaded.ok,
      operation: 'restore_from_github_gist'
    });

    return {
      ok: true,
      gistId: targetGistId,
      gistUrl: `https://gist.github.com/${targetGistId}`,
      selection: sel,
      revisionId: next.revisionId,
      contentHash: next.contentHash,
      configPath
    };
  });
}
