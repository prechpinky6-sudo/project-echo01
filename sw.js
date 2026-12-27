const V = 'echo-v10';
const SHELL = ['./conversation.js', 'voiceclone.js', './', 'index.html', 'styles.css', 'app.js', 'remote-display.js', 'remote-client.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'multi-speech.js', 'customizer.js', 'customizer.css', 'charstudio.js', 'charstudio.css', 'rb-avatar.js', 'tpl-thumbs.jpg', 'echo-character.glb'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(c => Promise.all(SHELL.map(u => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.pathname.startsWith('/api/')) return;                 // never cache or intercept the API / live streams
  const same = u.origin === location.origin;
  if (!same && u.hostname !== 'cdn.jsdelivr.net') return;
  if (same && /\.glb$/.test(u.pathname)) { // the 5 MB character: cache first, so it is not downloaded on every launch (bump V above when you replace the file)
    e.respondWith(caches.open(V).then(async c => (await c.match(r)) || fetch(r).then(res => { if (res.ok) c.put(r, res.clone()); return res; })));
    return;
  }
  if (same) { // network-first so updates apply immediately; cache is the offline fallback
    e.respondWith(fetch(r).then(res => { if (res.ok) { const c = res.clone(); caches.open(V).then(x => x.put(r, c)); } return res; }).catch(async () => (await caches.match(r)) || (r.mode === 'navigate' ? caches.match('index.html') : Response.error())));
    return;
  }
  e.respondWith(caches.open(V).then(async c => { const hit = await c.match(r); if (hit) return hit; const res = await fetch(r); if (res.ok) c.put(r, res.clone()); return res; }));
});

// Push carries no data, so the lock screen shows only this generic text.
self.addEventListener('push', e => e.waitUntil(self.registration.showNotification('ECHO security alert', { body: 'Open ECHO Alerts to view it.' })));
self.addEventListener('notificationclick', e => { e.notification.close(); e.waitUntil(self.clients.openWindow('alerts.html')); });
