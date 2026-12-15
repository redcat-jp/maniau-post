import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatJa } from '../js/geocode.js';

test('住所を日本の順に並べ、重複を消す', () => {
  assert.equal(formatJa({ province: '東京都', city: '千代田区', suburb: '丸の内', neighbourhood: '丸の内一丁目', house_number: '9' }), '東京都千代田区丸の内一丁目9');
  assert.equal(formatJa({ state: '大阪府', city: '大阪市', city_district: '北区', quarter: '梅田三丁目' }), '大阪府大阪市北区梅田三丁目');
  assert.equal(formatJa(null), '');
});

import { normalizeAddress, isPrecise } from '../js/geocode.js';
test('所在地の入力を整える', () => {
  assert.equal(normalizeAddress('熊本市北区打越町７－１'), '熊本市北区打越町7-1');
  assert.equal(normalizeAddress('〒860-0000 熊本市 北区打越町7ー1'), '熊本市北区打越町7-1');
  assert.equal(normalizeAddress('〇〇市ニュータウン3ー2'), '〇〇市ニュータウン3-2');
});
test('番地まで特定できたか', () => {
  assert.equal(isPrecise('熊本県熊本市北区打越町７番１号'), true);
  assert.equal(isPrecise('熊本県熊本市北区打越町'), false);
});
