// ポストの写真。端末の中（IndexedDB）だけに保存し、外には送らない。
const DB = 'maniau-photos';
const STORE = 'photos';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); resolve(r?.result); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}

export const photos = {
  put: (id, blob) => tx('readwrite', s => s.put(blob, id)),
  get: (id) => tx('readonly', s => s.get(id)).catch(() => null),
  remove: (id) => tx('readwrite', s => s.delete(id)).catch(() => {}),
  ids: () => tx('readonly', s => s.getAllKeys()).then(a => new Set(a || [])).catch(() => new Set()),
};

/** 写真を長い辺 max px の JPEG に縮める（表示板の文字が読める大きさは残す） */
export async function shrink(file, max = 2000) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  return new Promise((resolve, reject) => c.toBlob(b => b ? resolve(b) : reject(new Error('画像を変換できませんでした')), 'image/jpeg', 0.85));
}

/**
 * JPEG の EXIF から撮影位置を読む。
 * 位置情報がない・読めないときは null（多くのスマホは、ブラウザに渡す写真から位置情報を消す）
 */
export async function gpsOf(file) {
  try {
    const buf = await file.slice(0, 256 * 1024).arrayBuffer();
    return parseGps(new DataView(buf));
  } catch { return null; }
}

export function parseGps(v) {
  if (v.getUint16(0) !== 0xFFD8) return null;
  let p = 2;
  while (p + 4 < v.byteLength) {
    const marker = v.getUint16(p), len = v.getUint16(p + 2);
    if (marker === 0xFFE1 && v.getUint32(p + 4) === 0x45786966) return tiffGps(v, p + 10); // "Exif"
    if ((marker & 0xFF00) !== 0xFF00) return null;
    p += 2 + len;
  }
  return null;
}

function tiffGps(v, t) {
  const le = v.getUint16(t) === 0x4949;
  const u16 = (o) => v.getUint16(t + o, le), u32 = (o) => v.getUint32(t + o, le);
  const entries = (ifd) => {
    const n = u16(ifd), out = {};
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12;
      out[u16(e)] = { type: u16(e + 2), count: u32(e + 4), off: e + 8 };
    }
    return out;
  };
  const ifd0 = entries(u32(4));
  if (!ifd0[0x8825]) return null;
  const g = entries(u32(ifd0[0x8825].off));
  const ref = (tag) => g[tag] ? String.fromCharCode(v.getUint8(t + g[tag].off)) : '';
  const dms = (tag) => {
    if (!g[tag] || g[tag].type !== 5 || g[tag].count < 3) return null;
    const o = u32(g[tag].off);
    const r = (k) => { const d = u32(o + k * 8 + 4); return d ? u32(o + k * 8) / d : 0; };
    return r(0) + r(1) / 60 + r(2) / 3600;
  };
  let lat = dms(2), lon = dms(4);
  if (lat == null || lon == null || (lat === 0 && lon === 0)) return null;
  if (ref(1) === 'S') lat = -lat;
  if (ref(3) === 'W') lon = -lon;
  return { lat, lon };
}
