// 集荷時刻（OSM collection_times）の解析と、次の集荷の計算。
// 対応している書式の例:
//   "Mo-Fr 09:00,15:00; Sa 10:00; Su,PH 11:00"
//   "Mo-Su 10:00"   "10:00,16:00"（毎日）   "Sa,Su off"
// opening_hours の規則どおり、後ろのルールが同じ曜日の前のルールを上書きします。

const DAY = { Su: 0, Mo: 1, Tu: 2, We: 3, Th: 4, Fr: 5, Sa: 6 };
const ORDER = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

// ---------- 日本の祝日 ----------
// 春分・秋分は 1980〜2099 年の近似式。振替休日と国民の休日にも対応。
const holidayCache = new Map();

function nthMonday(y, m, n) {
  const first = new Date(y, m - 1, 1).getDay();
  return 1 + ((8 - first) % 7) + (n - 1) * 7;
}

function baseHolidays(y) {
  const k = Math.floor((y - 1980) / 4);
  const spring = Math.floor(20.8431 + 0.242194 * (y - 1980) - k);
  const autumn = Math.floor(23.2488 + 0.242194 * (y - 1980) - k);
  return [
    [1, 1], [1, nthMonday(y, 1, 2)], [2, 11], [2, 23], [3, spring],
    [4, 29], [5, 3], [5, 4], [5, 5], [7, nthMonday(y, 7, 3)], [8, 11],
    [9, nthMonday(y, 9, 3)], [9, autumn], [10, nthMonday(y, 10, 2)],
    [11, 3], [11, 23],
  ];
}

function holidaysOf(y) {
  if (holidayCache.has(y)) return holidayCache.get(y);
  const set = new Set(baseHolidays(y).map(([m, d]) => key(new Date(y, m - 1, d))));
  // 振替休日：祝日が日曜なら、その後の最初の平日（祝日でない日）
  for (const k of [...set]) {
    const d = fromKey(k);
    if (d.getDay() === 0) {
      const s = new Date(d);
      do s.setDate(s.getDate() + 1); while (set.has(key(s)));
      set.add(key(s));
    }
  }
  // 国民の休日：祝日に挟まれた平日
  for (const k of [...set]) {
    const mid = fromKey(k); mid.setDate(mid.getDate() + 1);
    const next = new Date(mid); next.setDate(next.getDate() + 1);
    if (!set.has(key(mid)) && set.has(key(next)) && mid.getDay() !== 0) set.add(key(mid));
  }
  holidayCache.set(y, set);
  return set;
}

function key(d) { return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; }
function fromKey(k) { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); }

export function isHoliday(date) { return holidaysOf(date.getFullYear()).has(key(date)); }

// ---------- 解析 ----------
function parseTime(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t.trim());
  if (!m) return null;
  const v = Number(m[1]) * 60 + Number(m[2]);
  return v <= 24 * 60 ? v : null;
}

function parseDays(sel) {
  const days = new Set();
  let ph = false;
  for (const part of sel.split(',')) {
    const p = part.trim();
    if (p === 'PH') { ph = true; continue; }
    if (p === 'SH') continue; // 学校休暇は無視
    const r = /^(Mo|Tu|We|Th|Fr|Sa|Su)(?:-(Mo|Tu|We|Th|Fr|Sa|Su))?$/.exec(p);
    if (!r) return null;
    const a = ORDER.indexOf(r[1]);
    const b = r[2] ? ORDER.indexOf(r[2]) : a;
    for (let i = a; ; i = (i + 1) % 7) { days.add(DAY[ORDER[i]]); if (i === b) break; }
  }
  return { days, ph };
}

/**
 * collection_times の文字列を解析する。
 * 返り値: { rules: [{days:Set<0-6>, ph:boolean, times:number[]}], partial:boolean } または null
 */
export function parseCollectionTimes(str) {
  if (!str || typeof str !== 'string') return null;
  const rules = [];
  let partial = false;
  for (const raw of str.split(/;|\|\|/)) {
    const rule = raw.trim();
    if (!rule) continue;
    // 先頭の時刻の位置で曜日指定と時刻に分ける
    const m = /^(.*?)\s*((?:\d{1,2}:\d{2}(?:-\d{1,2}:\d{2})?\s*,?\s*)+|off|closed)$/i.exec(rule);
    if (!m) { partial = true; continue; }
    const sel = m[1].trim();
    let days;
    if (!sel || sel === '24/7') days = { days: new Set([0, 1, 2, 3, 4, 5, 6]), ph: false };
    else days = parseDays(sel);
    if (!days) { partial = true; continue; }
    let times = [];
    if (!/^(off|closed)$/i.test(m[2])) {
      times = m[2].split(',').map(s => parseTime(s.split('-')[0])).filter(v => v !== null);
      times.sort((a, b) => a - b);
    }
    rules.push({ ...days, times });
  }
  if (!rules.length) return null;
  return { rules, partial };
}

/** その日の集荷時刻（分）。uncertain=true は祝日の扱いを推測したとき */
export function timesOn(parsed, date) {
  if (!parsed) return { times: [], uncertain: true, known: false };
  const hol = isHoliday(date);
  const dow = date.getDay();
  let times = null;
  let hasPH = false;
  for (const r of parsed.rules) {
    if (r.ph) hasPH = true;
    if (r.days.has(dow) || (hol && r.ph)) times = r.times;
  }
  let uncertain = false;
  if (hol && !hasPH) {
    // 祝日の指定がない場合、日本のポストは「日曜・休日」と同じ扱いが多いので日曜の時刻を使う
    let sun = null;
    for (const r of parsed.rules) if (r.days.has(0)) sun = r.times;
    if (sun) times = sun;
    uncertain = true;
  }
  return { times: times || [], uncertain, known: true };
}

/**
 * earliest（Date）以降で最初の集荷を探す（最大 8 日先まで）。
 * 返り値: { at: Date, uncertain } または null
 */
export function nextCollection(parsed, earliest) {
  if (!parsed) return null;
  const day = new Date(earliest.getFullYear(), earliest.getMonth(), earliest.getDate());
  const nowMin = earliest.getHours() * 60 + earliest.getMinutes() + earliest.getSeconds() / 60;
  for (let i = 0; i < 8; i++) {
    const { times, uncertain } = timesOn(parsed, day);
    for (const t of times) {
      if (i > 0 || t >= nowMin) {
        const at = new Date(day);
        at.setMinutes(t);
        return { at, uncertain };
      }
    }
    day.setDate(day.getDate() + 1);
  }
  return null;
}

/** 平日／土曜／日曜・祝日の 3 区分の表示用 */
export function weeklySummary(parsed) {
  if (!parsed) return null;
  const pick = (dow, ph) => {
    let t = null;
    for (const r of parsed.rules) if ((dow !== null && r.days.has(dow)) || (ph && r.ph)) t = r.times;
    return t;
  };
  const weekdaySets = [1, 2, 3, 4, 5].map(d => (pick(d, false) || []).join(','));
  const sameWeekday = weekdaySets.every(s => s === weekdaySets[0]);
  const sun = pick(0, false);
  const ph = parsed.rules.some(r => r.ph) ? pick(null, true) : null;
  return {
    weekday: sameWeekday ? pick(1, false) || [] : null,
    weekdayDetail: sameWeekday ? null : [1, 2, 3, 4, 5].map(d => pick(d, false) || []),
    saturday: pick(6, false) || [],
    sunday: sun || [],
    holiday: ph,
  };
}

export function fmt(min) {
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return `${h}:${String(m).padStart(2, '0')}`;
}

/** 平日・土曜・日祝の入力から collection_times を作る（自分で修正するとき用） */
export function buildCollectionTimes({ weekday, saturday, sunday }) {
  const norm = s => (s || '').replace(/[、，\s]+/g, ',').replace(/：/g, ':')
    .split(',').map(t => {
      const m = /^(\d{1,2}):?(\d{2})$/.exec(t.trim());
      return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
    }).filter(Boolean).join(',');
  const parts = [];
  const w = norm(weekday), sa = norm(saturday), su = norm(sunday);
  parts.push(`Mo-Fr ${w || 'off'}`);
  parts.push(`Sa ${sa || 'off'}`);
  parts.push(`Su,PH ${su || 'off'}`);
  return parts.join('; ');
}
