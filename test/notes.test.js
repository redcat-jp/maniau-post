import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noteText, parseNote, noteToBox } from '../js/notes.js';

const tags = { amenity: 'post_box', operator: '日本郵便', collection_times: 'Mo-Fr 11:00; Sa 11:00; Su,PH 11:00', ref: '860252', 'check_date:collection_times': '2026-12-15' };

test('メモの本文を書いて読み戻す', () => {
  const t = noteText(tags);
  assert.match(t, /郵便ポストがあります/);
  assert.match(t, /集荷時刻：Mo-Fr 11:00/);
  assert.deepEqual(parseNote(t), tags);
});

test('関係ないメモや、決めたタグ以外は読まない', () => {
  assert.equal(parseNote('道が間違っています'), null);
  assert.equal(parseNote('#maniaupost\namenity=bench'), null);
  assert.deepEqual(parseNote('#maniaupost\namenity=post_box\nname=偽物\nfixme=x'), { amenity: 'post_box' });
});

test('OSM のメモを確認待ちのポストにする', () => {
  const f = { geometry: { coordinates: [130.7152, 32.8237] }, properties: { id: 42, status: 'open', date_created: '2026-12-15 14:30:48 UTC', comments: [{ text: noteText(tags) }] } };
  assert.deepEqual(noteToBox(f), { id: 'note42', note: 42, pending: true, lat: 32.8237, lon: 130.7152, tags, by: '', at: '2026-12-15' });
  assert.equal(noteToBox({ ...f, properties: { ...f.properties, status: 'closed' } }), null);
});
