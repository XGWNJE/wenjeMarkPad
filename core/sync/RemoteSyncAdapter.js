/**
 * RemoteSyncAdapter - 统一远程同步适配器（WebDAV 与 GitHub 私有 Gist）
 * 仅在 background.js 或单元测试中运行。
 */
import { validateBackupPayload } from './BackupSnapshot.js';

const DEFAULT_BACKUP_FILENAME = 'markpad-backup.json';

export function normalizeWebDavUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('请输入 WebDAV 地址');
  }
  const parsed = new URL(rawUrl.trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('WebDAV 地址仅支持 HTTP 或 HTTPS');
  }
  if (!parsed.pathname.endsWith('.json')) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, '') + '/' + DEFAULT_BACKUP_FILENAME;
  }
  return parsed.href;
}

export function encodeBasicAuth(username = '', password = '') {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return `Basic ${btoa(binary)}`;
}

async function webdavRequest(fetchImpl, url, method, { username = '', password = '', body = null, headers = {} } = {}) {
  const reqHeaders = {
    Authorization: encodeBasicAuth(username, password),
    ...headers
  };
  if (body !== null && !reqHeaders['Content-Type']) {
    reqHeaders['Content-Type'] = 'application/json; charset=utf-8';
  }
  return await fetchImpl(url, { method, headers: reqHeaders, body });
}

export function createRemoteSyncAdapter(fetchImpl = globalThis.fetch) {
  async function testWebDav({ url, username, password }) {
    const target = normalizeWebDavUrl(url);
    let res = await webdavRequest(fetchImpl, target, 'HEAD', { username, password });
    if (res.status === 405 || res.status === 501) {
      res = await webdavRequest(fetchImpl, target, 'GET', { username, password });
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error('WebDAV 认证失败，请检查用户名或密码');
    }
    if (!res.ok && res.status !== 404) {
      throw new Error(`WebDAV 连接失败 (${res.status})`);
    }
    return { ok: true, exists: res.status !== 404, url: target };
  }

  async function checkWebDav({ url, username, password }) {
    const target = normalizeWebDavUrl(url);
    let res = await webdavRequest(fetchImpl, target, 'HEAD', { username, password });
    if (res.status === 405 || res.status === 501) {
      res = await webdavRequest(fetchImpl, target, 'GET', { username, password });
    }
    if (res.status === 404) return { ok: true, exists: false, remoteRev: null };
    if (!res.ok) throw new Error(`检查 WebDAV 失败 (${res.status})`);
    const etag = res.headers?.get?.('etag') || res.headers?.get?.('last-modified') || null;
    return { ok: true, exists: true, remoteRev: etag };
  }

  async function pullWebDav({ url, username, password }) {
    const target = normalizeWebDavUrl(url);
    const res = await webdavRequest(fetchImpl, target, 'GET', { username, password });
    if (res.status === 404) throw new Error('远端尚无 MarkPad 备份文件');
    if (!res.ok) throw new Error(`拉取 WebDAV 失败 (${res.status})`);
    const text = await res.text();
    const payload = validateBackupPayload(text);
    const remoteRev = res.headers?.get?.('etag') || res.headers?.get?.('last-modified') || payload.contentHash;
    return { ok: true, payload, remoteRev };
  }

  async function pushWebDav({ url, username, password, payload, expectedRev = null, force = false }) {
    const target = normalizeWebDavUrl(url);
    if (!force) {
      const head = await checkWebDav({ url: target, username, password });
      if (head.exists && expectedRev && head.remoteRev && head.remoteRev !== expectedRev) {
        return { ok: false, conflict: true, remoteRev: head.remoteRev };
      }
      if (head.exists && !expectedRev) {
        return { ok: false, conflict: true, remoteRev: head.remoteRev };
      }
    }
    const res = await webdavRequest(fetchImpl, target, 'PUT', {
      username,
      password,
      body: JSON.stringify(payload, null, 2)
    });
    if (!res.ok) throw new Error(`推送 WebDAV 失败 (${res.status})`);
    const remoteRev = res.headers?.get?.('etag') || res.headers?.get?.('last-modified') || payload.contentHash;
    return { ok: true, remoteRev };
  }

  async function gistRequest(path, { token, method = 'GET', body = null } = {}) {
    if (!token) throw new Error('请输入 GitHub Token');
    const res = await fetchImpl(`https://api.github.com${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json; charset=utf-8' } : {})
      },
      body: body ? JSON.stringify(body) : null
    });
    if (res.status === 401 || res.status === 403) {
      throw new Error('GitHub Token 无效或缺少 gist 权限');
    }
    return res;
  }

  async function testGist({ token, gistId }) {
    if (gistId) {
      const res = await gistRequest(`/gists/${encodeURIComponent(gistId)}`, { token });
      if (res.status === 404) throw new Error('指定的 Gist 不存在或无权访问');
      if (!res.ok) throw new Error(`GitHub Gist 连接失败 (${res.status})`);
      return { ok: true, exists: true, gistId };
    }
    const res = await gistRequest('/user', { token });
    if (!res.ok) throw new Error(`GitHub 连接失败 (${res.status})`);
    return { ok: true, exists: false, gistId: '' };
  }

  async function checkGist({ token, gistId }) {
    if (!gistId) return { ok: true, exists: false, remoteRev: null };
    const res = await gistRequest(`/gists/${encodeURIComponent(gistId)}`, { token });
    if (res.status === 404) return { ok: true, exists: false, remoteRev: null };
    if (!res.ok) throw new Error(`检查 Gist 失败 (${res.status})`);
    const data = await res.json();
    const remoteRev = data?.history?.[0]?.version || data?.updated_at || null;
    return { ok: true, exists: true, remoteRev };
  }

  async function pullGist({ token, gistId }) {
    if (!gistId) throw new Error('尚未配置 Gist ID');
    const res = await gistRequest(`/gists/${encodeURIComponent(gistId)}`, { token });
    if (!res.ok) throw new Error(`拉取 Gist 失败 (${res.status})`);
    const data = await res.json();
    const file = data?.files?.[DEFAULT_BACKUP_FILENAME];
    if (!file) throw new Error(`Gist 中未找到 ${DEFAULT_BACKUP_FILENAME}`);
    let content = file.content;
    if (file.truncated && file.raw_url) {
      const rawRes = await fetchImpl(file.raw_url);
      if (!rawRes.ok) throw new Error(`读取 Gist 原始内容失败 (${rawRes.status})`);
      content = await rawRes.text();
    }
    const payload = validateBackupPayload(content);
    const remoteRev = data?.history?.[0]?.version || data?.updated_at || payload.contentHash;
    return { ok: true, payload, remoteRev };
  }

  async function pushGist({ token, gistId, payload, expectedRev = null, force = false }) {
    const content = JSON.stringify(payload, null, 2);
    if (!gistId) {
      const res = await gistRequest('/gists', {
        token,
        method: 'POST',
        body: {
          description: 'MarkPad Backup (Private)',
          public: false,
          files: { [DEFAULT_BACKUP_FILENAME]: { content } }
        }
      });
      if (!res.ok) throw new Error(`创建私有 Gist 失败 (${res.status})`);
      const created = await res.json();
      const remoteRev = created?.history?.[0]?.version || created?.updated_at || payload.contentHash;
      return { ok: true, gistId: created.id, remoteRev };
    }

    if (!force) {
      const head = await checkGist({ token, gistId });
      if (head.exists && expectedRev && head.remoteRev && head.remoteRev !== expectedRev) {
        return { ok: false, conflict: true, remoteRev: head.remoteRev };
      }
    }

    const res = await gistRequest(`/gists/${encodeURIComponent(gistId)}`, {
      token,
      method: 'PATCH',
      body: {
        files: { [DEFAULT_BACKUP_FILENAME]: { content } }
      }
    });
    if (!res.ok) throw new Error(`更新 Gist 失败 (${res.status})`);
    const updated = await res.json();
    const remoteRev = updated?.history?.[0]?.version || updated?.updated_at || payload.contentHash;
    return { ok: true, gistId: updated.id, remoteRev };
  }

  return {
    async test(config, secrets = {}) {
      if (config?.provider === 'gist') return await testGist({ token: secrets.token, gistId: config.gistId });
      if (config?.provider === 'webdav') return await testWebDav({ url: config.webdavUrl, username: config.webdavUsername, password: secrets.password });
      throw new Error('未选择远程同步方式');
    },
    async check(config, secrets = {}) {
      if (config?.provider === 'gist') return await checkGist({ token: secrets.token, gistId: config.gistId });
      if (config?.provider === 'webdav') return await checkWebDav({ url: config.webdavUrl, username: config.webdavUsername, password: secrets.password });
      throw new Error('未选择远程同步方式');
    },
    async pull(config, secrets = {}) {
      if (config?.provider === 'gist') return await pullGist({ token: secrets.token, gistId: config.gistId });
      if (config?.provider === 'webdav') return await pullWebDav({ url: config.webdavUrl, username: config.webdavUsername, password: secrets.password });
      throw new Error('未选择远程同步方式');
    },
    async push(config, secrets = {}, { payload, expectedRev = null, force = false } = {}) {
      if (config?.provider === 'gist') return await pushGist({ token: secrets.token, gistId: config.gistId, payload, expectedRev, force });
      if (config?.provider === 'webdav') return await pushWebDav({ url: config.webdavUrl, username: config.webdavUsername, password: secrets.password, payload, expectedRev, force });
      throw new Error('未选择远程同步方式');
    }
  };
}
