import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import { BUILTIN_ICON_CATALOG } from '../core/icons/BuiltinIconCatalog.js';
import { sanitizeSvg } from '../core/icons/IconSanitizer.js';

test('every reviewed identity ships a safe flat SVG', async () => {
  for (const icon of BUILTIN_ICON_CATALOG) {
    const svg = (await fs.readFile(new URL(`../assets/bookmark-icons/flat/${icon.id}.svg`, import.meta.url), 'utf8')).trim();
    assert.equal(sanitizeSvg(svg), svg, `${icon.id}: unsafe SVG`);
    assert.match(svg, /viewBox="0 0 256 256"/);
    assert.doesNotMatch(svg, /<text\b|<image\b|<use\b/i, `${icon.id}: editable standalone paths required`);
  }
});
