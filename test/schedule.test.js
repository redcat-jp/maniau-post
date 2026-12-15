import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCollectionTimes, nextCollection, timesOn, isHoliday, weeklySummary, buildCollectionTimes, fmt } from '../js/schedule.js';

const d = (s) => { const [date, time = '00:00'] = s.split(' '); const [y, m, dd] = date.split('-').map(Number); const [h, mi] = time.split(':').map(Number); return new Date(y, m - 1, dd, h, mi); };
const at = (r) => r && `${r.at.getMonth() + 1}/${r.at.getDate()} ${fmt(r.at.getHours() * 60 + r.at.getMinutes())}`;

test('祝日', () => {
  for (const s of ['2026-01-01', '2026-01-12', '2026-03-20', '2026-05-06', '2026-09-21', '2026-09-22', '2026-09-23', '2026-11-23', '2027-03-22'])
    assert.ok(isHoliday(d(s)), s);
  for (const s of ['2026-12-15', '2026-05-07', '2026-12-23']) assert.ok(!isHoliday(d(s)), s);
});

test('基本の解析', () => {
  const p = parseCollectionTimes('Mo-Fr 09:00,15:00; Sa 10:00; Su,PH 11:00');
  assert.equal(p.rules.length, 3);
  assert.deepEqual(timesOn(p, d('2026-12-15')).times, [540, 900]); // 火曜
  assert.deepEqual(timesOn(p, d('2026-12-19')).times, [600]);      // 土曜
  assert.deepEqual(timesOn(p, d('2026-12-20')).times, [660]);      // 日曜
  assert.deepEqual(timesOn(p, d('2026-11-23')).times, [660]);      // 祝日（月）
});

test('毎日・曜日なし・off・範囲の折り返し', () => {
  assert.deepEqual(timesOn(parseCollectionTimes('10:00,16:00'), d('2026-12-20')).times, [600, 960]);
  const p = parseCollectionTimes('Mo-Su 10:00; Sa,Su off');
  assert.deepEqual(timesOn(p, d('2026-12-19')).times, []);
  const w = parseCollectionTimes('Fr-Mo 9:30');
  assert.deepEqual(timesOn(w, d('2026-12-20')).times, [570]);
  assert.deepEqual(timesOn(w, d('2026-12-16')).times, []);
});

test('祝日指定がないときは日曜の時刻を使い、推測であることを示す', () => {
  const p = parseCollectionTimes('Mo-Fr 15:00; Su 11:00');
  const r = timesOn(p, d('2026-11-23'));
  assert.deepEqual(r.times, [660]);
  assert.equal(r.uncertain, true);
});

test('次の集荷', () => {
  const p = parseCollectionTimes('Mo-Fr 09:00,15:00; Sa 10:00');
  assert.equal(at(nextCollection(p, d('2026-12-15 08:00'))), '12/15 9:00');
  assert.equal(at(nextCollection(p, d('2026-12-15 12:00'))), '12/15 15:00');
  assert.equal(at(nextCollection(p, d('2026-12-15 15:01'))), '12/16 9:00');
  assert.equal(at(nextCollection(p, d('2026-12-19 11:00'))), '12/21 9:00'); // 土曜午後→月曜
  assert.equal(nextCollection(parseCollectionTimes('Mo-Su off'), d('2026-12-15')), null);
});

test('解析できない書式', () => {
  assert.equal(parseCollectionTimes(''), null);
  assert.equal(parseCollectionTimes('不明'), null);
  const p = parseCollectionTimes('Mo-Fr 15:00; Jan 10:00');
  assert.equal(p.partial, true);
  assert.equal(p.rules.length, 1);
});

test('週の表示と、入力から文字列を作る', () => {
  const s = buildCollectionTimes({ weekday: '9:30、15：00', saturday: '1000', sunday: '' });
  assert.equal(s, 'Mo-Fr 09:30,15:00; Sa 10:00; Su,PH off');
  const w = weeklySummary(parseCollectionTimes(s));
  assert.deepEqual(w.weekday, [570, 900]);
  assert.deepEqual(w.saturday, [600]);
  assert.deepEqual(w.holiday, []);
});
