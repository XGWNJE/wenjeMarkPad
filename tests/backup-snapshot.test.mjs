import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BACKUP_SCHEMA,
  BACKUP_VERSION,
  createBackupPayload,
  validateBackupPayload
} from '../core/sync/BackupSnapshot.js';

test('createBackupPayload includes valid siteIcons, filters failures, and strips secrets', () => {
  const payload = createBackupPayload({
    mode: 'independent',
    bookmarks: { id: 'mp-root', title: '书签栏', children: [{ id: '1', title: 'A', url: 'https://a.example/' }] },
    preferences: { themeMode: 'dark', cardSize: '96' },
    customIcons: { '1': { data: 'data:image/png;base64,AA==', password: 'leak' } },
    siteIcons: {
      'https://a.example/': { model: { type: 'image', value: 'data:image/png;base64,BB==' }, checkedAt: 1 },
      'https://fail.example/': { model: null, failure: 'unreachable', retryAt: 999999 }
    },
    includeSiteIcons: true
  });

  assert.equal(payload.schema, BACKUP_SCHEMA);
  assert.equal(payload.version, BACKUP_VERSION);
  assert.equal(payload.mode, 'independent');
  assert.equal(payload.preferences.themeMode, 'dark');
  assert.equal(Object.keys(payload.icons.siteIcons).length, 1);
  assert.equal(payload.icons.siteIcons['https://fail.example/'], undefined);
  assert.doesNotMatch(JSON.stringify(payload), /password|token/i);

  const validated = validateBackupPayload(JSON.stringify(payload));
  assert.equal(validated.bookmarks.children.length, 1);
});

test('validateBackupPayload rejects invalid schema', () => {
  assert.throws(() => validateBackupPayload({ schema: 'other', version: 1 }), /schema mismatch|schema 不匹配/i);
});
