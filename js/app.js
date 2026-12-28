import { parseCollectionTimes, nextCollection, weeklySummary, isHoliday, fmt, buildCollectionTimes } from './schedule.js';
import { cellsFor, loadCells, cellBox, loadMeta } from './data.js';
import { settings, overrides, custom, hidden } from './store.js';
import { reverseAddress, searchAddress } from './geocode.js';
import { photos, shrink, gpsOf } from './photos.js';
import { makeBackup, mergeBackup } from './backup.js';
import { parsePlate } from './plate.js';
import * as osm from './osm.js';
import * as notes from './notes.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const WALK_FACTOR = 1.25;   // 直線距離 → 道のりの目安
const TIGHT_MIN = 5;        // 余裕がこれ未満なら「ぎりぎり」
const MAX_LIST = 40;
const MIN_ZOOM = 13;

const st = {
  cfg: settings.get(),
  me: null,          // 現在地 {lat, lon}
  origin: null,      // 距離をはかる起点
  osm: new Map(),    // 取得済みのポスト
  rows: [],
  loading: null,
  mode: null,       // 'add'（ポストの追加）または 'move'（自分のポストの位置直し）
  moveId: null,
  photoIds: new Set(), // 写真が付いているポスト
  pending: new Map(), // みんなから知らされた確認待ちのポスト（OSM のメモ）
  pendingPhoto: null, // 場所が決まっていない写真
};

// ---------- 地図 ----------
const startView = st.cfg.view || { lat: 35.681, lon: 139.767, z: 16 }; // 最初は東京駅付近
const map = L.map('map', { zoomControl: false, attributionControl: true }).setView([startView.lat, startView.lon], startView.z);
L.control.zoom({ position: 'topright' }).addTo(map);
map.attributionControl.setPrefix(false);

// 地図の種類。simple はダークモードのとき CSS で明暗を反転する
const OSM_ATTR = 'ポスト © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
const GSI_ATTR = '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル</a> | ' + OSM_ATTR;
const STYLES = [
  // CARTO の無料地図が API キー必須になったため、地理院の淡色地図を灰色にして使う（ダークモードは CSS で明暗を反転）
  { id: 'simple', label: 'シンプル', make: () => L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png',
    { maxZoom: 18, minZoom: 5, className: 'tiles-simple', attribution: GSI_ATTR }) },
  { id: 'pale', label: '淡色', make: () => L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png',
    { maxZoom: 18, minZoom: 5, attribution: GSI_ATTR }) },
  { id: 'std', label: '標準', make: () => L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png',
    { maxZoom: 18, minZoom: 5, attribution: GSI_ATTR }) },
];
let base = null;
function setStyle(id) {
  const s = STYLES.find(x => x.id === id) || STYLES[0];
  if (base) base.remove();
  base = s.make().addTo(map);
  base.bringToBack();
  document.getElementById('btn-style').textContent = `地図：${s.label}`;
  settings.set({ mapStyle: s.id });
}
setStyle(st.cfg.mapStyle);
document.getElementById('btn-style').onclick = () => {
  const i = STYLES.findIndex(x => x.id === (settings.get().mapStyle || 'simple'));
  setStyle(STYLES[(i + 1) % STYLES.length].id);
};

const layer = L.layerGroup().addTo(map);
let meMarker = null, originMarker = null;
const COLORS = { ok: '#c8102e', tight: '#e07b00', later: '#7d828b', unknown: '#7d828b', pending: '#1565c0' };

// ---------- 計算 ----------
function distM(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function allBoxes() {
  const gone = hidden.all();
  const mine = custom.all();
  // 本番の OSM に公開済みのポストは、自分の登録（写真やメモ付き）の方を出す
  const pub = new Set(mine.filter(b => b.pub?.server === 'prod').map(b => `${b.pub.type}/${b.pub.id}`));
  const sent = new Set(mine.filter(b => b.shared).map(b => b.shared.id)); // 自分が知らせたメモは自分の登録の方を出す
  const list = [...[...st.osm.values()].filter(b => !pub.has(b.osm)), ...[...st.pending.values()].filter(b => !sent.has(b.note)), ...mine.map(b => ({ ...b, mine: true }))];
  return list.filter(b => !gone.has(b.id));
}

function scheduleOf(box) {
  const o = overrides.get(box.id);
  const ct = o?.ct || box.tags.collection_times;
  return { ct, parsed: parseCollectionTimes(ct), edited: !!o?.ct, note: o?.note };
}

function evaluate(box, now) {
  const d = distM(st.origin, box);
  const walk = Math.max(1, Math.ceil(d * WALK_FACTOR / st.cfg.speed));
  const sch = scheduleOf(box);
  const row = { box, d, walk, ...sch, status: 'unknown', next: null, missed: null };
  if (!sch.parsed) return row;
  const arrive = new Date(now.getTime() + walk * 60000);
  const first = nextCollection(sch.parsed, now);
  const next = nextCollection(sch.parsed, arrive);
  if (!next) { row.status = 'later'; return row; }
  row.next = next;
  row.margin = Math.floor((next.at - arrive) / 60000);
  if (first && first.at < next.at && sameDay(first.at, now)) row.missed = first.at;
  row.status = sameDay(next.at, now) ? (row.margin < TIGHT_MIN ? 'tight' : 'ok') : 'later';
  return row;
}

const sameDay = (a, b) => a.toDateString() === b.toDateString();
const hm = (d) => fmt(d.getHours() * 60 + d.getMinutes());
const WD = ['日', '月', '火', '水', '木', '金', '土'];
function dayLabel(at, now) {
  if (sameDay(at, now)) return '今日';
  const t = new Date(now); t.setDate(t.getDate() + 1);
  if (sameDay(at, t)) return '明日';
  return `${at.getMonth() + 1}/${at.getDate()}(${WD[at.getDay()]})`;
}
const distText = (m) => m < 1000 ? `${Math.round(m / 10) * 10}m` : `${(m / 1000).toFixed(1)}km`;
const title = (b) => { const ref = infoOf(b).ref; return b.tags.name || (ref ? `ポスト ${ref}` : '郵便ポスト'); };

// ポスト番号・住所・連絡先。自分で入力したもの → OSM の値 の順に使う
function infoOf(b) {
  const o = overrides.get(b.id) || {};
  const t = b.tags;
  const osmAddr = t['addr:full'] || [t['addr:province'], t['addr:city'], t['addr:quarter'], t['addr:neighbourhood'], t['addr:block_number'], t['addr:housenumber']].filter(Boolean).join('');
  return {
    ref: o.ref || t.ref || '',
    addr: o.addr || osmAddr || '',
    office: o.office || '',
    tel: o.tel || t['contact:phone'] || t.phone || '',
    zip: o.zip || '',
    checked: o.checked || '',
  };
}
const val = (v) => v ? esc(v) : '<span class="muted">未登録</span>';
const telHref = (s) => 'tel:' + String(s).replace(/[^\d+]/g, '');

function whenText(r, now) {
  if (r.status === 'unknown') return '集荷時刻が未登録 <span class="tag">タップして登録</span>' + (r.box.pending ? '<span class="tag warn">確認待ち</span>' : '') + (st.photoIds.has(r.box.id) ? '<span class="tag">写真あり</span>' : '');
  if (!r.next) return '集荷の予定が見つかりません';
  const lead = r.status === 'later' ? '今日はもう間に合いません → ' : '';
  const tail = r.status === 'later' ? '' : r.status === 'tight' ? `（余裕 ${Math.max(0, r.margin)}分・急いで）` : `（余裕 ${r.margin}分）`;
  return `${lead}<b>${dayLabel(r.next.at, now)} ${hm(r.next.at)}</b> の集荷${r.status === 'later' ? '' : 'に間に合う'}${tail}`
    + (r.next.uncertain ? '<span class="tag warn">祝日は推測</span>' : '')
    + (r.edited ? '<span class="tag">自分で修正</span>' : '')
    + (r.box.mine ? '<span class="tag">自分で追加</span>' : '')
    + (r.box.pending ? '<span class="tag warn">確認待ち</span>' : '')
    + (st.photoIds.has(r.box.id) ? '<span class="tag">写真あり</span>' : '');
}

// ---------- 描画 ----------
function render() {
  if (!st.origin) return;
  const now = new Date();
  const radius = 2500;
  let rows = allBoxes().map(b => evaluate(b, now)).filter(r => r.d <= radius);
  if (st.cfg.onlyToday) rows = rows.filter(r => r.status === 'ok' || r.status === 'tight');
  const rank = { ok: 0, tight: 1, later: 2, unknown: 3 };
  if (st.cfg.sort === 'time') rows.sort((a, b) => (a.next ? a.next.at : Infinity) - (b.next ? b.next.at : Infinity) || a.d - b.d);
  else rows.sort((a, b) => a.d - b.d);
  st.rows = rows.slice(0, MAX_LIST);

  $('#list').innerHTML = st.rows.length ? st.rows.map((r, i) => `
    <li class="item s-${r.status}" tabindex="0" data-i="${i}">
      <span class="dot" aria-hidden="true"></span>
      <span class="name">${esc(title(r.box))}</span>
      <span class="dist">${distText(r.d)}・徒歩${r.walk}分</span>
      <span class="when">${whenText(r, now)}</span>
    </li>`).join('')
    : `<li class="empty">${st.osm.size || custom.all().length ? '条件に合うポストがありません。' : 'この辺りのポストはまだ登録されていません。'}<br>見つけたポストは「＋ 地図にないポストを追加」から登録できます。</li>`;

  layer.clearLayers();
  for (const [i, r] of st.rows.entries()) {
    const unknown = r.status === 'unknown';
    L.circleMarker([r.box.lat, r.box.lon], {
      radius: r.status === 'ok' || r.status === 'tight' ? 9 : 7,
      color: r.box.pending ? COLORS.pending : unknown ? COLORS.unknown : '#ffffff', weight: unknown || r.box.pending ? 3 : 2,
      dashArray: r.box.pending ? '3 3' : null,
      fillColor: unknown ? '#ffffff' : COLORS[r.status], fillOpacity: 1,
    }).addTo(layer).on('click', () => openDetail(i))
      .bindTooltip(r.next ? `${dayLabel(r.next.at, now)} ${hm(r.next.at)}` : '時刻不明', { direction: 'top', offset: [0, -8] });
  }
}

function setStatus(text, error = false) {
  const el = $('#status');
  el.textContent = text;
  el.classList.toggle('error', error);
}

function setOrigin(p, isMe) {
  st.origin = p;
  if (originMarker) { originMarker.remove(); originMarker = null; }
  if (!isMe) originMarker = L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', html: '<div class="origin-dot"></div>', iconSize: [14, 14] }), interactive: false }).addTo(map);
}

// ---------- データの取得 ----------
async function load(force = false) {
  if (map.getZoom() < MIN_ZOOM) { setStatus('地図を拡大すると、ポストを探せます。'); return; }
  const b = map.getBounds();
  const c = map.getCenter();
  const ids = cellsFor({ s: b.getSouth(), w: b.getWest(), n: b.getNorth(), e: b.getEast() }, { lat: c.lat, lon: c.lng });
  st.loading?.abort();
  const ctl = new AbortController();
  st.loading = ctl;
  setStatus('ポストを探しています…');
  try {
    loadPending(ids, force, ctl.signal);
    const els = await loadCells(ids, { force, signal: ctl.signal });
    for (const x of els) st.osm.set(x.id, x);
    setStatus('');
    render();
  } catch (e) {
    if (e.name === 'AbortError') return;
    setStatus(e.message, true);
    render();
  } finally {
    if (st.loading === ctl) st.loading = null;
  }
}

/** 確認待ちのポスト（みんなからの知らせ）。読めなくても普段の表示は続ける */
async function loadPending(ids, force, signal) {
  const bs = ids.map(cellBox);
  const box = { s: Math.min(...bs.map(b => b.s)), w: Math.min(...bs.map(b => b.w)), n: Math.max(...bs.map(b => b.n)), e: Math.max(...bs.map(b => b.e)) };
  try {
    const list = await notes.pendingIn(box, { force, signal });
    for (const [id, b] of st.pending) if (b.lat >= box.s && b.lat <= box.n && b.lon >= box.w && b.lon <= box.e) st.pending.delete(id);
    for (const b of list) st.pending.set(b.id, b);
    render();
  } catch { /* 何もしない */ }
}

let moveTimer;
map.on('moveend', () => {
  const c = map.getCenter();
  settings.set({ view: { lat: c.lat, lon: c.lng, z: map.getZoom() } });
  clearTimeout(moveTimer);
  moveTimer = setTimeout(() => load(), 400);
});

// ---------- 現在地 ----------
function locate() {
  if (!navigator.geolocation) { setStatus('この端末では位置情報が使えません。地図を動かして「この辺りで探す」を押してください。', true); return; }
  setStatus('現在地を確認しています…');
  navigator.geolocation.getCurrentPosition((pos) => {
    st.me = { lat: pos.coords.latitude, lon: pos.coords.longitude };
    if (meMarker) meMarker.remove();
    meMarker = L.marker([st.me.lat, st.me.lon], { icon: L.divIcon({ className: '', html: '<div class="me-dot"></div>', iconSize: [18, 18] }), interactive: false, zIndexOffset: 1000 }).addTo(map);
    setOrigin(st.me, true);
    map.setView([st.me.lat, st.me.lon], Math.max(map.getZoom(), 16));
    render();
    load();
  }, (err) => {
    const msg = err.code === 1 ? '位置情報の利用が許可されていません。' : '現在地を取得できませんでした。';
    setStatus(`${msg}地図を動かして「この辺りで探す」を押してください。`, true);
  }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
}

// ---------- 詳細シート ----------
function weekTable(parsed, now) {
  const w = weeklySummary(parsed);
  if (!w) return '<p class="muted">集荷時刻はまだ登録されていません。ポストの表示板を見て登録してください。</p>';
  const t = (a) => a && a.length ? a.map(fmt).join('　') : 'なし';
  const hol = isHoliday(now), dow = now.getDay();
  const today = hol ? (w.holiday ? 'hol' : 'sun') : dow === 0 ? 'sun' : dow === 6 ? 'sat' : 'wd';
  const wdRow = w.weekday
    ? `<tr class="${today === 'wd' ? 'today' : ''}"><th>平日</th><td>${t(w.weekday)}</td></tr>`
    : w.weekdayDetail.map((a, i) => `<tr class="${today === 'wd' && dow === i + 1 ? 'today' : ''}"><th>${WD[i + 1]}曜</th><td>${t(a)}</td></tr>`).join('');
  const holRow = w.holiday && w.holiday.join() === w.sunday.join()
    ? `<tr class="${today === 'sun' || today === 'hol' ? 'today' : ''}"><th>休日</th><td>${t(w.sunday)}</td></tr>`
    : w.holiday
    ? `<tr class="${today === 'sun' ? 'today' : ''}"><th>日曜</th><td>${t(w.sunday)}</td></tr><tr class="${today === 'hol' ? 'today' : ''}"><th>祝日</th><td>${t(w.holiday)}</td></tr>`
    : `<tr class="${today === 'sun' ? 'today' : ''}"><th>休日</th><td>${t(w.sunday)}${w.sunday.length ? ' <span class="tag warn">祝日は推測</span>' : ''}</td></tr>`;
  return `<table class="week"><tbody>${wdRow}<tr class="${today === 'sat' ? 'today' : ''}"><th>土曜日</th><td>${t(w.saturday)}</td></tr>${holRow}</tbody></table>`
    + (parsed.partial ? '<p class="muted">一部の書式は読み取れませんでした。</p>' : '');
}

function openDetail(i) {
  const r = st.rows[i];
  if (!r) return;
  showDetail(r);
}

// 日本郵便「郵便局・ATM・ポストをさがす」の地図を、このポストの位置で開く（公式ページへのリンクのみ。データは取りに行かない）
function jpMapUrl(b) {
  return `https://map.japanpost.jp/p/search/nmap.htm?lat=${b.lat.toFixed(6)}&lon=${b.lon.toFixed(6)}`;
}

function showDetail(r) {
  const now = new Date();
  st.shown = r.box.id;
  const b = r.box;
  const checked = b.tags['check_date:collection_times'] || b.tags.check_date;
  const dest = `${b.lat},${b.lon}`;
  const info = infoOf(b);
  const big = r.next
    ? `<div class="big"><div class="muted">${r.status === 'later' ? '今日はもう間に合いません。次は' : '歩いて間に合う集荷'}</div><div class="t">${dayLabel(r.next.at, now)} ${hm(r.next.at)}</div>
       <div class="muted">徒歩 約${r.walk}分（${distText(r.d)}）${r.status !== 'later' ? `・余裕 ${Math.max(0, r.margin)}分` : ''}${r.missed ? `・${hm(r.missed)} の集荷には間に合いません` : ''}</div></div>`
    : `<div class="big"><div class="muted">徒歩 約${r.walk}分（${distText(r.d)}）</div></div>`;
  $('#detail-body').innerHTML = `
    <div class="s-${r.status}">
      <h2>${esc(title(b))}</h2>
      ${b.pending ? '<p class="pending-badge">確認待ち：みんなから知らされたポストです（まだ確認されていません）</p>' : ''}
      <div class="muted">${esc(b.tags.operator || '')}${b.tags['post_box:apertures'] ? `・投函口 ${esc(b.tags['post_box:apertures'])}つ` : ''}</div>
      ${big}
      <div id="photo-slot" class="photo-slot"></div>
      <dl class="info">
        <dt>ポスト番号</dt><dd>${val(info.ref)}</dd>
        <dt>ポスト所在地</dt><dd id="addr">${info.addr ? esc(info.addr) : '<span class="muted">調べています…</span>'}</dd>
        <dt>連絡先</dt><dd>${val(info.office)}</dd>
        <dt>電話番号</dt><dd>${info.tel ? `<a href="${esc(telHref(info.tel))}">${esc(info.tel)}</a>` : val('')}</dd>
        <dt>郵便番号</dt><dd>${info.zip ? '〒' + esc(info.zip) : val('')}</dd>
      </dl>
      ${!info.office && !info.tel ? '<p class="muted">連絡先・電話番号は、ポストの表示板に書いてあります。「情報を直す」から登録できます。</p>' : ''}
      <h3>集荷時刻</h3>
      ${weekTable(r.parsed, now)}
      ${r.parsed ? '<p class="muted">表示板の時刻は「ごろ」の目安です。余裕を持って投函してください。</p>' : ''}
      <div class="actions"><a class="btn" href="${esc(jpMapUrl(b))}" target="_blank" rel="noopener">日本郵便の地図で集荷時刻を見る</a></div>
      <p class="muted">日本郵便の公式地図がこのポストの周りで開きます。見た時刻は「情報を直す」で入れると、この端末に保存されます。</p>
      <p class="muted">時刻の出典：${r.box.mine ? '自分で登録' : r.edited ? '自分で修正（この端末だけ）' : r.box.pending ? 'みんなからの知らせ（確認待ち）' : 'OpenStreetMap'}${info.checked ? `・表示板で確認 ${esc(info.checked)}` : checked && !r.edited ? `・確認日 ${esc(checked)}` : ''}</p>
      ${r.note ? `<p>メモ：${esc(r.note)}</p>` : ''}
      ${b.tags.note ? `<p class="muted">OSMの注記：${esc(b.tags.note)}</p>` : ''}
      <div class="actions">
        <a class="btn primary" href="https://www.google.com/maps/dir/?api=1&destination=${dest}&travelmode=walking" target="_blank" rel="noopener">徒歩ルート</a>
        <button class="btn" id="btn-edit">情報を直す</button>
        <button class="btn" id="btn-photo">${st.photoIds.has(b.id) ? '写真を撮り直す' : '写真を追加'}</button>
        ${r.box.mine ? '<button class="btn" id="btn-move">地図で位置を直す</button>' : ''}
        <button class="btn" id="btn-gone">${r.box.mine ? '削除する' : 'このポストはもうない'}</button>
      </div>
      <div id="edit-area"></div>
      ${pubBlock(r, info)}
      <p class="muted">
        ${r.box.osm ? `<a href="https://www.openstreetmap.org/${esc(r.box.osm)}" target="_blank" rel="noopener">OpenStreetMapで見る・直す</a>　` : ''}
        ${r.box.pending ? `<a href="${esc(notes.noteUrl(r.box.note))}" target="_blank" rel="noopener">OpenStreetMapのメモを見る</a>　` : ''}
      </p>
      ${r.ct ? `<details><summary class="muted">登録されている書式</summary><p class="raw">${esc(r.ct)}</p></details>` : ''}
    </div>`;
  $('#btn-edit').onclick = () => editForm(r);
  const mv = $('#btn-move');
  if (mv) mv.onclick = () => { $('#detail').close(); map.setView([b.lat, b.lon], Math.max(map.getZoom(), 17)); setMode('move', b.id); };
  $('#btn-photo').onclick = () => pickPhoto({ attach: b.id });
  fillPhoto(b.id, '#photo-slot', true);
  setupPub(r, info);
  $('#btn-gone').onclick = () => {
    if (r.box.mine) { custom.remove(b.id); removePhoto(b.id); } else hidden.toggle(b.id);
    $('#detail').close();
    render();
  };
  const dlg = $('#detail');
  if (!dlg.open) dlg.showModal();
  if (!info.addr) fillAddress(b);
}

async function fillAddress(b) {
  const el = () => document.getElementById('addr');
  try {
    const a = await reverseAddress(b.lat, b.lon);
    if (st.shown !== b.id || !el()) return;
    el().innerHTML = a ? `${esc(a.text)}<br><span class="muted">位置から推定</span>` : '<span class="muted">わかりませんでした</span>';
  } catch {
    if (st.shown === b.id && el()) el().innerHTML = '<span class="muted">住所を調べられませんでした</span>';
  }
}

function splitTimes(arr) { return (arr || []).map(fmt).join(', '); }
const pad = (min) => { const t = fmt(min); return t.length === 4 ? '0' + t : t; };
const todayText = () => { const d = new Date(); return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`; };
const extra = (fd) => ({
  note: fd.note?.trim(), ref: fd.ref?.trim(), addr: fd.addr?.trim(), office: fd.office?.trim(),
  tel: fd.tel?.trim(), zip: fd.zip?.trim().replace(/^〒/, ''), checked: todayText(),
});
function splitWeek(parsed) {
  const w = weeklySummary(parsed);
  return w ? { weekday: splitTimes(w.weekday || w.weekdayDetail?.[0]), saturday: splitTimes(w.saturday), sunday: splitTimes(w.sunday) } : {};
}
const COLS = [['w', '平日', 'weekday'], ['s', '土曜日', 'saturday'], ['h', '休日', 'sunday']];

function editForm(r, onSave) {
  const w = weeklySummary(r.parsed);
  const info = infoOf(r.box);
  const own = !!(r.box.mine || onSave);
  let picked = null; // 所在地から決めた位置
  const cols = { w: w ? (w.weekday || w.weekdayDetail?.[0] || []) : [], s: w ? w.saturday : [], h: w ? w.sunday : [] };
  const rows = Math.max(3, ...Object.values(cols).map(a => a.length));
  const cell = (c, i) => `<input type="time" name="${c}${i}" value="${cols[c][i] != null ? pad(cols[c][i]) : ''}" aria-label="${COLS.find(x => x[0] === c)[1]} ${i + 1}回目">`;
  const area = $('#edit-area');
  area.innerHTML = `
    <form class="form plate" id="edit-form">
      <div id="form-photo" class="photo-slot"></div>
      <details class="paste" id="paste-box">
        <summary>写真の文字を貼り付けて入力</summary>
        <p class="muted">写真の文字を長押ししてコピーし（iPhone の「テキスト認識表示」、Android の「Google レンズ」など）、下の欄に貼り付けると、時刻や番号を各欄に振り分けます。</p>
        <textarea id="paste-text" rows="5" placeholder="ここに貼り付け"></textarea>
        <div class="actions"><button type="button" class="btn primary" id="btn-paste-apply">入力欄に入れる</button></div>
        <p id="paste-msg" class="muted" role="status"></p>
      </details>
      <p class="muted">ポストの表示板と同じ並びです。見ながら入力してください。</p>
      <fieldset>
        <legend>取集時刻</legend>
        <div class="times" style="--rows:${rows}">
          <span></span>${COLS.map(c => `<span class="th">${c[1]}</span>`).join('')}
          ${Array.from({ length: rows }, (_, i) => `<span class="rn">${i + 1}</span>${COLS.map(c => cell(c[0], i)).join('')}`).join('')}
        </div>
        <p class="muted">集荷がない枠は空欄のままにします。休日は日曜・祝日のことです。</p>
      </fieldset>
      <fieldset>
        <legend>連絡先など</legend>
        <label>連絡先<input name="office" autocomplete="off" value="${esc(info.office)}" placeholder="例 熊本中央郵便局"></label>
        <label>電話番号<input name="tel" type="tel" inputmode="tel" autocomplete="off" value="${esc(info.tel)}" placeholder="例 0570-000-000"></label>
        <label>ポスト番号<input name="ref" autocomplete="off" value="${esc(info.ref)}" placeholder="表示板の番号"></label>
        <label>郵便番号<input name="zip" inputmode="numeric" autocomplete="off" value="${esc(info.zip)}" placeholder="例 860-8798"></label>
        <label>ポスト所在地<input name="addr" autocomplete="off" value="${esc(info.addr)}" placeholder="${own ? '例 熊本市北区打越町7-1' : '空欄なら位置から自動で表示'}"></label>
        ${own ? `<div class="geo"><button type="button" class="btn" id="btn-geo">地図に反映</button><div id="geo-result" class="geo-result" role="status"></div></div>` : ''}
      </fieldset>
      ${r.box.mine || onSave ? `<label>名前（任意）<input name="name" autocomplete="off" value="${esc(r.box.tags.name || '')}" placeholder="例 駅前のポスト"></label>` : ''}
      <label>メモ（任意）<input name="note" autocomplete="off" value="${esc(r.note || '')}" placeholder="例 取集時刻が11:00に変更"></label>
      <div class="actions">
        <button class="btn primary" type="submit">保存</button>
        ${r.edited ? '<button class="btn" type="button" id="btn-reset">時刻をOSMの値に戻す</button>' : ''}
      </div>
    </form>`;
  const form = $('#edit-form');
  fillPhoto(r.box.id, '#form-photo', false);
  if (!onSave) form.scrollIntoView({ block: 'start' });
  setupPaste(form, rows);
  form.onsubmit = (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form));
    for (const [c, , key] of COLS) fd[key] = Array.from({ length: rows }, (_, i) => fd[c + i]).filter(Boolean).join(',');
    const noTimes = !(fd.weekday || fd.saturday || fd.sunday);
    const ct = noTimes ? undefined : buildCollectionTimes(fd); // 時刻が全部空欄なら「未登録」のまま
    if (onSave) {
      const err = onSave(ct, fd, picked);
      if (err) showGeo(`<p class="geo-err">${esc(err)}</p>`);
      return;
    }
    if (r.box.mine) {
      const pos = picked || { lat: r.box.lat, lon: r.box.lon };
      replaceCustom({ ...r.box, mine: undefined, lat: pos.lat, lon: pos.lon, tags: { ...r.box.tags, collection_times: ct, name: fd.name || undefined } });
      overrides.set(r.box.id, extra(fd));
      if (picked) { $('#detail').close(); showOnMap(pos.lat, pos.lon); return; }
    } else {
      // 時刻を変えていなければ OSM の値をそのまま使い続ける
      const same = !ct || (r.ct && !r.edited && buildCollectionTimes(splitWeek(r.parsed)) === ct);
      overrides.set(r.box.id, { ...extra(fd), ct: same ? undefined : ct });
    }
    afterChange(r.box.id);
  };
  const showGeo = (html) => { const g = $('#geo-result'); if (g) g.innerHTML = html; };
  const geoBtn = $('#btn-geo');
  if (geoBtn) geoBtn.onclick = async () => {
    const q = form.addr.value;
    if (!q.trim()) { showGeo('<p class="geo-err">所在地を入力してください。</p>'); return; }
    showGeo('<p class="muted">場所を探しています…</p>');
    let list;
    try { list = await searchAddress(q); } catch { showGeo('<p class="geo-err">場所を調べられませんでした。通信状況を確認してください。</p>'); return; }
    if (!list.length) { showGeo('<p class="geo-err">見つかりませんでした。市区町村から入力してみてください。</p>'); return; }
    const from = st.me || st.origin;
    if (from) list.sort((a, b) => distM(from, a) - distM(from, b));
    const choose = (x) => {
      picked = { lat: x.lat, lon: x.lon };
      showGeo(`<p class="geo-ok">${esc(x.title)}${from ? `（ここから ${distText(distM(from, x))}）` : ''}<br>
        <span class="muted">${x.precise ? '番地の位置に置きます。' : '町名までしかわからなかったので、おおよその位置です。保存したあと「地図で位置を直す」で調整できます。'}「保存」で確定します。</span></p>`);
    };
    if (list.length === 1) { choose(list[0]); return; }
    showGeo(`<p class="muted">候補が ${list.length} 件あります。選んでください。</p>` + list.slice(0, 5).map((x, i) =>
      `<button type="button" class="btn geo-pick" data-i="${i}">${esc(x.title)}${from ? `（${distText(distM(from, x))}）` : ''}</button>`).join(''));
    for (const b of document.querySelectorAll('.geo-pick')) b.onclick = () => choose(list[Number(b.dataset.i)]);
  };
  const reset = $('#btn-reset');
  if (reset) reset.onclick = () => { overrides.set(r.box.id, { ...overrides.get(r.box.id), ct: undefined }); afterChange(r.box.id); };
}

// ---------- 写真の文字を貼り付けて入力 ----------
function setupPaste(form, rows) {
  const msg = (t) => { $('#paste-msg').textContent = t; };
  $('#btn-paste-apply').onclick = () => {
    const p = parsePlate($('#paste-text').value);
    const got = [];
    if (['w', 's', 'h'].some(k => p[k]?.length)) { // 時刻が1つでも読めたときだけ時刻の欄を書き換える
      for (const [c, label] of COLS) {
        if (!p[c]) continue;
        for (let i = 0; i < rows; i++) form.elements[c + i].value = p[c][i] || '';
        got.push(label);
      }
    }
    for (const [k, label] of [['office', '連絡先'], ['tel', '電話番号'], ['ref', 'ポスト番号'], ['zip', '郵便番号'], ['addr', '所在地']]) {
      if (p[k] && form.elements[k]) { form.elements[k].value = p[k]; got.push(label); }
    }
    if (!got.length) { msg('読み取れる項目がありませんでした。貼り付けた文字を確かめてください。'); return; }
    msg(`${got.join('・')}を入れました。表示板と見比べて、合っていれば「保存」を押してください。`);
    form.querySelector('fieldset').scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
}

// ---------- みんなに公開（OpenStreetMap） ----------
const pubTags = (r, info) => osm.buildTags({ ct: r.ct, ref: info.ref, checked: info.checked });
const pubSummary = (t) => [
  '・位置',
  `・集荷時刻：${t.collection_times || '（なし）'}`,
  `・ポスト番号：${t.ref || '（なし）'}`,
].join('\n');

function pubBlock(r, info) {
  const b = r.box, sv = osm.server(), me = osm.session();
  const who = !osm.ready() ? '' : me ? `<p class="muted">ログイン中：${esc(me.user)}（${esc(sv.label)}）</p>`
    : `<p class="muted">正式な登録には OpenStreetMap のアカウント（無料）が必要です。お持ちでなければ <a href="${esc(osm.signupUrl())}" target="_blank" rel="noopener">アカウントを作る</a>。</p>`;
  const msg = '<p id="pub-msg" class="pub-msg" role="status"></p>';
  const official = osm.ready() ? '<button class="btn" id="btn-publish">正式に登録（OSMアカウント）</button>' : '';
  // 自分で追加したポスト
  if (b.mine && b.pub) {
    if (b.pub.server !== osm.SERVER) return `<section class="pub"><p class="muted">${esc(osm.SERVERS[b.pub.server]?.label || b.pub.server)}に登録済みです。</p></section>`;
    return `<section class="pub"><h3>正式に登録済み</h3>
      <p class="muted">${esc(sv.label)}に登録しています（<a href="${esc(osm.nodeUrl(b.pub.id))}" target="_blank" rel="noopener">見る</a>）。情報や位置を直したら、下のボタンで登録内容も更新できます。</p>
      ${who}<div class="actions"><button class="btn" id="btn-pub-update">登録内容を更新</button></div>${msg}</section>`;
  }
  if (b.mine && b.shared) {
    return `<section class="pub"><h3>みんなに知らせました（確認待ち）</h3>
      <p class="muted">${esc(b.shared.at || '')} に知らせました。みんなの地図に「確認待ち」で出ています（<a href="${esc(notes.noteUrl(b.shared.id))}" target="_blank" rel="noopener">メモを見る</a>）。OpenStreetMap のアカウントを持つ人が確かめると、正式なポストになります。</p>
      ${official ? `${who}<div class="actions">${official}</div>` : ''}${msg}</section>`;
  }
  if (b.mine) {
    return `<section class="pub"><h3>みんなに知らせる</h3>
      <p class="muted">アカウントなしで、このポストをみんなの地図に出せます（確認待ちとして表示）。送るのは<b>位置・集荷時刻・ポスト番号</b>だけです。写真・連絡先・電話番号・メモは送りません。送った内容は誰でも見られます。</p>
      <div class="actions"><button class="btn primary" id="btn-share">みんなに知らせる</button>${official}</div>${who && official ? who : ''}${msg}</section>`;
  }
  // みんなから知らされた確認待ちのポスト
  if (b.pending) {
    return `<section class="pub"><h3>確認待ちのポスト</h3>
      <p class="muted">${esc(b.at)} に${b.by ? ` ${esc(b.by)} さんが` : '誰かが'}知らせたポストです。まだ確認されていないので、表示板で確かめてから使ってください。違っていたら「情報を直す」で直せます。</p>
      ${official ? `<p class="muted">表示板と合っていれば、正式なポストとして登録できます。</p>${who}<div class="actions">${official.replace('正式に登録（OSMアカウント）', '正式に登録')}</div>` : ''}${msg}</section>`;
  }
  // OSM のポストを自分で直したとき（本番のときだけ。練習用サーバーには同じポストが無い）
  if (osm.ready() && osm.SERVER === 'prod' && b.osm?.startsWith('node/') && (r.edited || (info.ref && info.ref !== b.tags.ref))) {
    return `<section class="pub"><h3>直した内容をみんなに公開</h3>
      <p class="muted">直した集荷時刻・ポスト番号を OpenStreetMap に反映すると、全員の地図が正しくなります。</p>
      ${who}<div class="actions"><button class="btn" id="btn-pub-update">OpenStreetMap に反映</button></div>${msg}</section>`;
  }
  return '';
}

function setupPub(r, info) {
  const b = r.box;
  const msg = (t, err = false) => { const el = $('#pub-msg'); if (el) { el.textContent = t; el.classList.toggle('geo-err', err); } };
  const needLogin = (action) => {
    if (osm.session()) return false;
    if (confirm(`OpenStreetMap（${osm.server().label}）のログイン画面に移ります。ログインすると、このポストの画面に戻ります。`)) osm.login({ action, id: b.id });
    return true;
  };
  const busy = (btn, on) => { btn.disabled = on; btn.textContent = on ? '送っています…' : btn.dataset.label; };
  const hook = (sel, fn) => { const btn = $(sel); if (!btn) return; btn.dataset.label = btn.textContent; btn.onclick = () => fn(btn); };

  // みんなに知らせる（アカウント不要）
  hook('#btn-share', async (btn) => {
    const tags = pubTags(r, info);
    if (!confirm(`次の内容をみんなに知らせます（${osm.server().label}のメモとして送ります）。誰でも見られるようになります。\n\n${pubSummary(tags)}\n\n写真・連絡先・電話番号・メモは送りません。`)) return;
    busy(btn, true);
    try {
      const shared = { ...(await notes.sendNote(b.lat, b.lon, tags)), at: todayText() };
      const cur = custom.all().find(x => x.id === b.id);
      if (cur) replaceCustom({ ...cur, shared });
      setStatus('みんなに知らせました。みんなの地図に「確認待ち」で出ます。');
      afterChange(b.id);
    } catch (e) { busy(btn, false); msg(e.message, true); }
  });

  // 正式に登録（OSM アカウント）：自分で追加したポスト、または確認待ちのポスト
  hook('#btn-publish', async (btn) => {
    if (needLogin('publish')) return;
    const tags = pubTags(r, info);
    if (!confirm(`次の内容を ${osm.server().label} に正式に登録します。誰でも見られるようになります。\n\n${pubSummary(tags)}\n\n写真・連絡先・電話番号・メモは公開しません。`)) return;
    busy(btn, true);
    try {
      const pub = await osm.publishNew(b.lat, b.lon, tags);
      const noteId = b.pending ? b.note : b.shared?.id;
      if (noteId) await notes.closeNote(noteId, `まにあうポストで OpenStreetMap に登録しました（node/${pub.id}）。ありがとうございました。`).catch(() => {});
      if (b.mine) {
        const cur = custom.all().find(x => x.id === b.id);
        if (cur) replaceCustom({ ...cur, pub });
        setStatus(`ポストを${osm.server().label}に正式に登録しました。`);
        afterChange(b.id);
      } else {
        // 確認待ち → 正式なポストへ。直した情報と写真も引き継ぐ
        const id = `n${pub.id}`;
        st.pending.delete(b.id);
        st.osm.set(id, { id, osm: `node/${pub.id}`, lat: b.lat, lon: b.lon, tags });
        const o = overrides.get(b.id);
        if (o) { overrides.set(id, { ...o, ct: undefined }); overrides.remove(b.id); }
        if (st.photoIds.has(b.id)) {
          const blob = await photos.get(b.id);
          if (blob) { await photos.put(id, blob); st.photoIds.add(id); }
          removePhoto(b.id);
        }
        setStatus('確認待ちのポストを正式に登録しました。');
        afterChange(id);
      }
    } catch (e) { busy(btn, false); msg(e.message, true); }
  });

  // 登録内容を更新
  hook('#btn-pub-update', async (btn) => {
    if (needLogin('update')) return;
    const t = pubTags(r, info);
    const set = { collection_times: t.collection_times, ref: t.ref, 'check_date:collection_times': t['check_date:collection_times'] };
    if (!confirm(`登録内容を次のように更新します。\n\n${pubSummary(t)}`)) return;
    busy(btn, true);
    try {
      if (b.mine) {
        const v = await osm.updateNode(b.pub.id, set, { lat: b.lat, lon: b.lon });
        const cur = custom.all().find(x => x.id === b.id);
        if (cur) replaceCustom({ ...cur, pub: { ...cur.pub, v } });
      } else {
        await osm.updateNode(Number(b.osm.split('/')[1]), set);
      }
      busy(btn, false);
      msg('登録内容を更新しました。');
    } catch (e) { busy(btn, false); msg(e.message, true); }
  });
}

/** OSM のログイン画面から戻ってきたときの続き */
async function resumeLogin() {
  const res = await osm.finishLogin();
  if (!res) return;
  setStatus(res.ok ? `OpenStreetMap に ${res.user} さんとしてログインしました。` : res.error, !res.ok);
  const id = res.after?.id;
  let box = id && allBoxes().find(x => x.id === id);
  if (id && !box) { await new Promise(ok => setTimeout(ok, 3000)); box = allBoxes().find(x => x.id === id); } // 確認待ちのポストは読み込みを待つ
  if (!box) return;
  showOnMap(box.lat, box.lon);
  const i = st.rows.findIndex(x => x.box.id === id);
  if (i < 0) return;
  showDetail(st.rows[i]);
  const el = $('#pub-msg');
  if (el && res.ok) el.textContent = `ログインしました。もう一度「${res.after.action === 'publish' ? '正式に登録' : '登録内容を更新'}」を押してください。`;
}

function afterChange(id) {
  render();
  const i = st.rows.findIndex(x => x.box.id === id);
  if (i >= 0) showDetail(st.rows[i]); else $('#detail').close();
}

// ---------- 写真 ----------
let photoTarget = null;
const urls = new Map();
/** 写真をどこから取るか（カメラ／保存した写真）を選んでもらう */
function pickPhoto(target) {
  photoTarget = target;
  $('#photo-src').showModal();
}
for (const [btn, input, source] of [['#btn-src-camera', '#photo-input', 'camera'], ['#btn-src-library', '#photo-pick', 'library']]) {
  $(btn).onclick = () => {
    $('#photo-src').close();
    if (!photoTarget) return;
    photoTarget.source = source;
    const inp = $(input);
    inp.value = '';
    inp.click();
  };
}

/** 写真を表示する。detail=true なら撮り直し・削除の操作も出す */
async function fillPhoto(id, sel, detail) {
  const slot = document.querySelector(sel);
  if (!slot || !st.photoIds.has(id)) return;
  const blob = await photos.get(id);
  if (!blob || !document.contains(slot)) return;
  if (urls.has(id)) URL.revokeObjectURL(urls.get(id));
  const url = URL.createObjectURL(blob);
  urls.set(id, url);
  slot.innerHTML = `<button type="button" class="photo-btn" aria-label="写真を大きく見る"><img src="${url}" alt="ポストの写真"></button>
    <div class="photo-cap muted">タップで拡大${detail ? '　<button type="button" class="link" id="btn-photo-del">写真を削除</button>' : ''}</div>`;
  slot.querySelector('.photo-btn').onclick = () => openViewer(url);
  const del = slot.querySelector('#btn-photo-del');
  if (del) del.onclick = async () => { await removePhoto(id); slot.innerHTML = ''; render(); const bt = $('#btn-photo'); if (bt) bt.textContent = '写真を追加'; };
}

async function removePhoto(id) {
  await photos.remove(id);
  st.photoIds.delete(id);
}

function openViewer(url) {
  const img = $('#viewer-img');
  img.src = url;
  img.classList.remove('zoom');
  $('#btn-zoom').textContent = '拡大';
  $('#viewer').showModal();
}
$('#btn-zoom').onclick = () => {
  const z = $('#viewer-img').classList.toggle('zoom');
  $('#btn-zoom').textContent = z ? '全体を表示' : '拡大';
};

async function onPhotoFile(e) {
  const file = e.target.files?.[0];
  const target = photoTarget;
  photoTarget = null;
  if (!file || !target) return;
  setStatus('写真を保存しています…');
  let blob, gps;
  try {
    [gps, blob] = await Promise.all([gpsOf(file), shrink(file)]);
  } catch { setStatus('写真を読み込めませんでした。', true); return; }
  if (target.attach) {
    try { await photos.put(target.attach, blob); } catch { setStatus('写真を保存できませんでした。端末の空き容量を確認してください。', true); return; }
    st.photoIds.add(target.attach);
    setStatus('写真を保存しました。');
    afterChange(target.attach);
    return;
  }
  // 写真だけでポストを登録：場所は「写真の位置情報」→「現在地」→「地図をタップ」の順。
  // 保存した写真は別の場所で撮ったかもしれないので、位置情報がなければ地図で選んでもらう
  const pos = gps || (target.source === 'camera' ? st.me : null);
  if (pos) { await addPhotoBox(blob, pos.lat, pos.lon, gps ? '写真の位置情報' : '今いる場所'); return; }
  st.pendingPhoto = blob;
  setMode('photo');
  if (target.source === 'library') $('#add-hint-text').textContent = '写真に撮影場所の記録がありません。ポストの場所を地図でタップ';
}
$('#photo-input').onchange = onPhotoFile;
$('#photo-pick').onchange = onPhotoFile;

async function addPhotoBox(blob, lat, lon, where) {
  const id = `c${Date.now()}`;
  try { await photos.put(id, blob); } catch { setStatus('写真を保存できませんでした。端末の空き容量を確認してください。', true); return; }
  st.photoIds.add(id);
  custom.add({ id, lat, lon, tags: {} });
  setStatus(`写真でポストを登録しました（場所：${where}）。集荷時刻などは、あとで写真を見ながら入力できます。`);
  showOnMap(lat, lon);
  const i = st.rows.findIndex(x => x.box.id === id);
  if (i >= 0) showDetail(st.rows[i]);
}

// ---------- ポストの追加と位置直し ----------
function setMode(mode, moveId = null) {
  st.mode = mode;
  st.moveId = moveId;
  $('#add-hint').hidden = !mode;
  $('#add-hint-text').textContent = mode === 'move' ? '新しい位置を地図でタップ' : mode === 'photo' ? '写真のポストの場所を地図でタップ' : 'ポストの場所を地図でタップ';
  if (mode === 'photo') map.setZoom(Math.max(map.getZoom(), 17));
  $('#btn-add-here').hidden = !st.me;
  $('#btn-add-here').textContent = mode === 'move' ? '今いる場所に移す' : '今いる場所に追加';
  $('#btn-add-addr').hidden = mode !== 'add';
  $('#btn-add-photo').hidden = mode !== 'add';
  if (mode !== 'photo') st.pendingPhoto = null;
  map.getContainer().style.cursor = mode ? 'crosshair' : '';
}
const setAddMode = (on) => setMode(on ? 'add' : null);

map.on('click', (e) => {
  if (st.mode === 'add') startAdd(e.latlng.lat, e.latlng.lng);
  else if (st.mode === 'move') moveCustom(st.moveId, e.latlng.lat, e.latlng.lng);
  else if (st.mode === 'photo') placePendingPhoto(e.latlng.lat, e.latlng.lng, '地図で指定');
});
function placePendingPhoto(lat, lon, where) {
  const blob = st.pendingPhoto;
  setMode(null);
  if (blob) addPhotoBox(blob, lat, lon, where);
}
$('#btn-add-photo').onclick = () => { setMode(null); pickPhoto({ add: true }); };
$('#btn-add-here').onclick = () => {
  if (!st.me) { setStatus('現在地がわかりません。地図でポストの場所をタップしてください。', true); return; }
  if (st.mode === 'move') moveCustom(st.moveId, st.me.lat, st.me.lon);
  else if (st.mode === 'photo') placePendingPhoto(st.me.lat, st.me.lon, '今いる場所');
  else startAdd(st.me.lat, st.me.lon);
};
$('#btn-add-addr').onclick = () => startAdd(null, null);

/** 自分のポストを置き換える（位置や情報の更新） */
function replaceCustom(box) {
  custom.remove(box.id);
  custom.add(box);
}

/** 保存したポストが見える位置へ地図を動かす。遠ければ、そこを起点に探し直す */
function showOnMap(lat, lon) {
  if (!st.origin || distM(st.origin, { lat, lon }) > 2000) setOrigin({ lat, lon }, false);
  map.setView([lat, lon], Math.max(map.getZoom(), 16));
  render();
}

function moveCustom(id, lat, lon) {
  setMode(null);
  const b = custom.all().find(x => x.id === id);
  if (!b) return;
  replaceCustom({ ...b, lat, lon });
  showOnMap(lat, lon);
  setStatus('ポストの位置を直しました。');
}

function startAdd(lat, lon) {
  setMode(null);
  const box = { id: `c${Date.now()}`, lat, lon, tags: {} };
  const r = { box: { ...box, mine: true }, d: st.origin && lat != null ? distM(st.origin, box) : 0, walk: 0, parsed: null, note: '' };
  $('#detail-body').innerHTML = `<h2>ポストを追加</h2>${lat == null ? '<p class="muted">所在地を入力して「地図に反映」を押すと、その場所にポストを置きます。</p>' : ''}<div id="edit-area"></div>`;
  editForm(r, (ct, fd, pos) => {
    const p = pos || (lat != null ? { lat, lon } : null);
    if (!p) return '所在地を入力して「地図に反映」を押し、場所を決めてください。';
    custom.add({ ...box, lat: p.lat, lon: p.lon, tags: { ...(ct ? { collection_times: ct } : {}), ...(fd.name ? { name: fd.name } : {}) } });
    overrides.set(box.id, extra(fd));
    $('#detail').close();
    showOnMap(p.lat, p.lon);
    return null;
  });
  $('#detail').showModal();
}

// ---------- 操作 ----------
$('#btn-locate').onclick = locate;
$('#btn-here').onclick = () => {
  const c = map.getCenter();
  setOrigin({ lat: c.lat, lon: c.lng }, false);
  render();
  load();
};
$('#btn-add').onclick = () => setAddMode(true);
$('#btn-add-cancel').onclick = () => setAddMode(false);
$('#btn-refresh').onclick = () => load(true);
$('#btn-about').onclick = () => { renderOsmAbout(); renderDataDate(); $('#about').showModal(); };
async function renderDataDate() {
  const m = await loadMeta(), el = $('#data-date');
  const t = m && (m.osm || m.built);
  el.hidden = !t;
  if (t) { const d = new Date(t); el.textContent = `ポストのデータ：${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日時点の OpenStreetMap（全国 ${m.count.toLocaleString()} 件）。データは ODbL で提供しています。`; }
}
function renderOsmAbout() {
  const el = $('#osm-about');
  if (!osm.ready()) { el.hidden = true; return; }
  el.hidden = false;
  const me = osm.session(), sv = osm.server();
  el.querySelector('p').innerHTML = me
    ? `${esc(sv.label)}に <b>${esc(me.user)}</b> さんとしてログインしています。`
    : `${esc(sv.label)}にはログインしていません。ポストの画面の「みんなに公開」から、ログインできます。`;
  const out = el.querySelector('#btn-osm-logout');
  out.hidden = !me;
  out.onclick = () => { osm.logout(); renderOsmAbout(); };
}

// ---------- 別のスマホにデータを移す ----------
const toDataURL = (blob) => new Promise((ok, ng) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => ng(r.error); r.readAsDataURL(blob); });
const backupMsg = (t) => { $('#backup-msg').textContent = t; };
$('#btn-export').onclick = async () => {
  try {
    const pics = {};
    for (const id of await photos.ids()) { const b = await photos.get(id); if (b) pics[id] = await toDataURL(b); }
    const data = makeBackup({ custom: custom.all(), ovr: overrides.all(), hidden: [...hidden.all()], photos: pics });
    const d = new Date(), name = `maniau-post-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
    const file = new File([JSON.stringify(data)], name, { type: 'application/json' });
    const msg = `ポスト${data.custom.length}件・直した情報${Object.keys(data.ovr).length}件・写真${Object.keys(pics).length}枚`;
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'まにあうポスト バックアップ' }); backupMsg(`${msg}を書き出しました。`); }
      catch (e) { if (e.name !== 'AbortError') throw e; }
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    backupMsg(`${msg}を「${name}」に保存しました。`);
  } catch (e) { backupMsg('書き出せませんでした：' + (e.message || e)); }
};
$('#btn-import').onclick = () => $('#import-input').click();
$('#import-input').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    const m = mergeBackup({ custom: custom.all(), ovr: overrides.all(), hidden: [...hidden.all()] }, await f.text().then(JSON.parse).catch(() => null));
    for (const [id, url] of Object.entries(m.photos)) { await photos.put(id, await (await fetch(url)).blob()); st.photoIds.add(id); }
    custom.replaceAll(m.custom); overrides.replaceAll(m.ovr); hidden.replaceAll(m.hidden);
    backupMsg(`ポスト${m.count.boxes}件・直した情報${m.count.edits}件・写真${m.count.photos}枚を読み込みました。`);
    render();
    const last = m.count.boxes && m.custom.at(-1); // 読み込んだポストの1つを地図に出す
    if (last) setTimeout(() => { $('#about').close(); showOnMap(last.lat, last.lon); }, 1200);
  } catch (err) { backupMsg('読み込めませんでした：' + (err.message || err)); }
};
$('#speed').value = String(st.cfg.speed);
$('#speed').onchange = (e) => { st.cfg.speed = Number(e.target.value); settings.set({ speed: st.cfg.speed }); render(); };
$('#only-today').checked = st.cfg.onlyToday;
$('#only-today').onchange = (e) => { st.cfg.onlyToday = e.target.checked; settings.set({ onlyToday: st.cfg.onlyToday }); render(); };
for (const btn of document.querySelectorAll('[data-sort]')) {
  btn.setAttribute('aria-pressed', String(btn.dataset.sort === st.cfg.sort));
  btn.onclick = () => {
    st.cfg.sort = btn.dataset.sort; settings.set({ sort: st.cfg.sort });
    document.querySelectorAll('[data-sort]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
    render();
  };
}
$('#list').addEventListener('click', (e) => { const li = e.target.closest('.item'); if (li) openDetail(Number(li.dataset.i)); });
$('#list').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { const li = e.target.closest('.item'); if (li) { e.preventDefault(); openDetail(Number(li.dataset.i)); } } });
for (const d of document.querySelectorAll('dialog')) d.addEventListener('click', (e) => { if (e.target === d) d.close(); });

function tick() {
  const n = new Date();
  $('#clock').textContent = hm(n);
  render();
}
setInterval(tick, 30000);

// ---------- 起動 ----------
setOrigin({ lat: startView.lat, lon: startView.lon }, false);
$('#clock').textContent = hm(new Date());
photos.ids().then(ids => { st.photoIds = ids; render(); });
load();
resumeLogin();
locate();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
