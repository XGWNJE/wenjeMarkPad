#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyBookmarkIcons,
  auditBookmarks,
  backupToGithubGist,
  batchOrganizeBookmarks,
  beginEditSession,
  createBookmark,
  createFolder,
  createSnapshot,
  deleteBookmark,
  endEditSession,
  getIconDesignSpec,
  getMarkPadConfigPaths,
  getPreferences,
  listBookmarks,
  listSnapshots,
  listUncoveredBookmarks,
  moveBookmark,
  releaseEditLock,
  removeCustomIcon,
  restoreFromGithubGist,
  restoreSnapshot,
  searchBookmarks,
  setSiteIconBackground,
  updateBookmark,
  updatePreferences,
  validateSvgIcon
} from './markpad-mcp-core.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'markpad', version: '0.21.0' };

const TOOLS = [
  // 模块 1：书签与文件夹管理
  {
    name: 'list_bookmarks',
    description: '读取 MarkPad 书签树或指定文件夹下的子节点与统计信息。',
    inputSchema: {
      type: 'object',
      properties: {
        folderId: { type: 'string', description: '目标文件夹 ID，默认根目录 mp-root。' },
        maxDepth: { type: 'number', description: '可选最大展开深度（如 1、2）。' }
      }
    }
  },
  {
    name: 'search_bookmarks',
    description: '按标题或网址搜索书签与文件夹，返回带路径的匹配列表。',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: '搜索关键词。' }
      }
    }
  },
  {
    name: 'create_bookmark',
    description: '在指定文件夹下新建书签（自动生成快照）。',
    inputSchema: {
      type: 'object',
      required: ['title', 'url'],
      properties: {
        title: { type: 'string', description: '书签名称。' },
        url: { type: 'string', description: '书签网址（http/https/file/ftp）。' },
        parentId: { type: 'string', description: '父文件夹 ID，默认 mp-root。' },
        index: { type: 'number', description: '可选插入位置索引。' }
      }
    }
  },
  {
    name: 'create_folder',
    description: '在指定文件夹下新建子文件夹（自动生成快照）。',
    inputSchema: {
      type: 'object',
      required: ['title'],
      properties: {
        title: { type: 'string', description: '文件夹名称。' },
        parentId: { type: 'string', description: '父文件夹 ID，默认 mp-root。' },
        index: { type: 'number', description: '可选插入位置索引。' }
      }
    }
  },
  {
    name: 'update_bookmark',
    description: '修改书签或文件夹的名称或网址（自动生成快照）。',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: '目标节点 ID。' },
        title: { type: 'string', description: '新名称。' },
        url: { type: 'string', description: '新网址（仅书签有效）。' }
      }
    }
  },
  {
    name: 'move_bookmark',
    description: '移动书签或文件夹到指定目录或排序位置（自动生成快照）。',
    inputSchema: {
      type: 'object',
      required: ['id', 'parentId'],
      properties: {
        id: { type: 'string', description: '被移动节点 ID。' },
        parentId: { type: 'string', description: '目标父文件夹 ID。' },
        index: { type: 'number', description: '可选目标位置索引。' }
      }
    }
  },
  {
    name: 'delete_bookmark',
    description: '删除指定书签或文件夹（自动生成快照并清理关联图标）。',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: '待删除节点 ID。' }
      }
    }
  },
  {
    name: 'batch_organize_bookmarks',
    description: '单次原子批量执行 createFolder / move / rename / delete，只生成一份快照。createFolder 可传 tempId 供后续 move 的 parentId 引用。',
    inputSchema: {
      type: 'object',
      required: ['operations'],
      properties: {
        operations: {
          type: 'array',
          description: '操作列表。',
          items: { type: 'object' }
        }
      }
    }
  },
  // 模块 2：书签体检与归类建议
  {
    name: 'audit_bookmarks',
    description: '体检书签库：查找重复 URL、空文件夹、域名分布 Top20，以及根目录未归类书签的自动分组建议。',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  // 模块 3：图标全生命周期管理
  {
    name: 'list_uncovered_bookmarks',
    description: '扫描 MarkPad 本机统一配置，列出当前未被内置图标或自定义图标覆盖的书签（以及可选文件夹）。',
    inputSchema: {
      type: 'object',
      properties: {
        includeFolders: { type: 'boolean', description: '是否也包含未覆盖的文件夹，默认 false。' }
      }
    }
  },
  {
    name: 'get_icon_design_spec',
    description: '获取 MarkPad 扁平图标生成规范、单枚提示词模板与参考 SVG。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '书签或文件夹名称。' },
        kind: { type: 'string', enum: ['website', 'folder'], description: '图标类型，默认 website。' },
        includeSampleSvg: { type: 'boolean', description: '是否附带参考 SVG，默认 true。' }
      }
    }
  },
  {
    name: 'validate_svg_icon',
    description: '使用 MarkPad 内置 SVG 安全清理器校验并清理生成的 SVG 源码。',
    inputSchema: {
      type: 'object',
      required: ['svg'],
      properties: {
        svg: { type: 'string', description: '待校验的 SVG 文本。' }
      }
    }
  },
  {
    name: 'apply_bookmark_icon',
    description: '将生成好的 SVG、base64 图片 data URL 或内置图标 ID 写入 MarkPad 本机统一配置（写入前自动快照）。',
    inputSchema: {
      type: 'object',
      properties: {
        bookmarkId: { type: 'string', description: '书签 ID（与 url 二选一）。' },
        url: { type: 'string', description: '书签 URL（与 bookmarkId 二选一）。' },
        svg: { type: 'string', description: '纯 SVG 文本（会经过安全清理）。' },
        imageDataUrl: { type: 'string', description: 'base64 图片 data URL。' },
        builtinIconId: { type: 'string', description: '内置图标 ID（如 github）。' },
        background: { type: 'object', description: '可选背景设置，如 { "mode": "raw" } 或 { "mode": "solid", "color": "#f5f3ed" }。' },
        scale: { type: 'number', description: '可选缩放比例（0.4 - 4），默认 1。' }
      }
    }
  },
  {
    name: 'apply_bookmark_icons_batch',
    description: '批量将多枚图标写入 MarkPad 本机统一配置（写入前自动生成一份快照）。',
    inputSchema: {
      type: 'object',
      required: ['items'],
      properties: {
        items: { type: 'array', description: '图标条目列表，每项字段同 apply_bookmark_icon。', items: { type: 'object' } }
      }
    }
  },
  {
    name: 'set_site_icon_background',
    description: '设置指定书签网站图标的背景模式（raw/auto/solid）与缩放比例。',
    inputSchema: {
      type: 'object',
      properties: {
        bookmarkId: { type: 'string' },
        url: { type: 'string' },
        background: { type: 'object', description: '背景配置对象。' },
        scale: { type: 'number', description: '缩放比例（0.4 - 4）。' }
      }
    }
  },
  {
    name: 'remove_custom_icon',
    description: '清除指定书签或文件夹的自定义图标，恢复默认匹配。',
    inputSchema: {
      type: 'object',
      properties: {
        bookmarkId: { type: 'string' },
        url: { type: 'string' }
      }
    }
  },
  // 模块 4：全部 12 项外观与行为偏好读写
  {
    name: 'get_preferences',
    description: '读取 MarkPad 全部 12 项外观、文字（字体/字号/字距/底栏透明度）、打开方式与语言偏好。',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'update_preferences',
    description: '更新 MarkPad 任意外观与行为偏好（包含字体、标题字号、字距、底栏透明度等设置界面已精简的高级参数）。',
    inputSchema: {
      type: 'object',
      required: ['preferences'],
      properties: {
        preferences: {
          type: 'object',
          description: '支持键：themeMode, useBuiltinIcons, cardTransparent, cardSize, cardRadiusPercent, cardGap, headerOpacity, cardFontFamily, cardTitleSize, cardTitleTracking, openMode, language。'
        }
      }
    }
  },
  // 模块 5：快照与恢复管理
  {
    name: 'list_snapshots',
    description: '列出 ~/.markpad/snapshots/ 下的磁盘备份快照及摘要。',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'create_snapshot',
    description: '立即为当前 MarkPad 配置创建一份磁盘快照。',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'restore_snapshot',
    description: '从指定磁盘快照恢复书签、偏好或图标（恢复前自动先留存当前配置快照）。',
    inputSchema: {
      type: 'object',
      required: ['filename'],
      properties: {
        filename: { type: 'string', description: '快照文件名（来自 list_snapshots）。' },
        selection: {
          type: 'object',
          description: '可选恢复范围：{ bookmarks: true, preferences: true, icons: true }。'
        }
      }
    }
  },
  // 模块 6：GitHub 私有 Gist 云端备份与恢复
  {
    name: 'backup_to_github_gist',
    description: '将当前 MarkPad 最新配置（书签、偏好、图标）备份到 GitHub 私有 Gist（自动复用 gh CLI 登录态或 GITHUB_TOKEN，并记住 gistId）。',
    inputSchema: {
      type: 'object',
      properties: {
        gistId: { type: 'string', description: '可选已有 Gist ID；首次留空会自动创建私有 Gist 并记住。' }
      }
    }
  },
  {
    name: 'restore_from_github_gist',
    description: '从 GitHub 私有 Gist 拉取备份并恢复到本地 MarkPad 配置（恢复前自动留存本地快照）。',
    inputSchema: {
      type: 'object',
      properties: {
        gistId: { type: 'string', description: '可选 Gist ID；留空使用上次备份记住的 Gist。' },
        selection: {
          type: 'object',
          description: '可选恢复范围：{ bookmarks: true, preferences: true, icons: true }。'
        }
      }
    }
  },
  {
    name: 'begin_edit_session',
    description: '开启连续编辑互斥锁（锁定期间浏览器 UI 禁止变更操作，仅允许打开书签）；全部编辑完成后请调用 end_edit_session。',
    inputSchema: {
      type: 'object',
      properties: {
        operation: { type: 'string', description: '当前批量编辑说明，默认 mcp-session。' },
        ttlMs: { type: 'number', description: '锁超时毫秒数，默认 60000。' }
      }
    }
  },
  {
    name: 'end_edit_session',
    description: '释放当前 MCP 编辑会话互斥锁，恢复浏览器 UI 编辑能力并触发自动刷新。',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  }
];

function readGuideText() {
  try {
    return fs.readFileSync(path.join(REPO_ROOT, 'docs', 'mcp-guide.md'), 'utf8');
  } catch {
    return '# MarkPad MCP\nUse list_bookmarks / audit_bookmarks / list_uncovered_bookmarks / update_preferences / list_snapshots.';
  }
}

async function callTool(name, args = {}) {
  const { baseDir, configPath, snapshotsDir } = getMarkPadConfigPaths();
  switch (name) {
    case 'list_bookmarks': {
      const res = listBookmarks({ configPath, folderId: args.folderId, maxDepth: args.maxDepth });
      return { result: res, isError: !res.ok };
    }
    case 'search_bookmarks': {
      const res = searchBookmarks({ configPath, query: args.query });
      return { result: res, isError: !res.ok };
    }
    case 'create_bookmark': {
      const res = await createBookmark({ configPath, snapshotsDir, ...args });
      return { result: res, isError: !res.ok };
    }
    case 'create_folder': {
      const res = await createFolder({ configPath, snapshotsDir, ...args });
      return { result: res, isError: !res.ok };
    }
    case 'update_bookmark': {
      const res = await updateBookmark({ configPath, snapshotsDir, ...args });
      return { result: res, isError: !res.ok };
    }
    case 'move_bookmark': {
      const res = await moveBookmark({ configPath, snapshotsDir, ...args });
      return { result: res, isError: !res.ok };
    }
    case 'delete_bookmark': {
      const res = await deleteBookmark({ configPath, snapshotsDir, id: args.id });
      return { result: res, isError: !res.ok };
    }
    case 'batch_organize_bookmarks': {
      const res = await batchOrganizeBookmarks({ configPath, snapshotsDir, operations: args.operations });
      return { result: res, isError: !res.ok };
    }
    case 'audit_bookmarks': {
      const res = auditBookmarks({ configPath });
      return { result: res, isError: !res.ok };
    }
    case 'list_uncovered_bookmarks': {
      const res = listUncoveredBookmarks({ configPath, includeFolders: Boolean(args.includeFolders) });
      return { result: res, isError: !res.ok };
    }
    case 'get_icon_design_spec': {
      const res = getIconDesignSpec({
        title: args.title,
        kind: args.kind,
        includeSampleSvg: args.includeSampleSvg !== false
      });
      return { result: res, isError: false };
    }
    case 'validate_svg_icon': {
      const res = validateSvgIcon(args.svg);
      return { result: res, isError: !res.ok };
    }
    case 'apply_bookmark_icon': {
      const res = await applyBookmarkIcons({ configPath, snapshotsDir, items: [args] });
      return { result: res, isError: !res.ok };
    }
    case 'apply_bookmark_icons_batch': {
      const res = await applyBookmarkIcons({ configPath, snapshotsDir, items: args.items || [] });
      return { result: res, isError: !res.ok };
    }
    case 'set_site_icon_background': {
      const res = await setSiteIconBackground({ configPath, snapshotsDir, ...args });
      return { result: res, isError: !res.ok };
    }
    case 'remove_custom_icon': {
      const res = await removeCustomIcon({ configPath, snapshotsDir, ...args });
      return { result: res, isError: !res.ok };
    }
    case 'get_preferences': {
      const res = getPreferences({ configPath });
      return { result: res, isError: !res.ok };
    }
    case 'update_preferences': {
      const res = await updatePreferences({ configPath, snapshotsDir, preferences: args.preferences });
      return { result: res, isError: !res.ok };
    }
    case 'list_snapshots': {
      const res = listSnapshots({ snapshotsDir });
      return { result: res, isError: !res.ok };
    }
    case 'create_snapshot': {
      const res = await createSnapshot({ configPath, snapshotsDir });
      return { result: res, isError: !res.ok };
    }
    case 'restore_snapshot': {
      const res = await restoreSnapshot({ configPath, snapshotsDir, filename: args.filename, selection: args.selection });
      return { result: res, isError: !res.ok };
    }
    case 'backup_to_github_gist': {
      const res = await backupToGithubGist({ configPath, baseDir, gistId: args.gistId });
      return { result: res, isError: !res.ok };
    }
    case 'restore_from_github_gist': {
      const res = await restoreFromGithubGist({ configPath, snapshotsDir, baseDir, gistId: args.gistId, selection: args.selection });
      return { result: res, isError: !res.ok };
    }
    case 'begin_edit_session': {
      const res = await beginEditSession({ baseDir, operation: args.operation, ttlMs: args.ttlMs });
      return { result: res, isError: !res.ok };
    }
    case 'end_edit_session': {
      const res = endEditSession({ baseDir });
      return { result: res, isError: !res.ok };
    }
    default:
      return { result: { ok: false, error: `Unknown tool: ${name}` }, isError: true };
  }
}

let outputMode = 'ndjson';

function writeMessage(payload) {
  const json = JSON.stringify(payload);
  if (outputMode === 'lsp') {
    const byteLen = Buffer.byteLength(json, 'utf8');
    process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

async function handleRpcMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;
  const hasId = id !== undefined && id !== null;

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return;
  }

  if (!hasId) return;

  try {
    if (method === 'initialize') {
      writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {}, resources: {} },
          serverInfo: SERVER_INFO
        }
      });
      return;
    }

    if (method === 'ping') {
      writeMessage({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      writeMessage({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }

    if (method === 'tools/call') {
      const { result, isError } = await callTool(params?.name, params?.arguments || {});
      writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          ...(isError ? { isError: true } : {})
        }
      });
      return;
    }

    if (method === 'resources/list') {
      writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          resources: [{
            uri: 'markpad://guide',
            name: 'MarkPad 全业务 MCP 接入与使用指南',
            mimeType: 'text/markdown'
          }]
        }
      });
      return;
    }

    if (method === 'resources/read') {
      if (params?.uri === 'markpad://guide') {
        writeMessage({
          jsonrpc: '2.0',
          id,
          result: {
            contents: [{
              uri: 'markpad://guide',
              mimeType: 'text/markdown',
              text: readGuideText()
            }]
          }
        });
        return;
      }
      writeMessage({
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: `Unknown resource: ${params?.uri}` }
      });
      return;
    }

    writeMessage({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` }
    });
  } catch (err) {
    writeMessage({
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: err?.message || 'Internal error' }
    });
  }
}

let buffer = Buffer.alloc(0);
let queue = Promise.resolve();

function processBuffer() {
  while (buffer.length > 0) {
    const asText = buffer.toString('utf8');
    if (asText.startsWith('Content-Length:')) {
      outputMode = 'lsp';
      const sepIdx = buffer.indexOf('\r\n\r\n');
      if (sepIdx === -1) break;
      const header = buffer.subarray(0, sepIdx).toString('utf8');
      const match = header.match(/Content-Length:\s*(\d+)/i);
      if (!match) {
        buffer = buffer.subarray(sepIdx + 4);
        continue;
      }
      const len = Number(match[1]);
      const bodyStart = sepIdx + 4;
      if (buffer.length < bodyStart + len) break;
      const rawBody = buffer.subarray(bodyStart, bodyStart + len).toString('utf8');
      buffer = buffer.subarray(bodyStart + len);
      queue = queue.then(() => handleRpcMessage(JSON.parse(rawBody))).catch(() => {});
    } else {
      const nlIdx = buffer.indexOf('\n');
      if (nlIdx === -1) break;
      const line = buffer.subarray(0, nlIdx).toString('utf8').trim();
      buffer = buffer.subarray(nlIdx + 1);
      if (!line) continue;
      outputMode = 'ndjson';
      queue = queue.then(() => handleRpcMessage(JSON.parse(line))).catch(() => {});
    }
  }
}

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  processBuffer();
});

const cleanupLockOnExit = () => {
  try { releaseEditLock(getMarkPadConfigPaths().baseDir); } catch {}
};

process.on('exit', cleanupLockOnExit);
process.on('SIGINT', () => { cleanupLockOnExit(); process.exit(0); });
process.on('SIGTERM', () => { cleanupLockOnExit(); process.exit(0); });

process.stdin.on('end', () => {
  queue.finally(() => {
    cleanupLockOnExit();
    process.exit(0);
  });
});
