import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import { BUILTIN_ICON_CATALOG } from '../core/icons/BuiltinIconCatalog.js';
import { sanitizeSvg } from '../core/icons/IconSanitizer.js';

test('every reviewed identity ships a safe flat SVG or 256x256 PNG', async () => {
  for (const icon of BUILTIN_ICON_CATALOG) {
    if (icon.format === 'png') {
      const buf = await fs.readFile(new URL(`../assets/bookmark-icons/flat/${icon.id}.png`, import.meta.url));
      assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${icon.id}: invalid PNG signature`);
      assert.equal(buf.readUInt32BE(16), 256, `${icon.id}: width must be 256`);
      assert.equal(buf.readUInt32BE(20), 256, `${icon.id}: height must be 256`);
      assert.ok(buf.byteLength <= 1024 * 1024, `${icon.id}: PNG exceeds 1 MB`);
      continue;
    }
    const svg = (await fs.readFile(new URL(`../assets/bookmark-icons/flat/${icon.id}.svg`, import.meta.url), 'utf8')).trim();
    assert.equal(sanitizeSvg(svg), svg, `${icon.id}: unsafe SVG`);
    assert.match(svg, /viewBox="0 0 256 256"/);
    assert.doesNotMatch(svg, /<text\b|<image\b|<use\b/i, `${icon.id}: editable standalone paths required`);
  }
});
