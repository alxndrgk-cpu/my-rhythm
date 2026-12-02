const VERSION = __RHYTHM_VERSION__;
const PREFIX = 'my-rhythm:' + self.registration.scope + ':';
const CACHE = PREFIX + 'v2-' + VERSION;
const scoped = path => new URL(path, self.registration.scope).href;
const ENTRY = scoped(__RHYTHM_ENTRY__);
const SHELL = __RHYTHM_SHELL__.map(scoped);
const REQUIRED = __RHYTHM_REQUIRED__.map(scoped);
const HOME = scoped('./');
const INDEX = scoped('./index.html');
const cached = (cache, url) => cache.match(url, { ignoreVary: true });
let warming;

async function asset(cache, url) {
  let response = await cached(cache, url);
  if (response) return response;
  if (url.startsWith(scoped('./assets/'))) response = await caches.match(url, { ignoreVary: true });
  response ??= await fetch(url);
  if (response.ok) await cache.put(url, response.clone());
  return response;
}

self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  const documentUrl = new URL(INDEX);
  documentUrl.searchParams.set('revision', VERSION);
  const [html, ...resources] = await Promise.all([
    fetch(documentUrl.href, { cache: 'no-store' }), ...REQUIRED.map(url => asset(cache, url))
  ]);
  if (!html.ok || resources.some(resource => !resource.ok)) throw new Error('PWA shell unavailable');
  const markup = await html.clone().text();
  if (REQUIRED.some(url => !markup.includes('"' + new URL(url).pathname + '"'))) throw new Error('PWA shell revision mismatch');
  await Promise.all([cache.put(INDEX, html.clone()), cache.put(HOME, html)]);
  await self.skipWaiting();
})()));

self.addEventListener('activate', event => event.waitUntil((async () => {
  const previous = (await caches.keys()).filter(key => key.startsWith(PREFIX) && key !== CACHE);
  const legacy = previous.some(key => !key.startsWith(PREFIX + 'v2-')) && !previous.some(key => key.startsWith(PREFIX + 'v2-'));
  for (const key of previous.slice(0, -1)) await caches.delete(key);
  await self.clients.claim();
  if (!legacy) return;

  // The legacy Settings page cannot react to controllerchange itself.
  for (const client of await self.clients.matchAll({ type: 'window' })) {
    const url = new URL(client.url);
    if (client.visibilityState !== 'visible' || !url.href.startsWith(HOME) || (url.hash && url.hash !== '#settings')) continue;
    if (url.search) continue;
    url.searchParams.set('pwa-update', VERSION);
    void client.navigate(url.href).catch(() => {});
  }
})()));

async function navigate(request) {
  const cache = await caches.open(CACHE);
  const fallback = await cached(cache, INDEX);
  if (!fallback) return fetch(request);
  if (new URL(request.url).searchParams.get('pwa-update') === VERSION) return fallback;
  if (self.navigator.onLine === false) return fallback;
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 2500);
  try {
    const response = await fetch(request, { cache: 'no-cache', signal: abort.signal });
    return response.ok ? response : fallback;
  } catch {
    return fallback;
  } finally {
    clearTimeout(timeout);
  }
}

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET' || !event.request.url.startsWith(HOME)) return;
  if (event.request.mode === 'navigate') {
    event.respondWith(navigate(event.request));
  } else if (SHELL.includes(event.request.url) || event.request.url.startsWith(scoped('./assets/'))) {
    event.respondWith(caches.open(CACHE).then(cache => {
      if (SHELL.includes(event.request.url)) return asset(cache, event.request.url);
      // Keep old chunks available to documents that have not switched versions yet.
      return caches.match(event.request, { ignoreVary: true }).then(saved => saved || fetch(event.request));
    }));
  }
});

self.addEventListener('message', event => {
  if (event.data?.type !== 'rhythm-pwa-check') return;
  event.source?.postMessage({ type: 'rhythm-pwa-version', version: VERSION, matches: event.data.entry === ENTRY });
  if (self.navigator.onLine !== false) {
    warming ??= caches.open(CACHE).then(cache => Promise.allSettled(SHELL.map(url => asset(cache, url))))
      .finally(() => { warming = undefined; });
    event.waitUntil(warming);
  }
});

self.addEventListener('push', event => {
  let data;
  try { data = event.data?.json() || {}; } catch { data = {}; }
  event.waitUntil(self.registration.showNotification(data.title || 'Мой ритм', {
    body: data.body || '', tag: data.tag || 'rhythm', icon: scoped('./icons/icon-192.png'), data: { date: data.date }
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL('./', self.registration.scope);
  const date = event.notification.data?.date;
  if (date) url.hash = 'calendar/' + date;
  event.waitUntil((async () => {
    const client = (await self.clients.matchAll({type: 'window', includeUncontrolled: true})).find(c => c.url.startsWith(self.registration.scope));
    if (!client) return self.clients.openWindow(url.href);
    await client.navigate(url.href);
    return client.focus();
  })());
});
