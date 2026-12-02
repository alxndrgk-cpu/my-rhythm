import { createClient } from 'npm:@supabase/supabase-js@2.120.0'

const url = Deno.env.get('SUPABASE_URL')!
const secret = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const publicKey = Deno.env.get('RHYTHM_AUTH_PUBLIC_KEY') ?? Deno.env.get('SUPABASE_ANON_KEY')!
const auth = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
const backend = createClient(url, secret, { auth })
const origins = (Deno.env.get('RHYTHM_ALLOWED_ORIGINS') ?? '').split(',').map(origin => origin.trim()).filter(Boolean)
const encoder = new TextEncoder()
const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
const random = (bytes: number) => hex(crypto.getRandomValues(new Uint8Array(bytes)))
async function hash(text: string) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text))))
}
const rateKey = crypto.subtle.importKey('raw', encoder.encode('rhythm-access-rate:' + secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
async function rateHash(text: string) {
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC', await rateKey, encoder.encode(text))))
}
async function limited(action: string, subject: string, request: Request) {
  const peer = (request.headers.get('x-forwarded-for') ?? 'unknown').split(',').at(-1)?.trim().slice(0, 128) ?? 'unknown'
  const [p_subject, p_peer] = await Promise.all([rateHash('subject:' + subject), rateHash('peer:' + peer)])
  const { data, error } = await backend.rpc('rhythm_access_throttle', { p_action: action, p_subject, p_peer })
  if (error) throw error
  return data !== true
}

type Input = Record<string, unknown>
const object = (value: unknown): value is Input => !!value && typeof value === 'object' && !Array.isArray(value)
const str = (value: unknown, limit: number) => typeof value === 'string' && value.length <= limit ? value : ''
const version = (value: unknown) => /^[a-zA-Z0-9._-]{1,32}$/.test(str(value, 32)) ? value as string : ''
const invite = (value: unknown) => {
  const code = str(value, 80).replace(/[\s-]/g, '').toLowerCase()
  return /^[a-f0-9]{32}$/.test(code) ? code : ''
}
const management = new Set(['overview', 'invite', 'revoke', 'grant', 'block', 'policy', 'save_drafts', 'documents', 'close'])
const unavailable = 'Код не подходит или сейчас недоступен.'
const maxBody = 262_144

async function readInput(request: Request) {
  const reader = request.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder()
  let size = 0, text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBody) { await reader.cancel(); return null }
    text += decoder.decode(value, { stream: true })
  }
  try {
    const result: unknown = JSON.parse(text + decoder.decode())
    return object(result) ? result : null
  } catch { return null }
}

Deno.serve(async request => {
  const origin = request.headers.get('Origin')
  const headers = { 'Access-Control-Allow-Origin': origin && origins.includes(origin) ? origin : 'null',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Cache-Control': 'no-store', Vary: 'Origin' }
  const reply = (data: object, status = 200) => Response.json(data, { headers, status })
  if (origin && !origins.includes(origin)) return reply({ error: 'Запрос с этого сайта запрещён.' }, 403)
  if (request.method === 'OPTIONS') return new Response(null, { headers, status: 204 })
  if (request.method !== 'POST') return reply({ error: 'Метод не поддерживается.' }, 405)

  try {
    const input = await readInput(request)
    if (!input) return reply({ error: 'Некорректный запрос.' }, 400)
    const action = str(input.action, 32)
    if (action === 'prepare') {
      const email = str(input.email, 254).trim().toLowerCase()
      if (await limited('signup', email || 'invalid', request)) return reply({ error: 'Слишком много попыток. Повторите через 15 минут.' }, 429)
      const code = invite(input.code)
      const terms = version(input.terms), privacy = version(input.privacy)
      if (!code || !/^\S+@\S+\.\S+$/.test(email) || !terms || !privacy || input.accepted !== true) return reply({ error: unavailable }, 400)
      const ticket = random(32)
      const { data, error } = await backend.rpc('rhythm_access_prepare', {
        p_email: email, p_code_hash: await hash(code), p_ticket_hash: await hash(ticket), p_terms: terms, p_privacy: privacy,
        p_accepted: true, p_consent: input.consent === true,
      })
      if (error) throw error
      return data ? reply({ ticket }) : reply({ error: unavailable }, 400)
    }

    const bearer = request.headers.get('Authorization')?.match(/^Bearer ([^\s]+)$/i)?.[1]
    if (!bearer || bearer.length > 8192) return reply({ error: 'Войдите в аккаунт.' }, 401)
    const { data: session, error: authError } = await backend.auth.getUser(bearer)
    const userId = session.user?.id
    const email = session.user?.email
    if (authError || !userId || !email || !session.user?.email_confirmed_at) return reply({ error: 'Требуется подтверждённый аккаунт.' }, 401)
    if (action === 'redeem') {
      if (await limited('redeem', userId, request)) return reply({ error: 'Слишком много попыток. Повторите через 15 минут.' }, 429)
      const code = invite(input.code)
      if (!code) return reply({ error: unavailable }, 400)
      const { data, error } = await backend.rpc('rhythm_access_redeem', { p_user: userId, p_code_hash: await hash(code) })
      if (error) throw error
      return data ? reply({ ok: true }) : reply({ error: unavailable }, 400)
    }

    const p_session = await hash(bearer)
    if (action === 'unlock') {
      const owner = await backend.rpc('rhythm_admin_owner', { p_user: userId })
      if (owner.error) throw owner.error
      if (!owner.data) return reply({ error: 'Раздел доступен владельцу приложения.' }, 403)
      if (await limited('password', userId, request)) return reply({ error: 'Слишком много попыток. Повторите через 15 минут.' }, 429)
      const password = str(input.password, 4096)
      if (!password) return reply({ error: 'Введите пароль владельца.' }, 400)
      const check = createClient(url, publicKey, { auth })
      const confirmed = await check.auth.signInWithPassword({ email, password })
      if (confirmed.error || !confirmed.data.session || confirmed.data.user?.id !== userId) {
        return reply({ error: 'Не удалось подтвердить пароль.' }, 403)
      }
      // Only the isolated verification session is revoked. The original user session stays active.
      const logout = await check.auth.signOut({ scope: 'local' })
      if (logout.error) throw logout.error
      const ticket = random(32)
      const { data, error } = await backend.rpc('rhythm_admin_open', { p_user: userId, p_session, p_ticket_hash: await hash(ticket) })
      if (error) throw error
      return data ? reply({ ticket }) : reply({ error: 'Подтверждение администратора недоступно.' }, 403)
    }

    if (!management.has(action) || !/^[a-f0-9]{64}$/.test(str(input.ticket, 64))) return reply({ error: 'Подтвердите пароль для входа в панель.' }, 403)
    const owner = await backend.rpc('rhythm_admin_owner', { p_user: userId })
    if (owner.error) throw owner.error
    if (!owner.data) return reply({ error: 'Раздел доступен владельцу приложения.' }, 403)
    if (action !== 'close' && await limited('manage', userId, request)) return reply({ error: 'Слишком много запросов. Повторите позже.' }, 429)
    const values = object(input.values) ? input.values : {}
    const code = action === 'invite' ? random(16) : ''
    const p_data = code ? { ...values, hash: await hash(code), suffix: code.slice(-4) } : values
    const result = await backend.rpc('rhythm_admin_command', { p_user: userId, p_session, p_ticket_hash: await hash(input.ticket as string),
      p_action: action, p_data })
    if (result.error?.code === '42501') return reply({ error: 'Войдите в панель заново.' }, 403)
    if (result.error?.code === '40001') return reply({ error: 'Черновик изменился. Откройте панель заново и сверяйте правки с сохранённой версией.' }, 409)
    if (result.error?.code.startsWith('22') || result.error?.code.startsWith('23')) return reply({ error: 'Операция отклонена. Проверьте значения и текущий статус.' }, 400)
    if (result.error) throw result.error
    return reply(code ? { ...result.data, code: code.match(/.{8}/g)!.join('-').toUpperCase() } : result.data)
  } catch {
    return reply({ error: 'Сервис доступа временно недоступен.' }, 503)
  }
})
