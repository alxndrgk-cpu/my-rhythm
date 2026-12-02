import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ from: vi.fn(), select: vi.fn(), eq: vi.fn(), abortSignal: vi.fn(), maybeSingle: vi.fn() }))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: mocks.from }) }))

const endpoint = 'https://web.push.apple.com/test-device'
const account = 'test-account'
const getSubscription = vi.fn()
const getRegistration = vi.fn()
const requestPermission = vi.fn()
const pushKey = Uint8Array.of(4, 20, 35)
const active = (expirationTime: number | null = null, applicationServerKey: ArrayBuffer | null = pushKey.buffer) =>
  ({ endpoint, expirationTime, options: { applicationServerKey } })
const check = async (online = true) => {
  const { readPushStatus } = await import('../src/data/cloud')
  return readPushStatus(account, online, new AbortController().signal)
}

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  vi.stubEnv('VITE_SUPABASE_URL', 'https://supabase.test')
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'public-test-only')
  vi.stubEnv('VITE_VAPID_PUBLIC_KEY', Buffer.from(pushKey).toString('base64url'))
  vi.stubGlobal('window', { isSecureContext: true, PushManager: {}, Notification: {} })
  vi.stubGlobal('navigator', { userAgent: 'Test browser', serviceWorker: { getRegistration } })
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission })
  getRegistration.mockResolvedValue({ active: {}, pushManager: { getSubscription } })
  getSubscription.mockResolvedValue(active())
  mocks.from.mockReturnValue({ select: mocks.select })
  mocks.select.mockReturnValue({ eq: mocks.eq })
  mocks.eq.mockReturnValue({ eq: mocks.eq, abortSignal: mocks.abortSignal })
  mocks.abortSignal.mockReturnValue({ maybeSingle: mocks.maybeSingle })
  mocks.maybeSingle.mockResolvedValue({ data: { endpoint }, error: null })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('Статус Web Push устройства', () => {
  it('подтверждает активную подписку для текущего аккаунта и endpoint', async () => {
    expect(await check()).toBe('connected')
    expect(mocks.from).toHaveBeenCalledWith('rhythm_subscriptions')
    expect(mocks.select).toHaveBeenCalledWith('endpoint')
    expect(mocks.eq.mock.calls).toEqual([['user_id', account], ['endpoint', endpoint]])
    expect(requestPermission).not.toHaveBeenCalled()
  })

  it('повторно читает браузер и Supabase, когда сервер удалил подписку', async () => {
    expect(await check()).toBe('connected')
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null })
    expect(await check()).toBe('disconnected')
    expect(getSubscription).toHaveBeenCalledTimes(2)
  })

  it('распознаёт отсутствующую подписку или неактивный Service Worker', async () => {
    getSubscription.mockResolvedValueOnce(null)
    expect(await check()).toBe('disconnected')
    getRegistration.mockResolvedValueOnce({ active: null })
    expect(await check()).toBe('disconnected')
    expect(mocks.from).not.toHaveBeenCalled()
  })

  it('распознаёт отозванное разрешение, истёкшую подписку и другой VAPID', async () => {
    vi.stubGlobal('Notification', { permission: 'denied', requestPermission })
    expect(await check()).toBe('disconnected')
    expect(getRegistration).not.toHaveBeenCalled()
    vi.stubGlobal('Notification', { permission: 'granted', requestPermission })
    getSubscription.mockResolvedValueOnce(active(Date.now() - 1000))
    expect(await check()).toBe('disconnected')
    getSubscription.mockResolvedValueOnce(active(null, Uint8Array.of(4, 0, 0).buffer))
    expect(await check()).toBe('disconnected')
    expect(mocks.from).not.toHaveBeenCalled()
  })

  it('оставляет серверную проверку для браузеров без доступного ключа подписки', async () => {
    getSubscription.mockResolvedValueOnce(active(null, null))
    expect(await check()).toBe('connected')
  })

  it('читает подписку iOS прямо из регистрации при неполных данных разрешения и параметров', async () => {
    vi.stubGlobal('window', { isSecureContext: true })
    vi.stubGlobal('Notification', { permission: 'default', requestPermission })
    getSubscription.mockResolvedValue({ endpoint, expirationTime: null })
    expect(await check()).toBe('connected')
    expect(requestPermission).not.toHaveBeenCalled()
    getSubscription.mockResolvedValue(null)
    expect(await check()).toBe('disconnected')
  })

  it('не считает подписку отключённой при недоступности сети или API', async () => {
    expect(await check(false)).toBe('unavailable')
    expect(mocks.from).not.toHaveBeenCalled()
    mocks.maybeSingle.mockResolvedValueOnce({ data: null, error: { code: 'TEST' } })
    expect(await check()).toBe('unavailable')
    expect(await check()).toBe('connected')
  })
})
