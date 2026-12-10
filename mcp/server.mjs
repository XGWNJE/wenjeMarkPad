#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyBookmarkIcons,
  getIconDesignSpec,
  getMarkPadConfigPaths,
  listUncoveredBookmarks,
  validateSvgIcon
} from './icon-mcp-core.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'markpad-icons', version: '0.16.0' };

const TOOLS = [
  {
    name: 'list_uncovered_bookmarks',
    description: '扫描 MarkPad 本机统一配置，列出当前未被内置图标或自定义图标覆盖的书签（以及可选文件夹）。',
    inputSchema: {
      type: 'object',
      properties: {
        includeFolders: {
          type: 'boolean',
          description: '是否也包含未覆盖的文件夹，默认 false。'
        }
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
        background: {
          type: 'object',
          description: '可选背景设置，例如 { "mode": "raw" } 或 { "mode": "solid", "color": "#f5f3ed" }。'
        },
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
        items: {
          type: 'array',
          description: '图标条目列表，每项字段同 apply_bookmark_icon。',
          items: { type: 'object' }
        }
      }
    }
  }
];

function readGuideText() {
  try {
    return fs.readFileSync(path.join(REPO_ROOT, 'docs', 'mcp-icon-guide.md'), 'utf8');
  } catch {
    return '# MarkPad Icon MCP\nUse list_uncovered_bookmarks -> get_icon_design_spec -> validate_svg_icon -> apply_bookmark_icon.';
  }
}

async function callTool(name, args = {}) {
  const { configPath, snapshotsDir } = getMarkPadConfigPaths();
  if (name === 'list_uncovered_bookmarks') {
    const res = listUncoveredBookmarks({ configPath, includeFolders: Boolean(args.includeFolders) });
    return { result: res, isError: !res.ok };
  }
  if (name === 'get_icon_design_spec') {
    const res = getIconDesignSpec({
      title: args.title,
      kind: args.kind,
      includeSampleSvg: args.includeSampleSvg !== false
    });
    return { result: res, isError: false };
  }
  if (name === 'validate_svg_icon') {
    const res = validateSvgIcon(args.svg);
    return { result: res, isError: !res.ok };
  }
  if (name === 'apply_bookmark_icon') {
    const res = await applyBookmarkIcons({ configPath, snapshotsDir, items: [args] });
    return { result: res, isError: !res.ok };
  }
  if (name === 'apply_bookmark_icons_batch') {
    const res = await applyBookmarkIcons({ configPath, snapshotsDir, items: args.items || [] });
    return { result: res, isError: !res.ok };
  }
  return { result: { ok: false, error: `Unknown tool: ${name}` }, isError: true };
}

let outputMode = 'ndjson'; // 'lsp' (Content-Length) | 'ndjson'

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
            uri: 'markpad://icon-design-guide',
            name: 'MarkPad 图标 MCP 接入与设计规范',
            mimeType: 'text/markdown'
          }]
        }
      });
      return;
    }

    if (method === 'resources/read') {
      if (params?.uri === 'markpad://icon-design-guide') {
        writeMessage({
          jsonrpc: '2.0',
          id,
          result: {
            contents: [{
              uri: 'markpad://icon-design-guide',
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

process.stdin.on('end', () => {
  queue.finally(() => process.exit(0));
});
