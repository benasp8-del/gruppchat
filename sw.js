const scope = new URL(self.registration.scope);
const fallback = new URL('offline.html', scope).href;
const prefix = 'gruppchat-offline:' + scope.pathname + ':';
const cacheName = prefix + '2.3';

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const response = await fetch(fallback, { cache: 'reload', credentials: 'omit', redirect: 'error' });
    if (!response.ok || response.url !== fallback || !response.headers.get('Content-Type')?.includes('text/html')) {
      throw new Error('Offline page unavailable');
    }
    await (await caches.open(cacheName)).put(fallback, response);
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'activate-update') event.waitUntil(self.skipWaiting());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;
  const url = new URL(request.url);
  if (url.origin !== scope.origin || ![scope.pathname, scope.pathname + 'index.html'].includes(url.pathname)) return;
  event.respondWith((async () => {
    try {
      return await fetch(request, { cache: 'no-store' });
    } catch {
      return (await caches.open(cacheName)).match(fallback).then(response => response || Response.error());
    }
  })());
});
