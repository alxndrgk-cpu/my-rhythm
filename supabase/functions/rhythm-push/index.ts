import { createClient } from 'npm:@supabase/supabase-js@2.120.0'
import webPush from 'npm:web-push@3.6.7'
import { exerciseMap } from '../_shared/rhythm/catalog.ts'
import { addDays, todayAt, ZONE } from '../_shared/rhythm/model.ts'
import { buildSchedule } from '../_shared/rhythm/planner.ts'
import { unpack, type Entry } from '../_shared/rhythm/records.ts'

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
})
const allowedOrigins = (Deno.env.get('RHYTHM_ALLOWED_ORIGINS') ?? '').split(',').map(value => value.trim()).filter(Boolean)
const minute = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
type Subscription = { user_id: string; endpoint: string; subscription: Parameters<typeof webPush.sendNotification>[0] }
type Row = { record_key: string; kind: Entry['kind']; version: number; writer: string; payload: Entry['value'] }
type ReminderType = 'morning' | 'evening'
function plural(value: number, forms: [string, string, string]) {
  const end = value % 10, last = value % 100
  return forms[last >= 11 && last <= 14 ? 2 : end === 1 ? 0 : end >= 2 && end <= 4 ? 1 : 2]
}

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
    if (rows.length < 500) return unpack(records)
    last = rows[rows.length - 1].record_key
  }
}
async function processUser(userId: string, subs: Subscription[], now: Date) {
  const today = todayAt(now)
  const tomorrow = addDays(today, 1)
  const user = await records(userId)
  const exercises = exerciseMap(user.exercises)
  const scheduled = buildSchedule(user.program, exercises, user.plans, user.history, user.drafts, today, tomorrow)
  const recentTimes = new Set(Array.from({ length: 5 }, (_, index) => new Date(now.getTime() - 60000 * index))
    .filter(candidate => todayAt(candidate) === today).map(candidate => minute.format(candidate)))
  return await Promise.all((['morning', 'evening'] as const).map(async (kind: ReminderType) => {
    const reminder = user.preferences[kind]
    if (!reminder.enabled || !recentTimes.has(reminder.time)) return 0
    const date = kind === 'morning' ? today : tomorrow
    const plan = scheduled.plans.get(date)
    if (plan?.status !== 'planned' || !plan.items.length || user.history.some(run => run.date === date) || user.drafts.some(draft => draft.date === date)) return 0
    const [first] = plan.items
    const names = plan.items.map(target => (target.exerciseId === 'curl' && kind === 'evening' ? 'бицепс' :
      exercises.get(target.exerciseId)?.name.toLocaleLowerCase('ru') ?? '')).filter(Boolean)
    if (!names.length) return 0
    const isTimed = exercises.get(first.exerciseId)?.metric === 'time'
    const target = isTimed ? first.seconds + ' ' + plural(first.seconds, ['секунде', 'секунды', 'секунд']) :
      first.reps + ' ' + plural(first.reps, ['повторению', 'повторения', 'повторений'])
    const suffix = kind === 'evening' && names.length === 1 ? '. ' + first.sets + ' ' + plural(first.sets, ['подход', 'подхода', 'подходов']) + ' по ' + target : ''
    const body = ((kind === 'morning' ? 'Сегодня тренировка: ' : 'Завтра тренировка: ') + names.join(', ') + suffix).slice(0, 240)
    const outcomes = await Promise.all(subs.map(async sub => {
      const claim = await admin.from('rhythm_notifications').insert({ user_id: userId, endpoint: sub.endpoint, target_day: date, kind })
      if (claim.error?.code === '23505') return 0
      if (claim.error) throw claim.error
      let state = 'sent'
      try { await send(sub, body, 'rhythm-' + kind + '-' + date, date) }
      catch { state = 'failed' }
      const update = await admin.from('rhythm_notifications').update({ state })
        .eq('user_id', userId).eq('endpoint', sub.endpoint).eq('target_day', date).eq('kind', kind)
      if (update.error) throw update.error
      return state === 'sent' ? 1 : 0
    }))
    return outcomes.reduce<number>((sum, value) => sum + value, 0)
  })).then(result => result.reduce((sum, value) => sum + value, 0))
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
      let sent = 0, failures = 0
      for (let i = 0; i < users.length; i += 8) {
        const results = await Promise.allSettled(users.slice(i, i + 8).map(([id, rows]) => processUser(id, rows, now)))
        for (const result of results) {
          if (result.status === 'fulfilled') sent += result.value
          else failures++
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
