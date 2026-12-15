import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTags } from '../js/osm.js';

test('公開するタグ：ポストの情報だけ', () => {
  assert.deepEqual(buildTags({ ct: 'Mo-Fr 11:00; Sa 11:00; Su,PH 11:00', ref: '860252', checked: '2026/3/5' }), {
    amenity: 'post_box', operator: '日本郵便', collection_times: 'Mo-Fr 11:00; Sa 11:00; Su,PH 11:00', ref: '860252', 'check_date:collection_times': '2026-03-05',
  });
});

test('時刻が無ければ確認日も付けない', () => {
  assert.deepEqual(buildTags({ ref: '1', checked: '2026/12/15' }), { amenity: 'post_box', operator: '日本郵便', ref: '1' });
});
