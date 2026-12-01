/**
 * BookmarkFingerprint - 书签与文件夹的稳定指纹计算
 * 用于在 Chrome 重建 bookmarkId 或跨设备恢复后重新匹配自定义图标与背景。
 */

export function normalizeBookmarkUrl(url) {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      parsed.hash = '';
      return parsed.href;
    }
    return parsed.href;
  } catch {
    return trimmed;
  }
}

export function normalizeFolderPath(ancestorTitles = [], title = '') {
  const parts = [...ancestorTitles, title]
    .map(part => String(part ?? '').trim().toLowerCase())
    .filter(Boolean);
  return parts.join('/');
}

export function computeBookmarkFingerprint(node, ancestorTitles = []) {
  if (!node) return null;
  if (node.url) {
    const normalized = normalizeBookmarkUrl(node.url);
    return normalized ? `url:${normalized}` : null;
  }
  const path = normalizeFolderPath(ancestorTitles, node.title || '');
  return path ? `folder:${path}` : null;
}

export function buildTreeFingerprintMap(rootNode) {
  const idToFingerprint = new Map();
  const fingerprintToIds = new Map();

  const walk = (node, ancestors) => {
    if (!node) return;
    const isRoot = node.id === 'mp-root' || node.id === '0';
    if (!isRoot && node.id) {
      const fp = computeBookmarkFingerprint(node, ancestors);
      if (fp) {
        idToFingerprint.set(String(node.id), fp);
        const list = fingerprintToIds.get(fp) || [];
        list.push(String(node.id));
        fingerprintToIds.set(fp, list);
      }
    }
    if (Array.isArray(node.children) && node.children.length) {
      const nextAncestors = isRoot ? ancestors : [...ancestors, node.title || ''];
      for (const child of node.children) {
        walk(child, nextAncestors);
      }
    }
  };

  walk(rootNode, []);
  return { idToFingerprint, fingerprintToIds };
}
