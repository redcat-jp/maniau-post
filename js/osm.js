// OpenStreetMap（OSM）へのログインと書き込み。
// ログインは OAuth 2.0（PKCE）。合い鍵（トークン）はこの端末の中だけに保存する。
// clientId は秘密の値ではない（アプリを見分けるための番号）。

export const SERVERS = {
  dev: {
    label: '練習用サーバー',
    api: 'https://master.apis.dev.openstreetmap.org',
    web: 'https://master.apis.dev.openstreetmap.org',
    clientId: '', // 練習用サーバーに登録したアプリの Client ID
  },
  prod: {
    label: 'OpenStreetMap',
    api: 'https://api.openstreetmap.org',
    web: 'https://www.openstreetmap.org',
    clientId: '', // 本番に登録したアプリの Client ID（本番に切り替えるときに入れる）
  },
};

/** 今使うサーバー。本番に切り替えるまでは練習用。 */
export const SERVER = 'dev';
export const server = () => SERVERS[SERVER];
export const ready = () => !!server().clientId;

const K = 'mp:osm:';
const load = (k) => { try { return JSON.parse(localStorage.getItem(K + k)); } catch { return null; } };
const save = (k, v) => { try { v == null ? localStorage.removeItem(K + k) : localStorage.setItem(K + k, JSON.stringify(v)); } catch { /* 何もしない */ } };

export const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, '');

/** ログイン中なら { server, token, user } */
export function session() {
  const s = load('session');
  return s && s.server === SERVER ? s : null;
}
export function logout() { save('session', null); }

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));

/** OSM のログイン画面へ移る。戻ってきたら finishLogin() が続きを行う。after は戻ったあとにすること。 */
export async function login(after = null) {
  const s = server();
  const verifier = random(48), state = random(16);
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  save('pkce', { verifier, state, server: SERVER, after });
  const q = new URLSearchParams({
    response_type: 'code', client_id: s.clientId, redirect_uri: redirectUri(),
    scope: 'read_prefs write_api write_notes', state, code_challenge: challenge, code_challenge_method: 'S256',
  });
  location.assign(`${s.web}/oauth2/authorize?${q}`);
}

/**
 * ログイン画面から戻ってきたときの続き。URL に code が無ければ何もしない。
 * 戻り値: null（関係なし）／{ ok: true, user, after }／{ ok: false, error, after }
 */
export async function finishLogin() {
  const u = new URL(location.href);
  const code = u.searchParams.get('code'), state = u.searchParams.get('state'), err = u.searchParams.get('error');
  if (!code && !err) return null;
  const p = load('pkce');
  save('pkce', null);
  history.replaceState(null, '', redirectUri() + u.hash);
  if (err) return { ok: false, error: err === 'access_denied' ? 'ログインが取り消されました' : err, after: p?.after };
  if (!p || p.state !== state || p.server !== SERVER) return { ok: false, error: 'ログインをやり直してください（確認用の値が一致しません）', after: p?.after };
  try {
    const s = server();
    const res = await fetch(`${s.api}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri(), client_id: s.clientId, code_verifier: p.verifier }),
    });
    if (!res.ok) throw new Error(`ログインできませんでした（${res.status}）`);
    const { access_token: token } = await res.json();
    const me = await api('/api/0.6/user/details.json', { token });
    const user = (await me.json()).user?.display_name || '';
    save('session', { server: SERVER, token, user });
    return { ok: true, user, after: p.after };
  } catch (e) {
    return { ok: false, error: e.message, after: p.after };
  }
}

async function api(path, { method = 'GET', body, token = session()?.token } = {}) {
  if (!token) throw new Error('OpenStreetMap にログインしてください');
  const res = await fetch(server().api + path, {
    method, body,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'text/xml; charset=utf-8' } : {}) },
  });
  if (res.status === 401) { logout(); throw new Error('ログインの期限が切れました。もう一度ログインしてください'); }
  if (!res.ok) throw new Error(`OpenStreetMap への書き込みに失敗しました（${res.status} ${(await res.text()).slice(0, 120)}）`);
  return res;
}

const x = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const tagsXml = (tags) => Object.entries(tags).filter(([, v]) => v != null && v !== '').map(([k, v]) => `<tag k="${x(k)}" v="${x(v)}"/>`).join('');

/** 変更のまとまり（チェンジセット）を作って fn を実行し、必ず閉じる */
async function withChangeset(comment, fn) {
  const cs = `<osm><changeset>${tagsXml({ created_by: 'maniau-post', comment, source: 'survey', 'source:collection_times': 'survey' })}</changeset></osm>`;
  const id = (await (await api('/api/0.6/changeset/create', { method: 'PUT', body: cs })).text()).trim();
  try { return await fn(id); } finally { await api(`/api/0.6/changeset/${id}/close`, { method: 'PUT' }).catch(() => {}); }
}

/**
 * 公開する OSM のタグを作る。公開するのはポストそのものの情報だけ
 * （写真・連絡先・電話番号・郵便番号・所在地・メモは公開しない）。
 */
export function buildTags({ ct, ref, checked } = {}) {
  const t = { amenity: 'post_box', operator: '日本郵便' };
  if (ct) t.collection_times = ct;
  if (ref) t.ref = ref;
  if (ct && checked) t['check_date:collection_times'] = checked.replace(/\//g, '-').replace(/-(\d)(?=-|$)/g, '-0$1');
  return t;
}

/** 新しいポストを公開する。戻り値: { server, type: 'node', id, v } */
export async function publishNew(lat, lon, tags) {
  return withChangeset('郵便ポストを追加', async (cs) => {
    const body = `<osm><node changeset="${cs}" lat="${lat.toFixed(7)}" lon="${lon.toFixed(7)}">${tagsXml(tags)}</node></osm>`;
    const id = Number((await (await api('/api/0.6/node/create', { method: 'PUT', body })).text()).trim());
    return { server: SERVER, type: 'node', id, v: 1 };
  });
}

/**
 * 公開中のポストのタグを更新する（今のタグに set を重ねる。null のキーは消す）。
 * lat/lon を渡すと位置も直す。戻り値: 新しい版の番号
 */
export async function updateNode(id, set, pos = null) {
  const cur = (await (await api(`/api/0.6/node/${id}.json`)).json()).elements[0];
  const tags = { ...cur.tags };
  for (const [k, v] of Object.entries(set)) { if (v == null || v === '') delete tags[k]; else tags[k] = v; }
  const lat = pos?.lat ?? cur.lat, lon = pos?.lon ?? cur.lon;
  const f7 = (n) => Number(n).toFixed(7);
  const sameTags = Object.keys(tags).length === Object.keys(cur.tags || {}).length && Object.entries(tags).every(([k, v]) => cur.tags[k] === v);
  const same = sameTags && f7(lat) === f7(cur.lat) && f7(lon) === f7(cur.lon);
  if (same) return cur.version;
  return withChangeset('郵便ポストの集荷時刻などを更新', async (cs) => {
    const body = `<osm><node id="${id}" version="${cur.version}" changeset="${cs}" lat="${Number(lat).toFixed(7)}" lon="${Number(lon).toFixed(7)}">${tagsXml(tags)}</node></osm>`;
    return Number((await (await api(`/api/0.6/node/${id}`, { method: 'PUT', body })).text()).trim());
  });
}

export const nodeUrl = (id) => `${server().web}/node/${id}`;
export const signupUrl = () => `${server().web}/user/new`;
