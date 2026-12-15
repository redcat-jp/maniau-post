// 郵便ポストを区画単位で取得する。
// まず、毎日1回 GitHub が OpenStreetMap から作っている区画ごとのファイル（data/）を読む。
// それが無いときや読めないときだけ、Overpass API に直接問い合わせる。
import { cells } from './store.js';

export const CELL_LAT = 0.02;   // 約 2.2 km
export const CELL_LON = 0.025;  // 約 2.3 km（日本付近）
const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const KEEP = ['collection_times', 'name', 'ref', 'operator', 'note', 'description',
  'check_date', 'check_date:collection_times', 'post_box:type', 'post_box:design', 'post_box:apertures',
  'addr:full', 'addr:province', 'addr:city', 'addr:quarter', 'addr:neighbourhood', 'addr:block_number', 'addr:housenumber',
  'phone', 'contact:phone'];

export const cellId = (lat, lon) => `${Math.floor(lat / CELL_LAT)}_${Math.floor(lon / CELL_LON)}`;

export function cellBox(id) {
  const [a, b] = id.split('_').map(Number);
  return { s: a * CELL_LAT, w: b * CELL_LON, n: (a + 1) * CELL_LAT, e: (b + 1) * CELL_LON };
}

/** 範囲（south, west, north, east）にかかる区画。中心から近い順に最大 max 個 */
export function cellsFor(bounds, center, max = 9) {
  const ids = [];
  for (let a = Math.floor(bounds.s / CELL_LAT); a <= Math.floor(bounds.n / CELL_LAT); a++)
    for (let b = Math.floor(bounds.w / CELL_LON); b <= Math.floor(bounds.e / CELL_LON); b++) ids.push(`${a}_${b}`);
  const dist = (id) => { const c = cellBox(id); return ((c.s + c.n) / 2 - center.lat) ** 2 + ((c.w + c.e) / 2 - center.lon) ** 2; };
  return ids.sort((x, y) => dist(x) - dist(y)).slice(0, max);
}

function slim(el) {
  const tags = {};
  for (const k of KEEP) if (el.tags?.[k]) tags[k] = el.tags[k];
  const lat = el.lat ?? el.center?.lat, lon = el.lon ?? el.center?.lon;
  return { id: `${el.type[0]}${el.id}`, osm: `${el.type}/${el.id}`, lat, lon, tags };
}

async function query(q, signal) {
  let lastErr;
  for (const url of ENDPOINTS) {
    try {
      const res = await fetch(url, {
        method: 'POST', signal,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(q),
      });
      if (res.ok) return await res.json();
      lastErr = new Error(res.status === 429 ? '混み合っています。少し待ってからもう一度お試しください。' : `サーバーエラー（${res.status}）`);
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      lastErr = new Error('データを取得できませんでした。通信状況を確認してください。');
    }
  }
  throw lastErr;
}

// ---------- 毎日作っているファイル（data/） ----------
let metaP = null;
/** data/meta.json（作成日時・ポストのある区画の一覧）。無ければ null */
export function loadMeta(force = false) {
  if (!metaP || force) {
    metaP = fetch('data/meta.json', { cache: force ? 'reload' : 'no-cache' })
      .then(r => r.ok ? r.json() : null)
      .then(m => (m && Array.isArray(m.cells) ? { ...m, set: new Set(m.cells) } : null))
      .catch(() => null);
  }
  return metaP;
}

async function staticCells(ids, meta, { force, signal }) {
  const out = [];
  await Promise.all(ids.filter(id => meta.set.has(id)).map(async (id) => {
    const r = await fetch(`data/cells/${id}.json`, { signal, cache: force ? 'reload' : 'default' });
    if (!r.ok) throw new Error(String(r.status));
    out.push(...await r.json());
  }));
  return out;
}

/** 区画のポストを返す */
export async function loadCells(ids, { force = false, signal } = {}) {
  const meta = await loadMeta(force);
  if (meta) {
    try { return await staticCells(ids, meta, { force, signal }); } catch (e) { if (e.name === 'AbortError') throw e; }
  }
  return overpassCells(ids, { force, signal });
}

/** Overpass API に直接問い合わせる（キャッシュにないものだけまとめて取得） */
async function overpassCells(ids, { force = false, signal } = {}) {
  const out = [];
  const missing = [];
  for (const id of ids) {
    const c = force ? null : cells.get(id);
    if (c) out.push(...c); else missing.push(id);
  }
  if (missing.length) {
    const boxes = missing.map(cellBox);
    const s = Math.min(...boxes.map(b => b.s)), w = Math.min(...boxes.map(b => b.w));
    const n = Math.max(...boxes.map(b => b.n)), e = Math.max(...boxes.map(b => b.e));
    const q = `[out:json][timeout:25];nwr["amenity"="post_box"](${s},${w},${n},${e});out center tags;`;
    const json = await query(q, signal);
    const all = json.elements.map(slim).filter(x => x.lat != null);
    const byCell = Object.fromEntries(missing.map(id => [id, []]));
    for (const x of all) { const id = cellId(x.lat, x.lon); if (byCell[id]) byCell[id].push(x); }
    for (const id of missing) { cells.set(id, byCell[id]); out.push(...byCell[id]); }
  }
  return out;
}
