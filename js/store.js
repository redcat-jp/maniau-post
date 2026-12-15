// この端末だけに保存するデータ（localStorage）。使えない環境でも落ちないようにする。
const P = 'mp:';

function read(k, fallback) {
  try { const v = localStorage.getItem(P + k); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
function write(k, v) {
  try { localStorage.setItem(P + k, JSON.stringify(v)); return true; } catch { return false; }
}

export const settings = {
  get: () => ({ speed: 80, sort: 'dist', onlyToday: false, view: null, mapStyle: 'simple', ...read('settings', {}) }),
  set: (patch) => write('settings', { ...settings.get(), ...patch }),
};

// 自分で直した集荷時刻・メモ: { [id]: { ct, note, t } }
export const overrides = {
  all: () => read('ovr', {}),
  get: (id) => read('ovr', {})[id] || null,
  set: (id, v) => { const o = read('ovr', {}); o[id] = { ...v, t: Date.now() }; write('ovr', o); },
  remove: (id) => { const o = read('ovr', {}); delete o[id]; write('ovr', o); },
  replaceAll: (o) => write('ovr', o),
};

// 自分で追加したポスト: [{ id, lat, lon, tags }]
export const custom = {
  all: () => read('custom', []),
  add: (box) => { const a = read('custom', []); a.push(box); write('custom', a); },
  remove: (id) => write('custom', read('custom', []).filter(b => b.id !== id)),
  replaceAll: (a) => write('custom', a),
};

// 「もうない」と報告したポスト
export const hidden = {
  all: () => new Set(read('hidden', [])),
  toggle: (id) => { const s = hidden.all(); s.has(id) ? s.delete(id) : s.add(id); write('hidden', [...s]); },
  replaceAll: (a) => write('hidden', a),
};

// Overpass の結果を区画ごとにキャッシュ
const CELL_TTL = 3 * 24 * 3600 * 1000;
export const cells = {
  get: (id) => { const c = read('cell2:' + id, null); return c && Date.now() - c.t < CELL_TTL ? c.els : null; },
  set: (id, els) => {
    if (!write('cell2:' + id, { t: Date.now(), els })) {
      // 容量が足りなければ古い区画を消してもう一度
      try {
        const ks = Object.keys(localStorage).filter(k => k.startsWith(P + 'cell2:'));
        ks.map(k => [k, JSON.parse(localStorage.getItem(k)).t]).sort((a, b) => a[1] - b[1])
          .slice(0, Math.ceil(ks.length / 2)).forEach(([k]) => localStorage.removeItem(k));
      } catch { /* 何もしない */ }
      write('cell2:' + id, { t: Date.now(), els });
    }
  },
  drop: (id) => { try { localStorage.removeItem(P + 'cell2:' + id); } catch { /* 何もしない */ } },
};

// 古い形式のキャッシュ（mp:cell:）を片付ける
try { Object.keys(localStorage).filter(k => k.startsWith(P + 'cell:')).forEach(k => localStorage.removeItem(k)); } catch { /* 何もしない */ }
