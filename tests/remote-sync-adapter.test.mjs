import assert from 'node:assert/strict';
import test from 'node:test';
import { createRemoteSyncAdapter, normalizeWebDavUrl } from '../core/sync/RemoteSyncAdapter.js';
import { createBackupPayload } from '../core/sync/BackupSnapshot.js';

test('normalizeWebDavUrl appends default backup filename for directory URLs', () => {
  assert.equal(normalizeWebDavUrl('https://dav.example.com/markpad/'), 'https://dav.example.com/markpad/markpad-backup.json');
  assert.equal(normalizeWebDavUrl('https://dav.example.com/custom.json'), 'https://dav.example.com/custom.json');
});

test('WebDAV push detects conflict when remote ETag changed', async () => {
  const adapter = createRemoteSyncAdapter(async (_url, opts) => {
    if (opts.method === 'HEAD') {
      return { ok: true, status: 200, headers: { get: k => (k === 'etag' ? '"rev-2"' : null) } };
    }
    throw new Error('Should not PUT on conflict');
  });

  const payload = createBackupPayload();
  const res = await adapter.push(
    { provider: 'webdav', webdavUrl: 'https://dav.example.com/markpad/', webdavUsername: 'u' },
    { password: 'p' },
    { payload, expectedRev: '"rev-1"' }
  );
  assert.equal(res.ok, false);
  assert.equal(res.conflict, true);
  assert.equal(res.remoteRev, '"rev-2"');
});

test('GitHub Gist push creates private gist when gistId is empty', async () => {
  let postedBody = null;
  const adapter = createRemoteSyncAdapter(async (url, opts) => {
    assert.equal(url, 'https://api.github.com/gists');
    assert.equal(opts.method, 'POST');
    postedBody = JSON.parse(opts.body);
    return {
      ok: true,
      status: 201,
      json: async () => ({ id: 'gist123', history: [{ version: 'v1' }] })
    };
  });

  const payload = createBackupPayload();
  const res = await adapter.push({ provider: 'gist', gistId: '' }, { token: 'ghp_test' }, { payload });
  assert.equal(res.ok, true);
  assert.equal(res.gistId, 'gist123');
  assert.equal(postedBody.public, false);
});
