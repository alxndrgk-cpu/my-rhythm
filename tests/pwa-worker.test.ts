import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const scope = 'https://example.test/my-rhythm/'
const version = 'abc123def456'
const entry = 'assets/index-next.js'
const css = 'assets/index-next.css'
const optional = 'assets/Progress-next.js'
const shell = ['./', './index.html', entry, css, optional]
const worker = readFileSync('scripts/pwa-worker.js', 'utf8')
  .replace('__RHYTHM_VERSION__', JSON.stringify(version))
  .replace('__RHYTHM_ENTRY__', JSON.stringify(entry))
  .replace('__RHYTHM_SHELL__', JSON.stringify(shell))
  .replace('__RHYTHM_REQUIRED__', JSON.stringify([entry, css]))
const html = `<script src="/my-rhythm/${entry}"></script><link href="/my-rhythm/${css}">`

function harness() {
  const hooks = new Map<string, (event: object) => void>()
  const stores = new Map<string, Map<string, Response>>()
  const key = (request: string | Request) => typeof request === 'string' ? request : request.url
  const legacyClient = { url: scope + '#settings', visibilityState: 'visible', navigate: vi.fn(async () => {}) }
  const workoutClient = { url: scope + '#calendar', visibilityState: 'visible', navigate: vi.fn() }
  const clients = { matchAll: async () => [legacyClient, workoutClient], claim: vi.fn(async () => {}) }
  const connectivity = { onLine: true }
  const skipWaiting = vi.fn(async () => {})
  const fetch = vi.fn(async (url: string | Request) => new Response(key(url).includes('index.html') ? html : 'Network content'))
  const showNotification = vi.fn(async () => {})
  const caches = {
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    match: async (url: string | Request) => [...stores.values()].map(cache => cache.get(key(url))).find(Boolean)?.clone(),
    open: async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map())
      const store = stores.get(name)!
      return {
        match: async (url: string | Request) => store.get(key(url))?.clone(),
        put: async (url: string, result: Response) => { store.set(url, result.clone()) },
      }
    },
  }
  const self = { registration: { scope, showNotification }, clients, skipWaiting, navigator: connectivity,
    addEventListener: (name: string, handler: (event: object) => void) => { hooks.set(name, handler) } }
  runInNewContext(worker, { self, caches, URL, AbortController, setTimeout, clearTimeout, fetch })

  const event = <T = void>(name: string, values: object = {}) => {
    let result: Promise<T> | undefined
    const hold = (pending: Promise<T>) => { result = pending }
    hooks.get(name)!({ ...values, waitUntil: hold, respondWith: hold })
    return result
  }
  const navigation = (suffix = '') => event<Response>('fetch', { request: { method: 'GET', mode: 'navigate', url: scope + suffix } })!
  return { caches, stores, legacyClient, workoutClient, clients, connectivity, fetch, skipWaiting, showNotification, event, navigation }
}

describe('Обновление PWA', () => {
  it('устанавливает согласованный HTML и основной модуль до фоновой загрузки ресурсов', async () => {
    const device = harness()
    await device.event('install')
    expect(device.skipWaiting).toHaveBeenCalledOnce()
    expect(device.fetch.mock.calls.map(([url]) => url)).not.toContain(scope + optional)
    const cache = device.stores.get(`my-rhythm:${scope}:v2-${version}`)
    expect(cache?.has(scope)).toBe(true)
    const reply = vi.fn()
    await device.event('message', { data: { type: 'rhythm-pwa-check', entry: scope + entry }, source: { postMessage: reply } })
    expect(reply).toHaveBeenCalledWith({ type: 'rhythm-pwa-version', version, matches: true })
    expect(cache?.has(scope + optional)).toBe(true)
  })

  it('не активирует worker с HTML другой сборки', async () => {
    const device = harness()
    device.fetch.mockImplementation(async () => new Response('HTML или ресурс другой версии'))
    await expect(device.event('install')).rejects.toThrow('PWA shell revision mismatch')
    expect(device.skipWaiting).not.toHaveBeenCalled()
  })

  it('однократно переводит прежнюю открытую страницу настроек без смены области регистрации', async () => {
    const device = harness()
    await device.caches.open(`my-rhythm:${scope}:old`)
    await device.event('install')
    await device.event('activate')
    expect(device.clients.claim).toHaveBeenCalledOnce()
    expect(device.legacyClient.navigate).toHaveBeenCalledWith(`${scope}?pwa-update=${version}#settings`)
    expect(device.workoutClient.navigate).not.toHaveBeenCalled()
    device.legacyClient.navigate.mockClear()
    await device.caches.open(`my-rhythm:${scope}:v2-older`)
    await device.event('activate')
    expect(device.legacyClient.navigate).not.toHaveBeenCalled()
  })

  it('получает свежий HTML онлайн и сохраняет согласованную оболочку для автономного запуска', async () => {
    const device = harness()
    await device.event('install')
    expect(await (await device.navigation()).text()).toBe('Network content')
    device.fetch.mockResolvedValueOnce(new Response('Unavailable', { status: 503 }))
    expect(await (await device.navigation()).text()).toBe(html)
    expect(await (await device.navigation(`?pwa-update=${version}`)).text()).toBe(html)
    device.connectivity.onLine = false
    device.fetch.mockClear()
    expect(await (await device.navigation()).text()).toBe(html)
    expect(device.fetch).not.toHaveBeenCalled()
  })

  it('сохраняет обработчик входящих уведомлений в новой версии worker', async () => {
    const device = harness()
    await device.event('push', { data: { json: () => ({ title: 'Мой ритм', body: 'Проверка', tag: 'test', date: '2026-12-02' }) } })
    expect(device.showNotification).toHaveBeenCalledWith('Мой ритм', {
      body: 'Проверка', tag: 'test', icon: scope + 'icons/icon-192.png', data: { date: '2026-12-02' },
    })
  })
})
