#!/usr/bin/env node
/**
 * MarkPad Native Messaging Host
 * 自动管理预设目录（~/.markpad）下的统一配置文件与滚动快照。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const PROTOCOL_VERSION = 1;
const CONFIG_FILENAME = 'markpad-config.json';
const REMOTE_META_FILENAME = 'mcp-remote.json';
const EDIT_LOCK_FILENAME = 'mcp-edit.lock';
const SNAPSHOTS_DIRNAME = 'snapshots';
const INLINE_READ_LIMIT_BYTES = 512 * 1024;
const READ_CHUNK_CHARS = 256 * 1024;
const SNAPSHOT_NAME_RE = /^markpad-[\w.-]+\.json$/;
const LOCK_ERROR_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

function getBaseDir() {
  return process.env.MARKPAD_CONFIG_DIR
    ? path.resolve(process.env.MARKPAD_CONFIG_DIR)
    : path.join(os.homedir(), '.markpad');
}

function formatSnapshotTimestamp(date = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function atomicWriteText(targetPath, text, maxAttempts = 5) {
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

const readSessions = new Map();
const writeSessions = new Map();

async function commitConfigWrite(text, { createSnapshot = false, maxSnapshots = 10 } = {}) {
  const baseDir = getBaseDir();
  const configPath = path.join(baseDir, CONFIG_FILENAME);
  const snapshotsDir = path.join(baseDir, SNAPSHOTS_DIRNAME);

  await atomicWriteText(configPath, text);

  if (createSnapshot) {
    fs.mkdirSync(snapshotsDir, { recursive: true });
    const rand = crypto.randomBytes(2).toString('hex');
    const snapName = `markpad-${formatSnapshotTimestamp()}-${rand}.json`;
    await atomicWriteText(path.join(snapshotsDir, snapName), text);

    const limit = Math.max(1, Number(maxSnapshots) || 10);
    const names = fs.readdirSync(snapshotsDir)
      .filter(name => SNAPSHOT_NAME_RE.test(name))
      .sort()
      .reverse();
    for (const oldName of names.slice(limit)) {
      try {
        fs.unlinkSync(path.join(snapshotsDir, oldName));
      } catch {}
    }
  }

  return { ok: true, configPath };
}

function readMcpRemoteMeta(baseDir) {
  try {
    const raw = fs.readFileSync(path.join(baseDir, REMOTE_META_FILENAME), 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || typeof parsed.gistId !== 'string' || !parsed.gistId.trim()) {
      return null;
    }
    return {
      gistId: parsed.gistId.trim(),
      lastBackupAt: typeof parsed.lastBackupAt === 'string' ? parsed.lastBackupAt : ''
    };
  } catch {
    return null;
  }
}

function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function readMcpLockState(baseDir) {
  const lockPath = path.join(baseDir, EDIT_LOCK_FILENAME);
  if (!fs.existsSync(lockPath)) return { locked: false };
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') {
      try { fs.unlinkSync(lockPath); } catch {}
      return { locked: false };
    }
    const expiresAt = Number(parsed.expiresAt) || 0;
    if (expiresAt <= Date.now() || !isPidAlive(parsed.pid)) {
      try { fs.unlinkSync(lockPath); } catch {}
      return { locked: false };
    }
    return {
      locked: true,
      owner: String(parsed.owner || 'markpad-mcp'),
      operation: String(parsed.operation || ''),
      startedAt: String(parsed.startedAt || ''),
      expiresAt,
      session: Boolean(parsed.session)
    };
  } catch {
    return { locked: false };
  }
}

async function handleRequest(req) {
  const baseDir = getBaseDir();
  const configPath = path.join(baseDir, CONFIG_FILENAME);
  const snapshotsDir = path.join(baseDir, SNAPSHOTS_DIRNAME);
  const action = req?.action;

  if (action === 'ping') {
    return {
      ok: true,
      configPath,
      snapshotsDir,
      protocolVersion: PROTOCOL_VERSION,
      mcpRemote: readMcpRemoteMeta(baseDir),
      mcpLock: readMcpLockState(baseDir)
    };
  }

  if (action === 'stat') {
    const mcpRemote = readMcpRemoteMeta(baseDir);
    const mcpLock = readMcpLockState(baseDir);
    try {
      const text = fs.readFileSync(configPath, 'utf8');
      try {
        const parsed = JSON.parse(text);
        return {
          ok: true,
          exists: true,
          revisionId: typeof parsed.revisionId === 'string' ? parsed.revisionId : '',
          contentHash: typeof parsed.contentHash === 'string' ? parsed.contentHash : '',
          exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '',
          configPath,
          mcpRemote,
          mcpLock
        };
      } catch (parseErr) {
        return {
          ok: true,
          exists: true,
          corrupted: true,
          error: parseErr?.message || '配置文件 JSON 解析失败',
          configPath,
          mcpRemote,
          mcpLock
        };
      }
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return { ok: true, exists: false, configPath, mcpRemote, mcpLock };
      }
      throw err;
    }
  }

  if (action === 'read') {
    let text;
    try {
      text = fs.readFileSync(configPath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return { ok: true, exists: false, configPath };
      }
      throw err;
    }

    if (Buffer.byteLength(text, 'utf8') <= INLINE_READ_LIMIT_BYTES) {
      return { ok: true, exists: true, text, configPath };
    }

    const transferId = crypto.randomBytes(8).toString('hex');
    readSessions.set(transferId, text);
    return {
      ok: true,
      exists: true,
      chunked: true,
      transferId,
      totalLength: text.length,
      chunkSize: READ_CHUNK_CHARS,
      configPath
    };
  }

  if (action === 'readChunk') {
    const text = readSessions.get(req.transferId);
    if (typeof text !== 'string') {
      return { ok: false, error: '读取会话已失效' };
    }
    const offset = Math.max(0, Number(req.offset) || 0);
    const length = Math.max(1, Number(req.length) || READ_CHUNK_CHARS);
    const chunk = text.slice(offset, offset + length);
    if (offset + length >= text.length) {
      readSessions.delete(req.transferId);
    }
    return { ok: true, chunk };
  }

  if (action === 'write') {
    if (typeof req.text !== 'string') {
      return { ok: false, error: '缺少写入内容' };
    }
    return await commitConfigWrite(req.text, {
      createSnapshot: Boolean(req.createSnapshot),
      maxSnapshots: req.maxSnapshots
    });
  }

  if (action === 'writeBegin') {
    const transferId = crypto.randomBytes(8).toString('hex');
    writeSessions.set(transferId, {
      chunks: [],
      createSnapshot: Boolean(req.createSnapshot),
      maxSnapshots: req.maxSnapshots
    });
    return { ok: true, transferId };
  }

  if (action === 'writeChunk') {
    const session = writeSessions.get(req.transferId);
    if (!session) {
      return { ok: false, error: '写入会话已失效' };
    }
    if (typeof req.chunk !== 'string') {
      return { ok: false, error: '写入分片无效' };
    }
    session.chunks.push(req.chunk);
    return { ok: true };
  }

  if (action === 'writeCommit') {
    const session = writeSessions.get(req.transferId);
    if (!session) {
      return { ok: false, error: '写入会话已失效' };
    }
    writeSessions.delete(req.transferId);
    const fullText = session.chunks.join('');
    return await commitConfigWrite(fullText, {
      createSnapshot: session.createSnapshot,
      maxSnapshots: session.maxSnapshots
    });
  }

  if (action === 'listSnapshots') {
    try {
      const snapshots = fs.readdirSync(snapshotsDir)
        .filter(name => SNAPSHOT_NAME_RE.test(name))
        .sort()
        .reverse();
      return { ok: true, snapshots };
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return { ok: true, snapshots: [] };
      }
      throw err;
    }
  }

  if (action === 'readSnapshot') {
    const filename = String(req.filename || '');
    if (!SNAPSHOT_NAME_RE.test(filename)) {
      return { ok: false, error: '无效的快照文件名' };
    }
    const snapPath = path.join(snapshotsDir, filename);
    const text = fs.readFileSync(snapPath, 'utf8');
    return { ok: true, text };
  }

  return { ok: false, error: `未知指令: ${String(action || '')}` };
}

function sendFrame(payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([header, body]));
}

let inputBuffer = Buffer.alloc(0);
let queue = Promise.resolve();

function processFrames() {
  while (inputBuffer.length >= 4) {
    const msgLen = inputBuffer.readUInt32LE(0);
    if (inputBuffer.length < 4 + msgLen) break;
    const rawJson = inputBuffer.subarray(4, 4 + msgLen).toString('utf8');
    inputBuffer = inputBuffer.subarray(4 + msgLen);

    queue = queue.then(async () => {
      try {
        const req = JSON.parse(rawJson);
        const res = await handleRequest(req);
        sendFrame(res);
      } catch (err) {
        sendFrame({ ok: false, error: err?.message || '本机宿主处理失败' });
      }
    });
  }
}

process.stdin.on('data', (chunk) => {
  inputBuffer = Buffer.concat([inputBuffer, chunk]);
  processFrames();
});

process.stdin.on('end', () => {
  queue.finally(() => process.exit(0));
});
