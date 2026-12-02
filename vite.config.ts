import { createHash } from 'node:crypto'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  return {
    base: env.VITE_BASE_PATH || '/',
    plugins: [react(), tailwind(), {
      name: 'my-rhythm-offline',
      apply: 'build',
      generateBundle(_, bundle) {
        const files = Object.keys(bundle).filter(name => !name.endsWith('.map'))
        const shell = ['./', ...new Set(['index.html', ...files, 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'].map(name => './' + name))]
        const version = createHash('sha256').update(JSON.stringify(shell)).digest('hex').slice(0, 12)
        this.emitFile({ type: 'asset', fileName: 'sw.js', source: `
const CACHE = 'my-rhythm:' + self.registration.scope + ':${version}';
const PREFIX = 'my-rhythm:' + self.registration.scope + ':';
const scoped = path => new URL(path, self.registration.scope).href;
const SHELL = ${JSON.stringify(shell)}.map(scoped);
self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  await cache.addAll(SHELL.map(url => new Request(url, { cache: 'reload' })));
  await self.skipWaiting();
})()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  const previous = (await caches.keys()).filter(key => key.startsWith(PREFIX) && key !== CACHE);
  for (const key of previous.slice(0, -1)) await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || !url.href.startsWith(self.registration.scope)) return;
  if (event.request.mode === 'navigate') {
    event.respondWith(caches.open(CACHE).then(cache => cache.match(scoped('./index.html'), { ignoreVary: true })).then(saved => saved || fetch(event.request)));
  } else {
    event.respondWith((async () => {
      const match = async key => (await caches.open(key)).match(url.href, { ignoreVary: true });
      const current = await match(CACHE);
      if (current) return current;
      if (url.href.startsWith(scoped('./assets/'))) {
        const previous = (await caches.keys()).find(key => key.startsWith(PREFIX) && key !== CACHE);
        const saved = previous && await match(previous);
        if (saved) return saved;
      }
      return fetch(event.request);
    })());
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
` })
      },
    }],
    server: { strictPort: true },
  }
})
