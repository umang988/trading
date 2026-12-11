// Service worker: makes the app installable and usable offline, and shows
// alert notifications pushed by the server (even when the app is closed).
// Network-first for everything (fresh code and prices), falling back to the
// last cached copy when offline.
const CACHE = 'trading-insight-v3';
const SHELL = [
  '/', '/index.html', '/css/app.css', '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png',
  '/js/app.js', '/js/api.js', '/js/format.js', '/js/watchlists.js', '/js/worker.js', '/js/analysis-client.js',
  '/js/ui/chart.js', '/js/ui/panels.js', '/js/ui/scanner.js', '/js/ui/ticker.js', '/js/ui/ticket.js', '/js/ui/portfolio.js',
  '/js/ui/alerts.js', '/js/ui/symbol-search.js',
  '/js/trade-api.js', '/js/shared/india.js', '/js/shared/charges.js',
  '/js/analysis/engine.js', '/js/analysis/indicators.js', '/js/analysis/patterns.js', '/js/analysis/model.js',
  '/js/analysis/signals.js', '/js/analysis/backtest.js',
  '/vendor/lightweight-charts.mjs',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  // Account data, broker login and alerts must always be live, never a cached copy.
  if (url.pathname.startsWith('/api/trade/') || url.pathname.startsWith('/api/broker/') || url.pathname.startsWith('/api/alerts')) return;
  e.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
      }
      return res;
    } catch (err) {
      const hit = await caches.match(req, { ignoreSearch: !url.pathname.startsWith('/api/') });
      if (hit) return hit;
      if (req.mode === 'navigate') return caches.match('/index.html');
      throw err;
    }
  })());
});

// ---------------------------------------------------------------------------
// Alert notifications
// ---------------------------------------------------------------------------
self.addEventListener('push', (e) => {
  let d = {};
  try {
    d = e.data ? e.data.json() : {};
  } catch {
    d = { body: e.data ? e.data.text() : '' };
  }
  const url = typeof d.url === 'string' && d.url.startsWith('/') ? d.url : '/#/alerts';
  e.waitUntil(self.registration.showNotification(d.title || 'Trading Insight alert', {
    body: d.body || '',
    tag: d.tag || undefined,
    renotify: Boolean(d.tag),
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { url },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/#/alerts';
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find((w) => new URL(w.url).origin === self.location.origin);
    if (win) {
      await win.focus();
      win.postMessage({ type: 'open', url });
      return;
    }
    await self.clients.openWindow(url);
  })());
});
