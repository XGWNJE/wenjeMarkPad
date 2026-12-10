import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { findLibraryIcon, getLibraryIconById } from '../core/icons/IconLibraryProvider.js';
import { buildIconPrompt } from '../core/icons/IconPrompt.js';
import { sanitizeSvg } from '../core/icons/IconSanitizer.js';
import { normalizeIconBackground } from '../core/icons/IconBackground.js';
import {
  MAX_ANIMATED_ICON_UPLOAD_BYTES,
  createCustomIconRecord,
  normalizeIconScale
} from '../core/icons/IconUploadProcessor.js';
import { createBackupPayload, validateBackupPayload } from '../core/sync/BackupSnapshot.js';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const CONFIG_FILENAME = 'markpad-config.json';
const EDIT_LOCK_FILENAME = 'mcp-edit.lock';
const SNAPSHOTS_DIRNAME = 'snapshots';
const DEFAULT_OP_LOCK_TTL_MS = 30_000;
const DEFAULT_SESSION_LOCK_TTL_MS = 60_000;
export const SNAPSHOT_NAME_RE = /^markpad-[\w.-]+\.json$/;
const LOCK_ERROR_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const IMAGE_DATA_URL_RE = /^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=\s]+$/i;

export function getMarkPadConfigPaths(env = process.env) {
  const baseDir = env?.MARKPAD_CONFIG_DIR
    ? path.resolve(env.MARKPAD_CONFIG_DIR)
    : path.join(os.homedir(), '.markpad');
  return {
    baseDir,
    configPath: path.join(baseDir, CONFIG_FILENAME),
    snapshotsDir: path.join(baseDir, SNAPSHOTS_DIRNAME)
  };
}

export function computeBookmarkFingerprint(bookmark) {
  if (!bookmark) return null;
  if (bookmark.url) {
    try {
      const parsed = new URL(String(bookmark.url).trim());
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        parsed.hash = '';
        return `url:${parsed.href}`;
      }
      return `url:${parsed.href}`;
    } catch {
      const raw = String(bookmark.url).trim();
      return raw ? `url:${raw}` : null;
    }
  }
  const title = String(bookmark.title ?? '').trim().toLowerCase();
  return title ? `folder:${title}` : null;
}

export function normalizeUrlForMatch(url) {
  try {
    const parsed = new URL(String(url).trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      parsed.hash = '';
    }
    return parsed.href;
  } catch {
    return String(url || '').trim();
  }
}

function formatSnapshotTimestamp(date = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export async function atomicWriteText(targetPath, text, maxAttempts = 5) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, text, 'utf8');
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        fs.renameSync(tmpPath, targetPath);
        return;
      } catch (err) {
        if (!LOCK_ERROR_CODES.has(err?.code) || attempt === maxAttempts - 1) {
          throw err;
        }
        await sleep(50 * (attempt + 1));
      }
    }
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
  }
}

export function readAndValidateConfig(configPath) {
  if (!fs.existsSync(configPath)) {
    return {
      ok: false,
      missingConfig: true,
      configPath,
      error: `未找到 MarkPad 配置文件：${configPath}。请先在 MarkPad 设置 ->「数据与同步」中连接本机统一配置并同步一次。`
    };
  }
  const raw = fs.readFileSync(configPath, 'utf8');
  const payload = validateBackupPayload(raw);
  return { ok: true, payload };
}

export function collectNodes(rootNode) {
  const items = [];
  const walk = (node, trail = []) => {
    if (!node) return;
    const isRoot = node.id === 'mp-root' || node.id === '0';
    const nextTrail = isRoot ? trail : [...trail, node.title || ''];
    if (!isRoot) {
      items.push({ node, path: nextTrail.join(' / ') });
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child, nextTrail);
    }
  };
  walk(rootNode, []);
  return items;
}

export function listUncoveredBookmarks({
  configPath = getMarkPadConfigPaths().configPath,
  includeFolders = false
} = {}) {
  const loaded = readAndValidateConfig(configPath);
  if (!loaded.ok) return loaded;

  const { payload } = loaded;
  const customIcons = payload.icons?.customIcons || {};
  const customFps = payload.icons?.customIconFingerprints || {};
  const siteIcons = payload.icons?.siteIcons || {};
  const allNodes = collectNodes(payload.bookmarks);

  const uncovered = [];
  let totalBookmarks = 0;
  let coveredCount = 0;

  for (const { node, path: nodePath } of allNodes) {
    const isFolder = !node.url;
    if (isFolder && !includeFolders) continue;
    totalBookmarks += 1;

    const fp = computeBookmarkFingerprint(node);
    const customRecord = customIcons[node.id] || (fp ? customFps[fp] : null);
    const explicitSite = customRecord?.kind === 'site';
    const hasCustom = Boolean(customRecord && !explicitSite);
    const builtin = explicitSite ? null : findLibraryIcon(node, { kind: isFolder ? 'folder' : 'website' });

    if (hasCustom || builtin) {
      coveredCount += 1;
      continue;
    }

    const siteKey = node.url ? normalizeUrlForMatch(node.url) : null;
    uncovered.push({
      id: node.id,
      title: node.title || '',
      url: node.url || null,
      kind: isFolder ? 'folder' : 'website',
      path: nodePath,
      fingerprint: fp,
      explicitSite,
      hasSiteIcon: Boolean(siteKey && siteIcons[siteKey]?.model?.value)
    });
  }

  return {
    ok: true,
    configPath,
    totalBookmarks,
    coveredCount,
    uncoveredCount: uncovered.length,
    uncovered
  };
}

export function getIconDesignSpec({
  title = 'new website',
  kind = 'website',
  includeSampleSvg = true
} = {}) {
  const normalizedKind = kind === 'folder' ? 'folder' : 'website';
  const prompt = buildIconPrompt(title, normalizedKind);
  let sampleSvg = null;
  if (includeSampleSvg) {
    const sampleFile = normalizedKind === 'folder' ? 'archive.svg' : 'github.svg';
    const samplePath = path.join(REPO_ROOT, 'assets', 'bookmark-icons', 'flat', sampleFile);
    try {
      sampleSvg = fs.readFileSync(samplePath, 'utf8');
    } catch {}
  }

  return {
    ok: true,
    kind: normalizedKind,
    title: String(title || '').trim() || 'new website',
    prompt,
    constraints: {
      canvas: '256x256 square viewBox="0 0 256 256"',
      subjectRatio: '72%–76% of longest side, >=12% margin on every side',
      defaultBackground: '#f5f3ed',
      folderColors: { body: '#7c8b88', badge: '#e6c58e' },
      style: 'Clean solid flat fills; no gradients, shadows, filters, scripts, external refs, or embedded images'
    },
    ...(sampleSvg ? { sampleSvg } : {})
  };
}

export function validateSvgIcon(svgText) {
  if (typeof svgText !== 'string' || !svgText.trim()) {
    return { ok: false, sanitizedSvg: null, reason: 'SVG 内容不能为空。' };
  }
  const sanitized = sanitizeSvg(svgText);
  if (!sanitized) {
    return { ok: false, sanitizedSvg: null, reason: 'SVG 格式无效或未通过安全校验。' };
  }
  return { ok: true, sanitizedSvg: sanitized, reason: null };
}

function buildCustomIconEntry(item) {
  const background = normalizeIconBackground(item.background);
  const scale = normalizeIconScale(item.scale);

  if (typeof item.svg === 'string' && item.svg.trim()) {
    const check = validateSvgIcon(item.svg);
    if (!check.ok) {
      return { ok: false, reason: check.reason };
    }
    return {
      ok: true,
      record: createCustomIconRecord({
        kind: 'svg',
        data: check.sanitizedSvg,
        background,
        scale
      })
    };
  }

  if (typeof item.imageDataUrl === 'string' && item.imageDataUrl.trim()) {
    const dataUrl = item.imageDataUrl.trim();
    if (!IMAGE_DATA_URL_RE.test(dataUrl)) {
      return { ok: false, reason: 'imageDataUrl 必须是合法的 base64 图片 data URL（png/jpeg/webp/gif/svg+xml）。' };
    }
    if (Buffer.byteLength(dataUrl, 'utf8') > MAX_ANIMATED_ICON_UPLOAD_BYTES * 1.4) {
      return { ok: false, reason: '图片体积超出限制。' };
    }
    return {
      ok: true,
      record: createCustomIconRecord({
        kind: 'image',
        data: dataUrl,
        background,
        scale
      })
    };
  }

  if (typeof item.builtinIconId === 'string' && item.builtinIconId.trim()) {
    const icon = getLibraryIconById(item.builtinIconId.trim());
    if (!icon) {
      return { ok: false, reason: `未找到内置图标 ID：${item.builtinIconId}` };
    }
    return {
      ok: true,
      record: {
        version: 4,
        kind: 'builtin',
        iconId: icon.id,
        background,
        scale
      }
    };
  }

  return { ok: false, reason: '必须提供 svg、imageDataUrl 或 builtinIconId 之一。' };
}

export async function createSnapshotIfExists(configPath, snapshotsDir, maxSnapshots = 10) {
  if (!fs.existsSync(configPath)) return null;
  fs.mkdirSync(snapshotsDir, { recursive: true });
  const prevText = fs.readFileSync(configPath, 'utf8');
  const rand = crypto.randomBytes(2).toString('hex');
  const snapName = `markpad-${formatSnapshotTimestamp()}-${rand}.json`;
  const snapPath = path.join(snapshotsDir, snapName);
  await atomicWriteText(snapPath, prevText);
  const names = fs.readdirSync(snapshotsDir)
    .filter(name => SNAPSHOT_NAME_RE.test(name))
    .sort()
    .reverse();
  for (const oldName of names.slice(maxSnapshots)) {
    try {
      fs.unlinkSync(path.join(snapshotsDir, oldName));
    } catch {}
  }
  return { filename: snapName, path: snapPath };
}

export function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export function readEditLock(baseDir = getMarkPadConfigPaths().baseDir) {
  const lockPath = path.join(baseDir, EDIT_LOCK_FILENAME);
  if (!fs.existsSync(lockPath)) return { locked: false };
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') {
      try { fs.unlinkSync(lockPath); } catch {}
      return { locked: false };
    }
    const expiresAt = Number(parsed.expiresAt) || 0;
    const expired = expiresAt <= Date.now();
    const alive = isPidAlive(parsed.pid);
    if (expired || !alive) {
      try { fs.unlinkSync(lockPath); } catch {}
      return { locked: false };
    }
    return {
      locked: true,
      owner: String(parsed.owner || 'markpad-mcp'),
      pid: Number(parsed.pid),
      operation: String(parsed.operation || ''),
      startedAt: String(parsed.startedAt || ''),
      expiresAt,
      session: Boolean(parsed.session)
    };
  } catch {
    return { locked: false };
  }
}

export async function acquireEditLock(
  baseDir = getMarkPadConfigPaths().baseDir,
  { operation = 'edit', ttlMs = DEFAULT_OP_LOCK_TTL_MS, session = false } = {}
) {
  const current = readEditLock(baseDir);
  if (current.locked && current.pid !== process.pid) {
    return { ok: false, error: '当前有其他 MCP 编辑会话正在进行，请稍后重试。', lock: current };
  }
  const now = Date.now();
  const effectiveTtl = Math.max(1000, Number(ttlMs) || (session ? DEFAULT_SESSION_LOCK_TTL_MS : DEFAULT_OP_LOCK_TTL_MS));
  const payload = {
    owner: 'markpad-mcp',
    pid: process.pid,
    operation: String(operation || 'edit'),
    startedAt: current.locked && current.pid === process.pid ? current.startedAt : new Date(now).toISOString(),
    expiresAt: now + effectiveTtl,
    session: Boolean(session || (current.locked && current.pid === process.pid && current.session))
  };
  await atomicWriteText(path.join(baseDir, EDIT_LOCK_FILENAME), JSON.stringify(payload, null, 2));
  return { ok: true, lock: { locked: true, ...payload } };
}

export function releaseEditLock(baseDir = getMarkPadConfigPaths().baseDir, { force = false } = {}) {
  const lockPath = path.join(baseDir, EDIT_LOCK_FILENAME);
  if (!fs.existsSync(lockPath)) return { ok: true, released: false };
  try {
    if (!force) {
      const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      if (parsed && Number(parsed.pid) !== process.pid && isPidAlive(parsed.pid)) {
        return { ok: false, error: '无法释放其他存活进程持有的锁。' };
      }
    }
    fs.unlinkSync(lockPath);
    return { ok: true, released: true };
  } catch {
    return { ok: true, released: false };
  }
}

export async function withMcpEditLock(baseDir, operation, fn) {
  const resolvedBase = baseDir || getMarkPadConfigPaths().baseDir;
  const existing = readEditLock(resolvedBase);
  const keepSession = Boolean(existing.locked && existing.pid === process.pid && existing.session);
  const acquired = await acquireEditLock(resolvedBase, {
    operation,
    ttlMs: keepSession ? DEFAULT_SESSION_LOCK_TTL_MS : DEFAULT_OP_LOCK_TTL_MS,
    session: keepSession
  });
  if (!acquired.ok) return acquired;
  try {
    return await fn();
  } finally {
    if (!keepSession) {
      releaseEditLock(resolvedBase);
    }
  }
}

export async function applyBookmarkIcons({
  configPath = getMarkPadConfigPaths().configPath,
  snapshotsDir = getMarkPadConfigPaths().snapshotsDir,
  items = [],
  createSnapshot = true
} = {}) {
  return await withMcpEditLock(path.dirname(configPath), 'apply_bookmark_icons', async () => {
    const loaded = readAndValidateConfig(configPath);
    if (!loaded.ok) return loaded;

    const list = Array.isArray(items) ? items : [];
    if (!list.length) {
      return { ok: false, error: 'items 不能为空。' };
    }

    const { payload } = loaded;
    const nodes = collectNodes(payload.bookmarks).map(entry => entry.node);
    const byId = new Map(nodes.map(node => [String(node.id), node]));
    const byUrl = new Map();
    for (const node of nodes) {
      if (!node.url) continue;
      const norm = normalizeUrlForMatch(node.url);
      if (!byUrl.has(norm)) byUrl.set(norm, []);
      byUrl.get(norm).push(node);
    }

    const customIcons = { ...(payload.icons?.customIcons || {}) };
    const customFps = { ...(payload.icons?.customIconFingerprints || {}) };
    const updatedIds = [];
    const failed = [];

    for (const item of list) {
      if (!item || typeof item !== 'object') {
        failed.push({ item, reason: '无效条目' });
        continue;
      }

      let targets = [];
      if (item.bookmarkId && byId.has(String(item.bookmarkId))) {
        targets = [byId.get(String(item.bookmarkId))];
      } else if (item.url) {
        targets = byUrl.get(normalizeUrlForMatch(item.url)) || [];
      }

      if (!targets.length) {
        failed.push({
          bookmarkId: item.bookmarkId || null,
          url: item.url || null,
          reason: '在 MarkPad 配置中未找到匹配的书签或文件夹。'
        });
        continue;
      }

      const built = buildCustomIconEntry(item);
      if (!built.ok) {
        failed.push({
          bookmarkId: item.bookmarkId || targets[0].id,
          url: item.url || targets[0].url || null,
          reason: built.reason
        });
        continue;
      }

      for (const target of targets) {
        customIcons[target.id] = built.record;
        const fp = computeBookmarkFingerprint(target);
        if (fp) customFps[fp] = built.record;
        updatedIds.push(target.id);
      }
    }

    if (!updatedIds.length) {
      return {
        ok: false,
        updatedCount: 0,
        updatedIds: [],
        failed,
        error: failed[0]?.reason || '没有任何图标写入成功。'
      };
    }

    if (createSnapshot) {
      await createSnapshotIfExists(configPath, snapshotsDir);
    }

    const nextPayload = createBackupPayload({
      mode: payload.mode,
      bookmarks: payload.bookmarks,
      preferences: payload.preferences,
      customIcons,
      customIconFingerprints: customFps,
      siteIconBackgrounds: payload.icons?.siteIconBackgrounds || {},
      siteIconBackgroundFingerprints: payload.icons?.siteIconBackgroundFingerprints || {},
      siteIcons: payload.icons?.siteIcons || {},
      includeSiteIcons: true
    });

    await atomicWriteText(configPath, JSON.stringify(nextPayload, null, 2));

    return {
      ok: true,
      updatedCount: updatedIds.length,
      updatedIds,
      failed,
      revisionId: nextPayload.revisionId,
      contentHash: nextPayload.contentHash,
      configPath
    };
  });
}
