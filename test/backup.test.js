import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBackup, mergeBackup } from '../js/backup.js';

test('バックアップを別の端末に合わせる', () => {
  const inc = makeBackup({
    custom: [{ id: 'c1', lat: 32.82, lon: 130.71, tags: {} }],
    ovr: { c1: { ref: '860252', t: 200 }, 'node/5': { note: '古い', t: 50 } },
    hidden: ['node/9'], photos: { c1: 'data:image/jpeg;base64,AA==' },
  });
  const cur = { custom: [{ id: 'c2', lat: 1, lon: 2, tags: {} }], ovr: { 'node/5': { note: '新しい', t: 100 } }, hidden: ['node/7'] };
  const m = mergeBackup(cur, JSON.parse(JSON.stringify(inc)));
  assert.deepEqual(m.custom.map(b => b.id), ['c2', 'c1']);
  assert.equal(m.ovr['node/5'].note, '新しい');
  assert.equal(m.ovr.c1.ref, '860252');
  assert.deepEqual(m.hidden.sort(), ['node/7', 'node/9']);
  assert.deepEqual(m.count, { boxes: 1, edits: 2, photos: 1 });
  // 同じものをもう一度読み込んでも増えない
  assert.equal(mergeBackup(m, inc).custom.length, 2);
});

test('違うファイルは読み込まない', () => {
  assert.throws(() => mergeBackup({}, { foo: 1 }), /バックアップファイルではありません/);
});
