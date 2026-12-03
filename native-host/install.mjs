#!/usr/bin/env node
/**
 * MarkPad Native Messaging Host 一键注册 / 卸载脚本
 * 默认从根目录 manifest.json 的 key 推导固定扩展 ID，并注册到主流 Chromium 浏览器。
 */
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HOST_NAME = 'com.wenje.markpad';

export function deriveExtensionIdFromKey(base64Key) {
  const der = Buffer.from(String(base64Key || '').trim(), 'base64');
  const digest = crypto.createHash('sha256').update(der).digest().subarray(0, 16);
  return [...digest]
    .map(b => String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 15)))
    .join('');
}

function getBaseDir() {
  return process.env.MARKPAD_CONFIG_DIR
    ? path.resolve(process.env.MARKPAD_CONFIG_DIR)
    : path.join(os.homedir(), '.markpad');
}

function parseArgs(argv) {
  const extraIds = [];
  let uninstall = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--uninstall') {
      uninstall = true;
    } else if (arg === '--id' && argv[i + 1]) {
      extraIds.push(argv[++i].trim());
    }
  }
  return { extraIds, uninstall };
}

const WINDOWS_REG_TARGETS = [
  'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.wenje.markpad',
  'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.wenje.markpad',
  'HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\com.wenje.markpad',
  'HKCU\\Software\\Vivaldi\\NativeMessagingHosts\\com.wenje.markpad',
  'HKCU\\Software\\Chromium\\NativeMessagingHosts\\com.wenje.markpad'
];

function getPosixManifestTargets() {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    const base = path.join(home, 'Library', 'Application Support');
    return [
      path.join(base, 'Google', 'Chrome', 'NativeMessagingHosts', `${HOST_NAME}.json`),
      path.join(base, 'Microsoft Edge', 'NativeMessagingHosts', `${HOST_NAME}.json`),
      path.join(base, 'BraveSoftware', 'Brave-Browser', 'NativeMessagingHosts', `${HOST_NAME}.json`),
      path.join(base, 'Vivaldi', 'NativeMessagingHosts', `${HOST_NAME}.json`),
      path.join(base, 'Chromium', 'NativeMessagingHosts', `${HOST_NAME}.json`)
    ];
  }
  const configHome = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  return [
    path.join(configHome, 'google-chrome', 'NativeMessagingHosts', `${HOST_NAME}.json`),
    path.join(configHome, 'microsoft-edge', 'NativeMessagingHosts', `${HOST_NAME}.json`),
    path.join(configHome, 'BraveSoftware', 'Brave-Browser', 'NativeMessagingHosts', `${HOST_NAME}.json`),
    path.join(configHome, 'vivaldi', 'NativeMessagingHosts', `${HOST_NAME}.json`),
    path.join(configHome, 'chromium', 'NativeMessagingHosts', `${HOST_NAME}.json`)
  ];
}

function main() {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(__dirname, '..');
  const hostScriptPath = path.join(__dirname, 'host.mjs');
  const manifestPath = path.join(repoRoot, 'manifest.json');
  const { extraIds, uninstall } = parseArgs(process.argv.slice(2));

  const baseDir = getBaseDir();
  const hostDir = path.join(baseDir, 'host');
  const hostManifestPath = path.join(hostDir, `${HOST_NAME}.json`);
  const wrapperPath = path.join(hostDir, process.platform === 'win32' ? 'markpad-host.cmd' : 'markpad-host.sh');

  if (uninstall) {
    if (process.platform === 'win32') {
      for (const key of WINDOWS_REG_TARGETS) {
        try {
          execFileSync('reg.exe', ['delete', key, '/f'], { stdio: 'ignore' });
        } catch {}
      }
    } else {
      for (const target of getPosixManifestTargets()) {
        try {
          if (fs.existsSync(target)) fs.unlinkSync(target);
        } catch {}
      }
    }
    for (const file of [hostManifestPath, wrapperPath]) {
      try {
        if (fs.existsSync(file)) fs.unlinkSync(file);
      } catch {}
    }
    console.log('MarkPad Native Messaging Host uninstalled.');
    return;
  }

  const extManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const ids = new Set();
  if (extManifest.key) {
    ids.add(deriveExtensionIdFromKey(extManifest.key));
  }
  for (const id of extraIds) {
    if (id) ids.add(id);
  }
  if (!ids.size) {
    throw new Error('Could not determine extension ID from manifest.json key or --id.');
  }

  fs.mkdirSync(hostDir, { recursive: true });
  if (process.platform === 'win32') {
    const cmdContent = `@echo off\r\n"${process.execPath}" "${hostScriptPath}" %*\r\n`;
    fs.writeFileSync(wrapperPath, cmdContent, 'utf8');
  } else {
    const shContent = `#!/bin/sh\nexec "${process.execPath}" "${hostScriptPath}" "$@"\n`;
    fs.writeFileSync(wrapperPath, shContent, 'utf8');
    fs.chmodSync(wrapperPath, 0o755);
  }

  const hostManifest = {
    name: HOST_NAME,
    description: 'MarkPad Unified Local Config Host',
    path: wrapperPath,
    type: 'stdio',
    allowed_origins: [...ids].map(id => `chrome-extension://${id}/`)
  };
  const jsonText = JSON.stringify(hostManifest, null, 2) + '\n';
  fs.writeFileSync(hostManifestPath, jsonText, 'utf8');

  if (process.platform === 'win32') {
    for (const key of WINDOWS_REG_TARGETS) {
      execFileSync('reg.exe', ['add', key, '/ve', '/t', 'REG_SZ', '/d', hostManifestPath, '/f'], { stdio: 'ignore' });
    }
  } else {
    for (const target of getPosixManifestTargets()) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, jsonText, 'utf8');
    }
  }

  console.log('MarkPad Native Messaging Host registered.');
  console.log('Config directory:', baseDir);
  console.log('Allowed extension IDs:', [...ids].join(', '));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
