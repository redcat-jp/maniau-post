// 位置から住所を調べる（OpenStreetMap Nominatim）。
// 詳細を開いたときに 1 件ずつだけ問い合わせ、結果は端末に保存して二度と問い合わせない。
const P = 'mp:addr:';
const keyOf = (lat, lon) => `${lat.toFixed(5)},${lon.toFixed(5)}`;

function cached(k) { try { return JSON.parse(localStorage.getItem(P + k)); } catch { return null; } }
function save(k, v) { try { localStorage.setItem(P + k, JSON.stringify(v)); } catch { /* 保存できなくても表示はする */ } }

/** Nominatim の住所要素を日本の書き方（都道府県→市区町村→町名→番地）に並べる */
export function formatJa(a) {
  if (!a) return '';
  const parts = [a.province || a.state, a.city || a.town || a.village || a.county, a.city_district,
    a.suburb, a.quarter, a.neighbourhood, a.city_block, a.house_number].filter(Boolean);
  const out = [];
  for (const p of parts) {
    const last = out[out.length - 1];
    if (last && (last === p || p.startsWith(last))) { out[out.length - 1] = p; continue; } // 「丸の内」「丸の内一丁目」の重複を消す
    if (last && last.endsWith(p)) continue;
    out.push(p);
  }
  return out.join('');
}

let last = 0;
/** 返り値: { text, postcode } または null */
export async function reverseAddress(lat, lon) {
  const k = keyOf(lat, lon);
  const c = cached(k);
  if (c) return c;
  // 利用ルール（1 秒に 1 回まで）を守る
  const wait = 1100 - (Date.now() - last);
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  last = Date.now();
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}&zoom=18&addressdetails=1&accept-language=ja`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(String(res.status));
  const j = await res.json();
  const v = { text: formatJa(j.address), postcode: j.address?.postcode || '' };
  if (v.text) save(k, v);
  return v.text ? v : null;
}

/** 入力された所在地を検索しやすい形に整える（〒番号を外す、全角数字・ハイフンをそろえる） */
export function normalizeAddress(s) {
  return String(s || '')
    .replace(/〒?\s*\d{3}[-－ー]?\d{4}\s*/, '')
    .replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/[－−‐―]/g, '-')
    .replace(/(\d)ー(?=\d)/g, '$1-') // 「ー」は数字の間だけハイフンにする（「ニュータウン」などはそのまま）
    .replace(/\s+/g, '')
    .trim();
}

/** 番地まで特定できた結果か（町名だけの結果はおおよその位置） */
export const isPrecise = (title) => /[0-9０-９]/.test(title);

/**
 * 所在地から位置を探す（国土地理院の住所検索）。
 * 返り値: [{ title, lat, lon, precise }]（見つからなければ空配列）
 */
export async function searchAddress(q) {
  const s = normalizeAddress(q);
  if (!s) return [];
  const res = await fetch(`https://msearch.gsi.go.jp/address-search/AddressSearch?q=${encodeURIComponent(s)}`);
  if (!res.ok) throw new Error(String(res.status));
  const j = await res.json();
  return (Array.isArray(j) ? j : []).map(f => ({
    title: f.properties?.title || '',
    lon: f.geometry?.coordinates?.[0],
    lat: f.geometry?.coordinates?.[1],
    precise: isPrecise(f.properties?.title || ''),
  })).filter(x => Number.isFinite(x.lat) && Number.isFinite(x.lon));
}
