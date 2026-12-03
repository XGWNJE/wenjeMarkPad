import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { deriveExtensionIdFromKey } from '../native-host/install.mjs';

function encodeFrame(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

function createHostClient(configDir) {
  const hostPath = path.resolve('native-host/host.mjs');
  const child = spawn(process.execPath, [hostPath], {
    env: { ...process.env, MARKPAD_CONFIG_DIR: configDir },
    stdio: ['pipe', 'pipe', 'pipe']
  });

  let stdoutBuf = Buffer.alloc(0);
  const waiters = [];

  child.stdout.on('data', (chunk) => {
    stdoutBuf = Buffer.concat([stdoutBuf, chunk]);
    while (stdoutBuf.length >= 4) {
      const len = stdoutBuf.readUInt32LE(0);
      if (stdoutBuf.length < 4 + len) break;
      const json = stdoutBuf.subarray(4, 4 + len).toString('utf8');
      stdoutBuf = stdoutBuf.subarray(4 + len);
      const resolve = waiters.shift();
      if (resolve) resolve(JSON.parse(json));
    }
  });

  return {
    request(payload) {
      return new Promise((resolve, reject) => {
        waiters.push(resolve);
        child.stdin.write(encodeFrame(payload), (err) => {
          if (err) reject(err);
        });
      });
    },
    close() {
      child.stdin.end();
      return new Promise(resolve => child.once('exit', resolve));
    }
  };
}

test('manifest.json has deterministic key and nativeMessaging permission', async () => {
  const manifest = JSON.parse(await fs.readFile('manifest.json', 'utf8'));
  assert.ok(manifest.key, 'manifest.json must contain a fixed public key');
  assert.ok(manifest.permissions.includes('nativeMessaging'));
  const extId = deriveExtensionIdFromKey(manifest.key);
  assert.match(extId, /^[a-p]{32}$/);
});

test('native-host auto-creates preset directory, supports chunked read/write, snapshots, and blocks traversal', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'markpad-host-test-'));
  const presetDir = path.join(tmpDir, 'nested', '.markpad');
  const client = createHostClient(presetDir);

  try {
    const ping = await client.request({ action: 'ping' });
    assert.equal(ping.ok, true);
    assert.equal(ping.configPath, path.join(presetDir, 'markpad-config.json'));

    const statMissing = await client.request({ action: 'stat' });
    assert.equal(statMissing.ok, true);
    assert.equal(statMissing.exists, false);

    // Write small config with snapshot
    const smallPayload = JSON.stringify({
      schema: 'markpad-backup',
      version: 1,
      revisionId: 'rev-1',
      contentHash: 'hash-1',
      exportedAt: '2026-12-04T00:00:00.000Z'
    });
    const writeRes = await client.request({ action: 'write', text: smallPayload, createSnapshot: true, maxSnapshots: 2 });
    assert.equal(writeRes.ok, true);

    const statFound = await client.request({ action: 'stat' });
    assert.equal(statFound.exists, true);
    assert.equal(statFound.revisionId, 'rev-1');

    const readRes = await client.request({ action: 'read' });
    assert.equal(readRes.ok, true);
    assert.equal(readRes.text, smallPayload);

    // Write large (> 512 KB) config via chunked upload & read back via chunked read
    const largeText = JSON.stringify({
      schema: 'markpad-backup',
      version: 1,
      revisionId: 'rev-large',
      contentHash: 'hash-large',
      pad: 'x'.repeat(600 * 1024)
    });
    const begin = await client.request({ action: 'writeBegin', createSnapshot: true, maxSnapshots: 2 });
    assert.equal(begin.ok, true);
    const chunkSize = 200 * 1024;
    for (let i = 0; i < largeText.length; i += chunkSize) {
      const part = await client.request({
        action: 'writeChunk',
        transferId: begin.transferId,
        chunk: largeText.slice(i, i + chunkSize)
      });
      assert.equal(part.ok, true);
    }
    const commit = await client.request({ action: 'writeCommit', transferId: begin.transferId });
    assert.equal(commit.ok, true);

    const readLarge = await client.request({ action: 'read' });
    assert.equal(readLarge.ok, true);
    assert.equal(readLarge.chunked, true);
    let rebuilt = '';
    for (let offset = 0; offset < readLarge.totalLength; offset += readLarge.chunkSize) {
      const part = await client.request({
        action: 'readChunk',
        transferId: readLarge.transferId,
        offset,
        length: readLarge.chunkSize
      });
      assert.equal(part.ok, true);
      rebuilt += part.chunk;
    }
    assert.equal(rebuilt, largeText);

    // Snapshot rolling limit & traversal protection
    await client.request({ action: 'write', text: smallPayload, createSnapshot: true, maxSnapshots: 2 });
    const list = await client.request({ action: 'listSnapshots' });
    assert.equal(list.ok, true);
    assert.equal(list.snapshots.length, 2);

    const badSnap = await client.request({ action: 'readSnapshot', filename: '../markpad-config.json' });
    assert.equal(badSnap.ok, false);
  } finally {
    await client.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
