// みんなに知らせる：OpenStreetMap の「メモ（Notes）」でポストを知らせる。アカウントなしで送れる。
// 送ったメモは誰でも見られ、OSM のアカウントを持つ人が確かめて正式に登録する。
import { server, session, SERVER } from './osm.js';

export const MARK = '#maniaupost';
// メモに書いてよいタグ（これ以外は読み込まない）
const ALLOWED = ['amenity', 'operator', 'collection_times', 'ref', 'check_date:collection_times'];

/** メモの本文。人が読める説明と、アプリが読むタグの両方を書く */
export function noteText(tags) {
  const lines = ['郵便ポストがあります（現地で表示板を見て確認しました）。'];
  if (tags.collection_times) lines.push(`集荷時刻：${tags.collection_times}`);
  if (tags.ref) lines.push(`ポスト番号：${tags.ref}`);
  lines.push('', 'Post box here (surveyed on site). Sent from the maniau-post app.', '', MARK);
  for (const k of ALLOWED) if (tags[k]) lines.push(`${k}=${tags[k]}`);
  return lines.join('\n');
}

/** メモの本文からタグを取り出す。アプリが送ったメモでなければ null */
export function parseNote(text) {
  const s = String(text || '');
  const i = s.indexOf(MARK);
  if (i < 0) return null;
  const tags = {};
  for (const line of s.slice(i + MARK.length).split('\n')) {
    const m = line.trim().match(/^([a-z_:]+)=(.{1,255})$/);
    if (m && ALLOWED.includes(m[1])) tags[m[1]] = m[2].trim();
  }
  return tags.amenity === 'post_box' ? tags : null;
}

/** OSM のメモ（GeoJSON の Feature）を、地図に出すポストにする */
export function noteToBox(f) {
  const p = f.properties || {};
  const first = p.comments?.[0];
  const tags = parseNote(first?.text);
  if (!tags || p.status !== 'open') return null;
  const [lon, lat] = f.geometry.coordinates;
  return { id: `note${p.id}`, note: p.id, pending: true, lat, lon, tags, by: first.user || '', at: (p.date_created || '').slice(0, 10) };
}

const authHeader = () => { const s = session(); return s ? { Authorization: `Bearer ${s.token}` } : {}; };

/** ポストを知らせる（ログインしていなくても送れる）。戻り値: { server, id } */
export async function sendNote(lat, lon, tags) {
  const q = new URLSearchParams({ lat: lat.toFixed(7), lon: lon.toFixed(7), text: noteText(tags) });
  const res = await fetch(`${server().api}/api/0.6/notes.json`, { method: 'POST', headers: { ...authHeader(), 'Content-Type': 'application/x-www-form-urlencoded' }, body: q });
  if (!res.ok) throw new Error(res.status === 429 ? '送る回数が多すぎます。しばらく待ってからもう一度お試しください。' : `知らせることができませんでした（${res.status}）`);
  const f = await res.json();
  return { server: SERVER, id: f.properties.id };
}

const cache = new Map(); // 範囲 → { t, boxes }
const TTL = 5 * 60 * 1000;

/** 範囲内の「確認待ち」のポスト（アプリが送った、まだ閉じていないメモ） */
export async function pendingIn({ s, w, n, e }, { force = false, signal } = {}) {
  const key = [s, w, n, e].map(v => v.toFixed(3)).join(',');
  const c = cache.get(key);
  if (!force && c && Date.now() - c.t < TTL) return c.boxes;
  const f = (v) => v.toFixed(5);
  const res = await fetch(`${server().api}/api/0.6/notes.json?bbox=${f(w)},${f(s)},${f(e)},${f(n)}&closed=0&limit=500`, { signal });
  if (!res.ok) throw new Error(`確認待ちのポストを読めませんでした（${res.status}）`);
  const boxes = ((await res.json()).features || []).map(noteToBox).filter(Boolean);
  cache.set(key, { t: Date.now(), boxes });
  return boxes;
}

/** メモを閉じる（正式に登録したあと）。ログインが必要 */
export async function closeNote(id, text) {
  const res = await fetch(`${server().api}/api/0.6/notes/${id}/close.json?${new URLSearchParams({ text })}`, { method: 'POST', headers: authHeader() });
  if (!res.ok && res.status !== 409) throw new Error(`メモを閉じられませんでした（${res.status}）`); // 409 はもう閉じている
  for (const c of cache.values()) c.boxes = c.boxes.filter(b => b.note !== id);
}

export const noteUrl = (id) => `${server().web}/note/${id}`;
