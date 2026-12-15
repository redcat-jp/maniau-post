// アプリ本体をキャッシュして、電波が弱くても開けるようにする。
// ファイルを変えたら VERSION を上げる。
const VERSION = 'v13';
const SHELL = [
  './', 'index.html', 'css/style.css', 'js/app.js', 'js/schedule.js', 'js/data.js', 'js/store.js', 'js/geocode.js', 'js/photos.js',
  'js/backup.js',
  'js/plate.js',
  'js/osm.js',
  'js/notes.js',
  'vendor/leaflet.js', 'vendor/leaflet.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION && k !== 'data').map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // 地図やデータはそのまま通信
  // ポストのデータ（data/）は「ネット優先、だめならキャッシュ」。アプリの版が変わっても残す
  if (url.pathname.includes('/data/')) {
    e.respondWith(fetch(e.request).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open('data').then(c => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.open('data').then(c => c.match(e.request, { ignoreSearch: true })).then(r => r || Response.error())));
    return;
  }
  // 本体は「ネット優先、だめならキャッシュ」：更新がすぐ反映され、圏外でも開ける
  e.respondWith(
    fetch(e.request).then(res => {
      const copy = res.clone();
      caches.open(VERSION).then(c => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request).then(r => r || caches.match('index.html')))
  );
});
