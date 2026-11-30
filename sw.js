// LifeFlow service worker: offline cache + push reminders (with medicine action buttons).
// Works under any base path (GitHub Pages: https://USER.github.io/REPO/).
const CACHE = 'lifeflow-v2';
const SCOPE = self.registration.scope;
const abs = p => new URL(p, SCOPE).href;
const CORE = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './favicon.svg'];
const CDN = ['https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.js'];
const SB_URL = 'https://lipvafdulpvnlcejivml.supabase.co';
const SB_KEY = 'sb_publishable_0M4vvaOqFoS6N-tO40AdEQ_iqeuUbp4';
const SNOOZE_MIN = 10;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.all([
    ...CORE.map(p => c.add(abs(p)).catch(() => {})),
    ...CDN.map(u => c.add(new Request(u, { mode: 'cors' })).catch(() => {}))
  ])));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const timeout = ms => new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms));

self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const url = new URL(r.url);

  // Supabase JS library from the CDN: cache-first so the app can start offline.
  if (CDN.includes(r.url)) {
    e.respondWith(caches.match(r.url).then(m => m || fetch(r).then(res => {
      if (res && (res.ok || res.type === 'opaque')) { const cp = res.clone(); caches.open(CACHE).then(c => c.put(r.url, cp)); }
      return res;
    })));
    return;
  }
  // Everything else cross-origin (Supabase API etc.) is never cached.
  if (url.origin !== self.location.origin) return;

  const net = fetch(r, r.mode === 'navigate' ? { cache: 'no-cache' } : undefined).then(res => {
    if (res && res.ok) { const cp = res.clone(); caches.open(CACHE).then(c => c.put(r, cp)); }
    return res;
  });
  e.waitUntil(net.catch(() => {}));
  // Network first (so updates show up), but fall back to the cache when offline or very slow.
  e.respondWith(
    Promise.race([net, timeout(r.mode === 'navigate' ? 4000 : 8000)])
      .catch(() => caches.match(r, { ignoreSearch: true })
        .then(m => m || (r.mode === 'navigate' ? caches.match(abs('./index.html')) : undefined)))
      .then(res => res || Response.error())
  );
});

// ---------- push ----------
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { body: e.data ? e.data.text() : '' }; }
  const title = d.title || 'LifeFlow';
  // Medicine reminders are tagged "med|<medicineId>|<date>" by the app.
  const m = /^med\|(.+)\|(\d{4}-\d{2}-\d{2})$/.exec(d.tag || '');
  const opts = {
    body: d.body || '',
    tag: d.tag || undefined,
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    data: { url: d.url || '', title, body: d.body || '', tag: d.tag || '', med: m ? { id: m[1], date: m[2] } : null },
    renotify: !!d.tag
  };
  if (m) opts.actions = [
    { action: 'taken', title: '✅ নিয়েছি' },
    { action: 'later', title: '⏰ ' + SNOOZE_MIN + ' মিনিট পরে' }
  ];
  e.waitUntil(self.registration.showNotification(title, opts));
});

function queueAction(item) {
  return new Promise(res => {
    const q = indexedDB.open('lf-sw', 1);
    q.onupgradeneeded = () => q.result.createObjectStore('pending', { autoIncrement: true });
    q.onerror = () => res();
    q.onsuccess = () => {
      const db = q.result, tx = db.transaction('pending', 'readwrite');
      tx.objectStore('pending').add(item);
      tx.oncomplete = () => { db.close(); res(); };
      tx.onerror = () => res();
    };
  });
}

async function snooze(data) {
  const sub = await self.registration.pushManager.getSubscription();
  let ok = false;
  if (sub) {
    try { // needs supabase-snooze.sql; otherwise falls back below
      const r = await fetch(SB_URL + '/rest/v1/rpc/snooze_push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SB_KEY },
        body: JSON.stringify({ p_endpoint: sub.endpoint, p_rid: 'snz' + data.med.id + Date.now(), p_title: data.title, p_body: data.body, p_tag: data.tag, p_minutes: SNOOZE_MIN })
      });
      ok = r.ok;
    } catch (_) {}
  }
  if (!ok) { // best effort: the browser may stop the worker before this fires
    await new Promise(r => setTimeout(r, SNOOZE_MIN * 60000));
    await self.registration.showNotification(data.title, {
      body: data.body, tag: data.tag, icon: 'icon-192.png', badge: 'icon-192.png', renotify: true, data,
      actions: [{ action: 'taken', title: '✅ নিয়েছি' }, { action: 'later', title: '⏰ ' + SNOOZE_MIN + ' মিনিট পরে' }]
    });
  }
}

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const data = e.notification.data || {};
  if (data.med && e.action === 'taken') {
    e.waitUntil(queueAction({ type: 'taken', medId: data.med.id, date: data.med.date, ts: Date.now() })
      .then(() => self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
      .then(list => list.forEach(c => c.postMessage({ t: 'lf-pending' }))));
    return;
  }
  if (data.med && e.action === 'later') { e.waitUntil(snooze(data)); return; }
  // Plain tap: open/focus the app (only ever inside this site's own scope).
  let url = SCOPE;
  try { const u = new URL(data.url || '', SCOPE); if (u.href.startsWith(SCOPE)) url = u.href; } catch (_) {}
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      for (const c of list) if (c.url.startsWith(SCOPE) && 'focus' in c) return c.focus();
      return self.clients.openWindow(url);
    })
  );
});
