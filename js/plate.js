// 表示板の文字（AIの答えや、スマホの文字読み取りでコピーしたもの）を入力欄の項目に振り分ける。
// 端末の中だけで動き、外には何も送らない。

/** Claude や ChatGPT のアプリに写真と一緒に送る頼み文 */
export const PROMPT = `この写真は日本の郵便ポストの表示板です。書いてある内容を、次の形式だけで答えてください。
時刻は24時間表記（例 15:30）で、1日に複数あれば「,」で区切ってください。書いていない項目は空欄にしてください。

平日:
土曜:
休日:
連絡先:
電話番号:
ポスト番号:
郵便番号:
所在地:`;

const KEYS = [
  [/^(平日|weekdays?)$/i, 'w'],
  [/^(土曜日?|土|saturday)$/i, 's'],
  [/^(休日|日曜(日)?(・休日|・祝日)?|日祝|sunday.*|holidays?)$/i, 'h'],
  [/^(連絡先|取扱局|担当局)$/, 'office'],
  [/^(電話番号|電話|tel)$/i, 'tel'],
  [/^(ポスト番号|番号)$/, 'ref'],
  [/^(郵便番号|〒)$/, 'zip'],
  [/^(ポスト所在地|所在地|住所)$/, 'addr'],
];

function normalize(s) {
  return String(s || '')
    .replace(/\r/g, '')
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/[：﹕]/g, ':')
    .replace(/[－−‐―–—]/g, '-')
    .replace(/(\d)\s*[ーｰ]\s*(?=\d)/g, '$1-')
    .replace(/(\d)\s*-\s*(?=\d)/g, '$1-')
    .replace(/[　\t]/g, ' ');
}

const TIME = /(?<!\d)([01]?\d|2[0-3])\s*:\s*([0-5]\d)(?!\d)/g;
const times = (s) => [...s.matchAll(TIME)].map(m => `${m[1].padStart(2, '0')}:${m[2]}`);
const TEL = /(?<![\d-])0\d{1,4}-\d{1,4}-\d{3,4}(?![\d-])/;
const ZIP = /(?<![\d-])\d{3}-\d{4}(?![\d-])/;
const clean = (s) => s.replace(/\s+/g, ' ').trim();

/**
 * 表示板の文字から項目を取り出す。
 * 戻り値: { w, s, h（時刻の配列）, office, tel, ref, zip, addr } のうち読み取れたものだけ
 */
export function parsePlate(text) {
  const t = normalize(text);
  const out = {};

  // 1) 「平日: 11:00」のような形（AIの答え）
  for (const line of t.split('\n')) {
    const m = line.match(/^\s*[-・*]?\s*([^:]{1,16}?)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = KEYS.find(([re]) => re.test(m[1].trim()))?.[1];
    if (!key) continue;
    const v = clean(m[2]);
    if (['w', 's', 'h'].includes(key)) out[key] = times(v);
    else if (v && !/^(なし|不明|空欄|-)$/.test(v)) out[key] = v;
  }
  const keyed = Object.keys(out).length > 0;

  // 2) スマホの文字読み取りでコピーした、並びのばらばらな文字
  if (!keyed) {
    const rows = t.split('\n').map(times).filter(a => a.length);
    const cols = { w: [], s: [], h: [] };
    for (const r of rows) for (let i = 0; i < r.length; i += 3) r.slice(i, i + 3).forEach((v, j) => cols['wsh'[j]].push(v));
    for (const k of 'wsh') if (cols[k].length) out[k] = cols[k];
  }
  const flat = t.replace(/\n/g, ' ');
  out.tel ??= flat.match(TEL)?.[0];
  out.zip ??= (flat.match(/(?:郵便番号|〒|postal code)\D{0,20}(\d{3}-\d{4})/i)?.[1] || flat.match(ZIP)?.[0]);
  out.ref ??= flat.match(/ポスト番号\D{0,40}?(?<![\d-])(\d{4,8})(?![\d-])/)?.[1]
    ?? flat.replace(TEL, ' ').match(/(?<![\d-])(\d{5,8})(?![\d-])/)?.[1];
  out.office ??= flat.match(/([^\s:、。()（）]{1,20}郵便局)(?!長)/)?.[1];
  out.addr ??= flat.split(/\s+/)
    .map(w => w.replace(/^(ポスト)?所在地/, ''))
    .find(w => /[都道府県市区町村]/.test(w) && /\d/.test(w) && !/郵便局|:/.test(w));
  for (const k of Object.keys(out)) if (out[k] == null || out[k] === '') delete out[k];
  if (out.zip) out.zip = out.zip.replace(/^(\d{3})(\d{4})$/, '$1-$2');
  return out;
}
