import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseGps } from '../js/photos.js';

const view = (path) => { const b = readFileSync(path); return new DataView(b.buffer, b.byteOffset, b.byteLength); };
const dir = process.env.PHOTO_FIXTURES;

test('写真の位置情報を読む', { skip: !dir && 'PHOTO_FIXTURES が未設定' }, () => {
  const g = parseGps(view(`${dir}/plate-gps.jpg`));
  assert.ok(Math.abs(g.lat - 32.823704) < 1e-4 && Math.abs(g.lon - 130.715179) < 1e-4);
  assert.equal(parseGps(view(`${dir}/plate-nogps.jpg`)), null);
});

test('JPEG でなければ null', () => {
  assert.equal(parseGps(new DataView(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]).buffer)), null);
});
