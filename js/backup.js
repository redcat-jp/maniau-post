// 端末どうしでデータを移すためのバックアップ（ファイル1つ）。中身は自分で登録したものだけ。
export const KIND = 'maniau-post-backup';

/** 保存しているデータからバックアップを作る。photos は { id: dataURL } */
export function makeBackup({ custom = [], ovr = {}, hidden = [], photos = {} }) {
  return { kind: KIND, v: 1, at: new Date().toISOString(), custom, ovr, hidden, photos };
}

/**
 * 読み込んだバックアップを今のデータに合わせる。
 * 追加したポストと写真は読み込んだ側、直した情報は新しい方、「もうない」は両方を残す。
 */
export function mergeBackup(cur, inc) {
  if (!inc || inc.kind !== KIND) throw new Error('このアプリのバックアップファイルではありません');
  const ids = new Set((inc.custom || []).map(b => b.id));
  const custom = [...(cur.custom || []).filter(b => !ids.has(b.id)), ...(inc.custom || [])];
  const ovr = { ...(cur.ovr || {}) };
  for (const [id, o] of Object.entries(inc.ovr || {})) if (!ovr[id] || (o.t || 0) >= (ovr[id].t || 0)) ovr[id] = o;
  const hidden = [...new Set([...(cur.hidden || []), ...(inc.hidden || [])])];
  return { custom, ovr, hidden, photos: inc.photos || {}, count: { boxes: (inc.custom || []).length, edits: Object.keys(inc.ovr || {}).length, photos: Object.keys(inc.photos || {}).length } };
}
