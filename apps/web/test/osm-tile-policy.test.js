import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const mapCode = await fs.readFile(new URL('../map.js', import.meta.url), 'utf8');

test('OSM tile requests supply an origin-only HTTPS referrer', () => {
  assert.match(mapCode, /tile\.referrerPolicy = 'strict-origin-when-cross-origin'/);
});

test('map reuses existing tiles during location and pan updates', () => {
  assert.match(mapCode, /this\.tileImages = new Map\(\)/);
  assert.match(mapCode, /config\.tileUrlTemplate !== this\.config\.tileUrlTemplate/);
  assert.match(mapCode, /this\.tileImages\.get\(key\)/);
  assert.match(mapCode, /this\.tilesEl\.appendChild\(tile\)/);
  assert.match(mapCode, /visible\.has\(key\)/);
  assert.doesNotMatch(mapCode, /this\.tilesEl\.innerHTML = nodes\.join/);
});
