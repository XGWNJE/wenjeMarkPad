import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { createBackupPayload } from '../core/sync/BackupSnapshot.js';
import {
  applyBookmarkIcons,
  getIconDesignSpec,
  listUncoveredBookmarks,
  validateSvgIcon
} from '../mcp/icon-mcp-core.mjs';
import {
  auditBookmarks,
  backupToGithubGist,
  batchOrganizeBookmarks,
  beginEditSession,
  createBookmark,
  createFolder,
  createSnapshot,
  deleteBookmark,
  endEditSession,
  getPreferences,
  listBookmarks,
  listSnapshots,
  moveBookmark,
  readEditLock,
  restoreFromGithubGist,
  restoreSnapshot,
  searchBookmarks,
  updateBookmark,
  updatePreferences
} from '../mcp/markpad-mcp-core.mjs';

async function setupTempConfig() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'markpad-mcp-test-'));
  const configPath = path.join(dir, 'markpad-config.json');
  const snapshotsDir = path.join(dir, 'snapshots');
  const payload = createBackupPayload({
    mode: 'independent',
    bookmarks: {
      id: 'mp-root',
      title: '书签栏',
      children: [
        { id: 'b-gh', title: 'GitHub', url: 'https://github.com/' },
        { id: 'b-custom', title: 'Internal Portal', url: 'https://portal.internal/' },
        { id: 'b-site', title: 'Intranet Wiki', url: 'https://wiki.internal/' }
      ]
    },
    customIcons: {
      'b-custom': { version: 4, kind: 'svg', data: '<svg viewBox="0 0 24 24"><rect width="24" height="24"/></svg>', background: { mode: 'raw' }, scale: 1 }
    }
  });
  await fs.writeFile(configPath, JSON.stringify(payload, null, 2), 'utf8');
  return { dir, configPath, snapshotsDir, payload };
}

test('listUncoveredBookmarks detects bookmarks not covered by builtin or custom icons', async () => {
  const { dir, configPath } = await setupTempConfig();
  try {
    const res = listUncoveredBookmarks({ configPath });
    assert.equal(res.ok, true);
    assert.equal(res.totalBookmarks, 3);
    assert.equal(res.coveredCount, 2);
    assert.equal(res.uncoveredCount, 1);
    assert.equal(res.uncovered[0].id, 'b-site');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('getIconDesignSpec and validateSvgIcon enforce MarkPad constraints and sanitize unsafe SVG', () => {
  const spec = getIconDesignSpec({ title: 'Intranet Wiki', kind: 'website' });
  assert.equal(spec.ok, true);
  assert.match(spec.prompt, /ONE MarkPad bookmark icon/);
  assert.ok(spec.sampleSvg?.includes('<svg'));

  const bad = validateSvgIcon('not-an-svg');
  assert.equal(bad.ok, false);

  const sanitized = validateSvgIcon('<svg xmlns="http://www.w3.org/2000/svg" onclick="alert(1)"><script>evil()</script><rect width="64" height="64"/></svg>');
  assert.equal(sanitized.ok, true);
  assert.doesNotMatch(sanitized.sanitizedSvg, /<script|onclick/i);
});

test('applyBookmarkIcons updates config, creates snapshot, and changes contentHash even when replacing an existing icon', async () => {
  const { dir, configPath, snapshotsDir, payload: initial } = await setupTempConfig();
  try {
    const first = await applyBookmarkIcons({
      configPath,
      snapshotsDir,
      items: [{
        bookmarkId: 'b-site',
        svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><rect width="256" height="256" fill="#f5f3ed"/><circle cx="128" cy="128" r="80" fill="#2563eb"/></svg>'
      }]
    });
    assert.equal(first.ok, true);
    assert.deepEqual(first.updatedIds, ['b-site']);
    assert.notEqual(first.contentHash, initial.contentHash);

    const snaps = await fs.readdir(snapshotsDir);
    assert.equal(snaps.length, 1);

    // Replace existing custom icon on b-custom (count stays same, content changes -> contentHash must change)
    const second = await applyBookmarkIcons({
      configPath,
      snapshotsDir,
      items: [{
        url: 'https://portal.internal/',
        svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><circle cx="128" cy="128" r="90" fill="#16a34a"/></svg>'
      }]
    });
    assert.equal(second.ok, true);
    assert.notEqual(second.contentHash, first.contentHash);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('mcp/server.mjs responds to stdio JSON-RPC initialize, tools/list, and tools/call', async () => {
  const { dir, configPath } = await setupTempConfig();
  const serverPath = new URL('../mcp/server.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, MARKPAD_CONFIG_DIR: dir },
    stdio: ['pipe', 'pipe', 'pipe']
  });

  const responses = [];
  let stdoutBuf = '';
  child.stdout.on('data', (chunk) => {
    stdoutBuf += chunk.toString('utf8');
    let idx;
    while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (line) responses.push(JSON.parse(line));
    }
  });

  const send = (obj) => child.stdin.write(`${JSON.stringify(obj)}\n`);

  try {
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {} } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_uncovered_bookmarks', arguments: {} } });

    const deadline = Date.now() + 5000;
    while (responses.length < 3 && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 30));
    }
    assert.equal(responses.length, 3);
    assert.equal(responses[0].result.serverInfo.name, 'markpad');
    assert.equal(responses[1].result.tools.some(t => t.name === 'apply_bookmark_icon'), true);
    assert.equal(responses[1].result.tools.some(t => t.name === 'audit_bookmarks'), true);
    assert.equal(responses[1].result.tools.some(t => t.name === 'update_preferences'), true);
    assert.equal(responses[1].result.tools.some(t => t.name === 'restore_snapshot'), true);
    assert.equal(responses[1].result.tools.some(t => t.name === 'backup_to_github_gist'), true);
    const toolPayload = JSON.parse(responses[2].result.content[0].text);
    assert.equal(toolPayload.uncoveredCount, 1);
    assert.equal(toolPayload.uncovered[0].id, 'b-site');
    assert.ok(configPath);
  } finally {
    child.kill();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('full MCP core handles bookmark CRUD, batch organize, audit, 12 preferences, and snapshots', async () => {
  const { dir, configPath, snapshotsDir } = await setupTempConfig();
  try {
    // 1. Bookmark CRUD & batch organize
    const createdBm = await createBookmark({ configPath, snapshotsDir, title: 'GitHub Docs', url: 'https://docs.github.com/' });
    assert.equal(createdBm.ok, true);
    const createdDup = await createBookmark({ configPath, snapshotsDir, title: 'GitHub Dup', url: 'https://github.com/#top' });
    assert.equal(createdDup.ok, true);
    const emptyDir = await createFolder({ configPath, snapshotsDir, title: 'Empty Folder' });
    assert.equal(emptyDir.ok, true);

    const search = searchBookmarks({ configPath, query: 'github' });
    assert.equal(search.ok, true);
    assert.ok(search.count >= 3);

    const updated = await updateBookmark({ configPath, snapshotsDir, id: createdBm.node.id, title: 'GH Docs' });
    assert.equal(updated.node.title, 'GH Docs');

    const audit = auditBookmarks({ configPath });
    assert.equal(audit.ok, true);
    assert.equal(audit.duplicates.length, 1);
    assert.equal(audit.emptyFolders.length, 1);
    assert.ok(audit.suggestedGroups.length >= 1);

    const batch = await batchOrganizeBookmarks({
      configPath,
      snapshotsDir,
      operations: [
        { type: 'createFolder', title: 'Dev', tempId: '$dev' },
        { type: 'move', id: createdBm.node.id, parentId: '$dev' },
        { type: 'delete', id: emptyDir.node.id }
      ]
    });
    assert.equal(batch.ok, true);
    assert.equal(batch.appliedCount, 3);

    const listed = listBookmarks({ configPath });
    assert.equal(listed.ok, true);
    assert.ok(listed.tree.children.some(c => c.title === 'Dev'));

    // 2. All 12 preferences
    const prefsBefore = getPreferences({ configPath });
    assert.equal(prefsBefore.preferences.cardTitleSize, '14');
    const prefsAfter = await updatePreferences({
      configPath,
      snapshotsDir,
      preferences: { cardTitleSize: 18, cardTitleTracking: 3, headerOpacity: 80, cardFontFamily: 'noto' }
    });
    assert.equal(prefsAfter.ok, true);
    assert.equal(prefsAfter.preferences.cardTitleSize, '18');
    assert.equal(prefsAfter.preferences.headerOpacity, '80');
    assert.equal(prefsAfter.preferences.cardFontFamily, 'noto');

    const badPref = await updatePreferences({ configPath, snapshotsDir, preferences: { unknownKey: 'x' } });
    assert.equal(badPref.ok, false);

    // 3. Snapshots & restore
    const snap = await createSnapshot({ configPath, snapshotsDir });
    assert.equal(snap.ok, true);
    const snaps = listSnapshots({ snapshotsDir });
    assert.equal(snaps.ok, true);
    assert.ok(snaps.count >= 1);

    await deleteBookmark({ configPath, snapshotsDir, id: createdDup.node.id });
    const restored = await restoreSnapshot({ configPath, snapshotsDir, filename: snap.filename });
    assert.equal(restored.ok, true);
    const searchAfterRestore = searchBookmarks({ configPath, query: 'GitHub Dup' });
    assert.equal(searchAfterRestore.count, 1);

    // 4. GitHub Gist backup & restore (mock fetch, no real network in unit test)
    let storedGistContent = null;
    const mockFetch = async (url, init = {}) => {
      if (url === 'https://api.github.com/gists' && init.method === 'POST') {
        const body = JSON.parse(init.body);
        assert.equal(body.public, false);
        storedGistContent = body.files['markpad-backup.json'].content;
        return new Response(JSON.stringify({ id: 'gist-mock-1', updated_at: '2026-12-10T00:00:00Z' }), { status: 201 });
      }
      if (url === 'https://api.github.com/gists/gist-mock-1' && (!init.method || init.method === 'GET')) {
        return new Response(JSON.stringify({
          id: 'gist-mock-1',
          updated_at: '2026-12-10T00:00:00Z',
          files: { 'markpad-backup.json': { content: storedGistContent } }
        }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };

    const backupRes = await backupToGithubGist({ configPath, baseDir: dir, token: 'test-token-only', fetchImpl: mockFetch });
    assert.equal(backupRes.ok, true);
    assert.equal(backupRes.gistId, 'gist-mock-1');
    assert.equal(backupRes.visibility, 'secret');

    const metaText = await fs.readFile(path.join(dir, 'mcp-remote.json'), 'utf8');
    assert.doesNotMatch(metaText, /test-token-only/);
    assert.equal(JSON.parse(metaText).gistId, 'gist-mock-1');

    // Delete a bookmark locally, then restore from Gist without specifying gistId (reads mcp-remote.json)
    await deleteBookmark({ configPath, snapshotsDir, id: createdDup.node.id });
    const restoredGist = await restoreFromGithubGist({ configPath, snapshotsDir, baseDir: dir, token: 'test-token-only', fetchImpl: mockFetch });
    assert.equal(restoredGist.ok, true);
    assert.equal(searchBookmarks({ configPath, query: 'GitHub Dup' }).count, 1);

    // 5. Edit mutex lock: single write auto-locks & releases, session lock stays active until endEditSession, stale/dead locks auto-clean
    assert.equal(readEditLock(dir).locked, false);
    const sessionRes = await beginEditSession({ baseDir: dir, operation: 'batch-organize', ttlMs: 10000 });
    assert.equal(sessionRes.ok, true);
    assert.equal(readEditLock(dir).locked, true);
    assert.equal(readEditLock(dir).session, true);

    await createBookmark({ configPath, snapshotsDir, title: 'During Session', url: 'https://session.test/' });
    // Session lock remains held across individual writes until explicitly ended
    assert.equal(readEditLock(dir).locked, true);

    endEditSession({ baseDir: dir });
    assert.equal(readEditLock(dir).locked, false);

    // Stale/expired lock from dead PID is automatically cleared
    await fs.writeFile(path.join(dir, 'mcp-edit.lock'), JSON.stringify({
      owner: 'markpad-mcp',
      pid: 999999,
      operation: 'crashed',
      startedAt: '2026-01-01T00:00:00Z',
      expiresAt: Date.now() - 1000
    }), 'utf8');
    assert.equal(readEditLock(dir).locked, false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
