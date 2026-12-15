import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePlate } from '../js/plate.js';

const want = { w: ['11:00'], s: ['11:00'], h: ['11:00'], office: '熊本中央郵便局', tel: '0570-943-697', ref: '860252', zip: '860-8799', addr: '熊本市北区打越町7-1' };

test('項目名の付いた形', () => {
  const keyed = `平日: 11:00\n土曜: 11:00\n休日: 11:00\n連絡先: 熊本中央郵便局\n電話番号: 0570-943-697\nポスト番号: 860252\n郵便番号: 860-8799\n所在地: 熊本市北区打越町7-1`;
  assert.deepEqual(parsePlate(keyed), want);
});

test('項目名の付いた形（全角・複数の時刻・空欄）', () => {
  const r = parsePlate('平日：９：３０、１５：００\n土曜：\n休日：なし\n電話番号：\n所在地：熊本市北区打越町７ー１');
  assert.deepEqual(r, { w: ['09:30', '15:00'], s: [], h: [], addr: '熊本市北区打越町7-1' });
});

test('スマホの文字読み取りでコピーした文字', () => {
  const raw = `取集時刻 平日 Weekdays 土曜日 Saturday 休日 Sunday and Holidays
Collection times
1 11 : 00 ごろ 11 : 00 ごろ 11 : 00 ごろ
2 : ごろ : ごろ : ごろ
3 : ごろ : ごろ : ごろ
連絡先 熊本中央郵便局 郵便番号 860-8799
Where to contact Kumamoto central post office Postal code
電話番号 0570-943-697 ポスト所在地
Telephone number Location of this mailbox
ポスト番号 860252 熊本市北区打越町7ー1
Number of this mailbox`;
  assert.deepEqual(parsePlate(raw), want);
});

test('読み取りで項目が縦に並んだ場合', () => {
  const raw = `平日\n土曜日\n休日\n1\n9:30 ごろ\n9:30 ごろ\n9:30 ごろ\n2\n15:00 ごろ\n12:00 ごろ\n連絡先\n東京中央郵便局\n電話番号\n03-1234-5678\nポスト番号\n123456`;
  const r = parsePlate(raw);
  assert.equal(r.tel, '03-1234-5678');
  assert.equal(r.ref, '123456');
  assert.equal(r.office, '東京中央郵便局');
  assert.equal(r.w[0], '09:30');
});

test('何も読み取れない', () => {
  assert.deepEqual(parsePlate('こんにちは'), {});
});
