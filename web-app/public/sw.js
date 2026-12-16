'use strict';

const CACHE_NAME = 'mbappe-ping-v2';
const ASSETS_TO_CACHE = [
  './',
  'index.html',
  'styles.css',
  'app.js',
  'manifest.json',
  'assets/mbappe.jpg',
  'assets/icon-192.png',
  'assets/icon-512.png',
  'assets/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS_TO_CACHE))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.pathname.startsWith('/api/')) {
    return; // Never cache live API / SSE calls
  }
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).catch(() => caches.match('/index.html'));
    })
  );
});

self.addEventListener('push', (event) => {
  let data = {
    title: 'Mbappé Alert! ⚽🚨',
    body: 'Tap to open the full-screen image!',
    senderName: 'Your Friend',
    ts: Date.now()
  };

  if (event.data) {
    try {
      data = { ...data, ...event.data.json() };
    } catch {
      data.body = event.data.text() || data.body;
    }
  }

  event.waitUntil(
    (async () => {
      // Also notify any open app window immediately
      const windowClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true
      });
      for (const client of windowClients) {
        client.postMessage({
          type: 'SHOW_MBAPPE',
          senderName: data.senderName,
          ts: data.ts
        });
      }

      // Show high-priority system banner notification (works on iPhone & Android even when app is closed)
      await self.registration.showNotification(data.title, {
        body: data.body,
        icon: '/assets/icon-192.png',
        badge: '/assets/icon-192.png',
        image: '/assets/mbappe.jpg',
        vibrate: [250, 80, 250, 80, 350],
        tag: 'mbappe-ping',
        renotify: true,
        requireInteraction: true,
        data: {
          senderName: data.senderName,
          ts: data.ts,
          url: `/?popup=1&from=${encodeURIComponent(data.senderName || 'Friend')}`
        }
      });
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const notifData = event.notification.data || {};
  const targetUrl = notifData.url || '/?popup=1';

  event.waitUntil(
    (async () => {
      const windowClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true
      });

      for (const client of windowClients) {
        if ('focus' in client) {
          await client.focus();
          client.postMessage({
            type: 'SHOW_MBAPPE',
            senderName: notifData.senderName || 'Your Friend',
            ts: notifData.ts || Date.now()
          });
          return;
        }
      }

      if (self.clients.openWindow) {
        await self.clients.openWindow(targetUrl);
      }
    })()
  );
});
