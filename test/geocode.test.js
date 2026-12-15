import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatJa } from '../js/geocode.js';

test('住所を日本の順に並べ、重複を消す', () => {
  assert.equal(formatJa({ province: '東京都', city: '千代田区', suburb: '丸の内', neighbourhood: '丸の内一丁目', house_number: '9' }), '東京都千代田区丸の内一丁目9');
  assert.equal(formatJa({ state: '大阪府', city: '大阪市', city_district: '北区', quarter: '梅田三丁目' }), '大阪府大阪市北区梅田三丁目');
  assert.equal(formatJa(null), '');
});
