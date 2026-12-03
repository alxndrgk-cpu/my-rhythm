import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Entry } from '../../supabase/functions/_shared/rhythm/records.ts'
import { isNewer } from '../../supabase/functions/_shared/rhythm/records.ts'
import { parseEntry } from './backup'
import { incomingRecovery } from './recovery'

const url = import.meta.env.VITE_SUPABASE_URL
const publicKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
const vapid = import.meta.env.VITE_VAPID_PUBLIC_KEY
export const supabase = url && publicKey ? createClient(url, publicKey, { auth: { detectSessionInUrl: !incomingRecovery } }) : null
export function createRecoveryClient() {
  if (!url || !publicKey) return null
  return createClient(url, publicKey, {
    auth: { storageKey: 'my-rhythm-recovery', persistSession: false, detectSessionInUrl: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(12_000) }) },
  })
}
export const pushConfigured = Boolean(supabase && vapid)
type Row = { record_key: string; kind: Entry['kind']; version: number; writer: string; payload: unknown }

type SyncOptions = { signal?: AbortSignal; onConnected?: () => void; readOnly?: boolean }
async function readRecords(client: SupabaseClient, userId: string, { signal, onConnected }: SyncOptions) {
  const server: Entry[] = []
  let last = ''
  for (;;) {
    const request = client.from('rhythm_records')
      .select('record_key,kind,version,writer,payload').eq('user_id', userId).gt('record_key', last)
      .order('record_key').limit(500)
    const { data, error } = await (signal ? request.retry(false).abortSignal(signal) : request)
    if (error) throw error
    if (!last) onConnected?.()
    const batch = data as Row[]
    for (const row of batch) server.push(parseEntry({ key: row.record_key, kind: row.kind, version: row.version, writer: row.writer, value: row.payload }))
    if (batch.length < 500) break
    last = batch[batch.length - 1].record_key
  }
  return server
}

export async function reconcile(userId: string, local: Entry[], client = supabase, options: SyncOptions = {}) {
  if (!client) return []
  const server = await readRecords(client, userId, options)
  const cloud = new Map(server.map(entry => [entry.key, entry]))
  const push = local.filter(entry => (!options.readOnly || entry.kind === 'preferences') && isNewer(entry, cloud.get(entry.key)))
  for (let i = 0; i < push.length; i += 100) {
    const request = client.rpc('merge_rhythm_records', { expected_user: userId, changes: push.slice(i, i + 100) })
    const { error } = await (options.signal ? request.abortSignal(options.signal) : request)
    if (error) throw error
  }
  // Read authoritative results after writes, including transactions won by another device.
  return push.length ? readRecords(client, userId, { signal: options.signal }) : server
}

function webPushSupport() {
  if (!window.isSecureContext || !('serviceWorker' in navigator)) throw new Error('Уведомления доступны в безопасном контексте HTTPS или localhost.')
  if (/iPhone|iPad|iPod/.test(navigator.userAgent) && !matchMedia('(display-mode: standalone)').matches && !(navigator as Navigator & { standalone?: boolean }).standalone) {
    throw new Error('На iPhone откройте приложение с домашнего экрана после установки через Safari.')
  }
  if (!('PushManager' in window) || !('Notification' in window)) throw new Error('Этот браузер не поддерживает Web Push.')
}
async function registration() {
  const sw = await navigator.serviceWorker.getRegistration(import.meta.env.BASE_URL)
  if (!sw?.active) throw new Error('Откройте собранную PWA и дождитесь активации Service Worker.')
  return sw
}
function vapidKeyBytes(key: string) {
  return Uint8Array.from(atob(key.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(key.length / 4) * 4, '=')), c => c.charCodeAt(0))
}

export type PushStatus = 'connected' | 'disconnected' | 'unavailable'

export async function readPushStatus(userId: string, online: boolean, signal: AbortSignal): Promise<PushStatus> {
  if (!supabase || !vapid || !navigator.serviceWorker) return 'disconnected'
  if (typeof Notification !== 'undefined' && Notification.permission === 'denied') return 'disconnected'

  try {
    const sw = await navigator.serviceWorker.getRegistration(import.meta.env.BASE_URL)
    if (!sw?.active || !sw.pushManager) return 'disconnected'
    const subscription = await sw.pushManager.getSubscription()
    if (!subscription || (subscription.expirationTime != null && subscription.expirationTime <= Date.now())) return 'disconnected'
    // Read the installed worker's subscription even when WebKit omits optional metadata.
    const currentKey = subscription.options?.applicationServerKey
    if (currentKey && new Uint8Array(currentKey).toString() !== vapidKeyBytes(vapid).toString()) return 'disconnected'
    if (!online) return 'unavailable'

    const { data, error } = await supabase.from('rhythm_subscriptions').select('endpoint')
      .eq('user_id', userId).eq('endpoint', subscription.endpoint).abortSignal(signal).maybeSingle()
    if (error) return 'unavailable'
    return data ? 'connected' : 'disconnected'
  } catch {
    return 'unavailable'
  }
}

export async function subscribePush(userId: string) {
  webPushSupport()
  if (!supabase || !vapid) throw new Error('Сначала настройте облако и публичный ключ Web Push.')
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') throw new Error('Разрешите уведомления в настройках устройства и повторите попытку.')
  const sw = await registration()
  const bytes = vapidKeyBytes(vapid)
  let subscription = await sw.pushManager.getSubscription()
  const currentKey = subscription?.options.applicationServerKey
  if (subscription && currentKey && new Uint8Array(currentKey).toString() !== bytes.toString()) {
    await subscription.unsubscribe()
    subscription = null
  }
  subscription ??= await sw.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes })
  const { error } = await supabase.rpc('save_rhythm_subscription', { expected_user: userId, subscription: subscription.toJSON() })
  if (error) throw error
}
export async function unsubscribePush(userId: string) {
  if (!supabase || !('serviceWorker' in navigator)) return
  const sw = await navigator.serviceWorker.getRegistration(import.meta.env.BASE_URL)
  const subscription = await sw?.pushManager?.getSubscription()
  if (!subscription) return
  try {
    const { error } = await supabase.from('rhythm_subscriptions').delete().eq('user_id', userId).eq('endpoint', subscription.endpoint)
    if (error) throw error
  } finally {
    // Disable delivery to the current browser even when the device is offline during sign-out.
    await subscription.unsubscribe()
  }
}
export async function testPush() {
  webPushSupport()
  const subscription = await (await registration()).pushManager.getSubscription()
  if (!subscription) throw new Error('Сначала подключите это устройство к уведомлениям.')
  const { data, error } = await supabase!.functions.invoke('rhythm-push', { body: { endpoint: subscription.endpoint } })
  if (error || !data?.ok) throw new Error('Сервер не принял тест. Проверьте подписку и настройки функции rhythm-push.')
}
