import { createClient } from 'npm:@supabase/supabase-js@2.120.0'
import webPush from 'npm:web-push@3.6.7'
import { unpack, type Entry } from '../_shared/rhythm/records.ts'
import { dueReminders } from './reminders.ts'
import { dueAccessNotices, type PushAccess } from '../_shared/rhythm/access-notices.ts'

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
})
const allowedOrigins = (Deno.env.get('RHYTHM_ALLOWED_ORIGINS') ?? '').split(',').map(value => value.trim()).filter(Boolean)
type Subscription = { user_id: string; endpoint: string; subscription: Parameters<typeof webPush.sendNotification>[0] }
type Row = { record_key: string; kind: Entry['kind']; version: number; writer: string; payload: Entry['value'] }

async function authorizedCron(candidate: string) {
  const secret = Deno.env.get('RHYTHM_CRON_TOKEN')
  if (!secret || secret.length < 32 || !candidate) return false
  const encoder = new TextEncoder()
  const [a, b] = await Promise.all([secret, candidate].map(value => crypto.subtle.digest('SHA-256', encoder.encode(value))))
  const left = new Uint8Array(a), right = new Uint8Array(b)
  let diff = 0
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i]
  return diff === 0
}
function vapid() {
  return {
    subject: Deno.env.get('RHYTHM_VAPID_SUBJECT')!,
    publicKey: Deno.env.get('RHYTHM_VAPID_PUBLIC')!,
    privateKey: Deno.env.get('RHYTHM_VAPID_PRIVATE')!,
  }
}
function supported(endpoint: string) {
  const url = new URL(endpoint)
  return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
    (['push.apple.com', 'fcm.googleapis.com', 'updates.push.services.mozilla.com', 'notify.windows.com'].includes(url.hostname) ||
      url.hostname.endsWith('.push.apple.com') || url.hostname.endsWith('.notify.windows.com'))
}
async function send(sub: Subscription, body: string, tag: string, date?: string) {
  if (!supported(sub.endpoint) || sub.subscription.endpoint !== sub.endpoint) throw new Error('Invalid push endpoint')
  try {
    await webPush.sendNotification(sub.subscription, JSON.stringify({ title: 'Мой ритм', body, tag, date }), {
      vapidDetails: vapid(), TTL: 300, timeout: 6500, urgency: 'normal',
    })
  } catch (error) {
    const status = (error as { statusCode?: number })?.statusCode
    if (status === 404 || status === 410) await admin.from('rhythm_subscriptions').delete().eq('endpoint', sub.endpoint).eq('user_id', sub.user_id)
    throw error
  }
}
async function records(userId: string) {
  const records: Entry[] = []
  let last = ''
  for (;;) {
    const result = await admin.from('rhythm_records').select('record_key,kind,version,writer,payload').eq('user_id', userId).gt('record_key', last).order('record_key').limit(500)
    if (result.error) throw result.error
    const rows = result.data as Row[]
    records.push(...rows.map(row => ({ key: row.record_key, kind: row.kind, version: row.version, writer: row.writer, value: row.payload } as Entry)))
    if (rows.length < 500) return records
    last = rows[rows.length - 1].record_key
  }
}
async function processUser(userId: string, subs: Subscription[], now: Date, access: PushAccess) {
  if (access.enabled && access.status !== 'active') return { sent: 0, failures: 0 }
  const [entries, owner] = await Promise.all([records(userId), admin.rpc('rhythm_admin_owner', { p_user: userId })])
  if (owner.error) throw owner.error
  const reminders = [...dueReminders(unpack(entries, owner.data === true), now), ...dueAccessNotices(access, now)]
  const outcomes = await Promise.allSettled(reminders.flatMap(({ kind, date, body }) => subs.map(async sub => {
    const claim = await admin.from('rhythm_notifications').insert({ user_id: userId, endpoint: sub.endpoint, target_day: date, kind })
    if (claim.error?.code === '23505' || claim.error?.code === '23503') return 'skipped'
    if (claim.error) throw claim.error
    let state: 'sent' | 'failed' = 'sent'
    try { await send(sub, body, 'rhythm-' + kind + '-' + date, kind.startsWith('access-') ? undefined : date) }
    catch { state = 'failed' }
    const update = await admin.from('rhythm_notifications').update({ state })
      .eq('user_id', userId).eq('endpoint', sub.endpoint).eq('target_day', date).eq('kind', kind)
    if (update.error) throw update.error
    return state
  })))
  return {
    sent: outcomes.filter(outcome => outcome.status === 'fulfilled' && outcome.value === 'sent').length,
    failures: outcomes.filter(outcome => outcome.status === 'rejected' || outcome.value === 'failed').length,
  }
}

Deno.serve(async request => {
  const origin = request.headers.get('Origin')
  const cors = {
    'Access-Control-Allow-Origin': origin && allowedOrigins.includes(origin) ? origin : 'null',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  }
  const json = (data: object, status = 200) => Response.json(data, { status, headers: cors })
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  if (origin && !allowedOrigins.includes(origin)) return json({ error: 'Origin not allowed' }, 403)
  try {
    if (await authorizedCron(request.headers.get('X-Rhythm-Cron') ?? '')) {
      const groups = new Map<string, Subscription[]>()
      let last = ''
      for (;;) {
        const result = await admin.from('rhythm_subscriptions').select('user_id,endpoint,subscription').gt('endpoint', last).order('endpoint').limit(500)
        if (result.error) throw result.error
        const rows = result.data as Subscription[]
        for (const row of rows) groups.set(row.user_id, [...(groups.get(row.user_id) ?? []), row])
        if (rows.length < 500) break
        last = rows[rows.length - 1].endpoint
      }
      const now = new Date()
      const users = [...groups.entries()]
      const permissions = new Map<string, PushAccess>()
      for (let i = 0; i < users.length; i += 500) {
        const response = await admin.rpc('rhythm_access_push', { p_users: users.slice(i, i + 500).map(([id]) => id) })
        if (response.error) throw response.error
        for (const row of response.data as (PushAccess & { user_id: string })[]) permissions.set(row.user_id, row)
      }
      let sent = 0, failures = 0
      for (let i = 0; i < users.length; i += 8) {
        const results = await Promise.allSettled(users.slice(i, i + 8).map(async ([id, rows]) => {
          const access = permissions.get(id)
          if (!access) throw new Error('Access state unavailable')
          return processUser(id, rows, now, access)
        }))
        for (const result of results) {
          if (result.status === 'fulfilled') {
            sent += result.value.sent
            failures += result.value.failures
          } else failures++
        }
      }
      return json({ ok: failures === 0, sent, failures }, failures ? 503 : 200)
    }
    const bearer = request.headers.get('Authorization')?.match(/^Bearer (.+)$/i)?.[1]
    if (!bearer) return json({ error: 'Unauthorized' }, 401)
    const { data, error } = await admin.auth.getUser(bearer)
    if (error || !data.user) return json({ error: 'Unauthorized' }, 401)
    const body = await request.json().catch(() => null)
    if (!body || typeof body.endpoint !== 'string' || body.endpoint.length > 2048) return json({ error: 'Specify endpoint' }, 400)
    const sub = await admin.from('rhythm_subscriptions').select('user_id,endpoint,subscription')
      .eq('user_id', data.user.id).eq('endpoint', body.endpoint).maybeSingle()
    if (sub.error) throw sub.error
    if (!sub.data) return json({ error: 'No subscription for this account' }, 404)
    await send(sub.data as Subscription, 'Проверка уведомлений. Устройство готово к напоминаниям.', 'rhythm-test')
    return json({ ok: true })
  } catch {
    return json({ error: 'Notification service could not complete the request' }, 503)
  }
})
