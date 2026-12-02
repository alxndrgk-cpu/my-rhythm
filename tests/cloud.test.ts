import 'fake-indexeddb/auto'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { createClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { exerciseMap } from '../supabase/functions/_shared/rhythm/catalog.ts'
import { defaultPreferences, defaultProgram, newId, type Plan } from '../supabase/functions/_shared/rhythm/model.ts'
import { prescription } from '../supabase/functions/_shared/rhythm/planner.ts'
import { entryKey, unpack, type Entry } from '../supabase/functions/_shared/rhythm/records.ts'
import { exportBackup, importBackup } from '../src/data/backup'
import { reconcile } from '../src/data/cloud'
import { editLocalRun, mergeRemote, mutate, readLocal } from '../src/data/local'
import { completeSession, startSession } from '../src/domain/training'

const alice = '10000000-0000-4000-8000-000000000001'
const bob = '10000000-0000-4000-8000-000000000002'
const accounts = new Map([['alice@example.test', alice], ['bob@example.test', bob]])
const bearer = (id: string) => 'test-session-' + id
const db = new PGlite()
const catalog = exerciseMap([])
const plan: Plan = { date: '2026-12-02', status: 'planned', items: [prescription(catalog.get('curl')!, defaultProgram)] }
let connected = true
let requests = Promise.resolve()

beforeAll(async () => {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    grant usage on schema auth to authenticated;
    insert into auth.users values ('${alice}'), ('${bob}');
  `)
  await db.exec(await readFile('supabase/migrations/20261201000000_rhythm.sql', 'utf8'))
  await db.exec(await readFile('supabase/migrations/20261202000000_rhythm_history_edits.sql', 'utf8'))
}, 15_000)
beforeEach(async () => {
  connected = true
  await db.exec('reset role; truncate public.rhythm_records')
})
afterAll(async () => { await db.close() })

function response(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
}

async function simulateGateway(request: Request) {
  const url = new URL(request.url)
  if (url.pathname === '/auth/v1/token') {
    const { email, password } = await request.json()
    const id = accounts.get(email)
    if (!id || password !== 'test-only-password') return response({ message: 'Invalid login credentials', code: 'invalid_credentials' }, 400)
    return response({ access_token: bearer(id), refresh_token: 'test-refresh', expires_in: 3600, token_type: 'bearer',
      user: { id, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-12-02T00:00:00Z' } })
  }
  if (url.pathname === '/auth/v1/logout') return new Response(null, { status: 204 })
  const token = request.headers.get('Authorization')
  const id = [...accounts.values()].find(userId => token === 'Bearer ' + bearer(userId))
  await db.exec('reset role; set role ' + (id ? 'authenticated' : 'anon'))
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id ?? ''])
  try {
    if (url.pathname === '/rest/v1/rhythm_records' && request.method === 'GET') {
      const owner = url.searchParams.get('user_id')?.slice(3) ?? null
      const last = url.searchParams.get('record_key')?.slice(3) ?? ''
      return response((await db.query(
        'select record_key, kind, version, writer, payload from public.rhythm_records where ($1::uuid is null or user_id = $1) and record_key > $2 order by record_key limit $3',
        [owner, last, Number(url.searchParams.get('limit') ?? 500)],
      )).rows)
    }
    if (url.pathname === '/rest/v1/rpc/merge_rhythm_records') {
      const { expected_user, changes } = await request.json()
      await db.query('select public.merge_rhythm_records($1::uuid, $2::jsonb)', [expected_user, JSON.stringify(changes)])
      return new Response(null, { status: 204 })
    }
    if (url.pathname === '/rest/v1/rhythm_records' && request.method === 'POST') {
      await db.query('insert into public.rhythm_records(user_id, record_key, kind, version, writer) values ($1, $2, $3, 1, $1)',
        [id, 'preferences:main', 'preferences'])
      return new Response(null, { status: 201 })
    }
    return response({ message: 'Unknown test endpoint' }, 404)
  } catch (error) {
    return response({ code: (error as { code?: string }).code, message: (error as Error).message }, 403)
  } finally {
    await db.exec('reset role')
  }
}

function client() {
  return createClient('http://supabase.test', 'publishable-test-only', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: newId() },
    global: { fetch: async (input, init) => {
      if (!connected) throw new Error('Offline')
      const request = new Request(input, init)
      const response = requests.then(() => simulateGateway(request))
      requests = response.then(() => undefined, () => undefined)
      return response
    } },
  })
}
async function signIn(email = 'alice@example.test') {
  const supabase = client()
  const result = await supabase.auth.signInWithPassword({ email, password: 'test-only-password' })
  expect(result.error).toBeNull()
  return supabase
}
async function sync(profile: string, userId: string, supabase: ReturnType<typeof client>) {
  return mergeRemote(profile, await reconcile(userId, (await readLocal(profile)).entries, supabase))
}

describe('Клиент Supabase с локальным транспортом и настоящими SQL-политиками', () => {
  it('синхронизирует правку того же результата между устройствами и отклоняет устаревшую копию и изменение времени', async () => {
    const first = await signIn(), second = await signIn(), outsider = await signIn('bob@example.test')
    const a = newId(), b = newId()
    const run = completeSession(startSession(plan, catalog, 1000), 3000)
    await mutate(a, [{ kind: 'run', id: run.id, value: run }])
    await sync(a, alice, first)
    const { entries } = await sync(b, alice, second)
    const original = entries.find(entry => entry.key === entryKey('run', run.id))!
    const items = structuredClone(run.items)
    items[0].sets.forEach(set => { set.done = true })
    connected = false
    await editLocalRun(b, run, items, original)
    expect(unpack((await readLocal(b)).entries).history.find(item => item.id === run.id)?.status).toBe('complete')
    connected = true
    await sync(b, alice, second)
    const result = (await sync(a, alice, first)).entries.filter(entry => entry.key === original.key)
    expect(result).toHaveLength(1)
    const [edited] = result
    if (edited.kind !== 'run' || !edited.value) throw Error('Правка не синхронизировалась')
    expect(edited.value).toMatchObject({ editRevision: 1, status: 'complete', startedAt: 1000, endedAt: 3000 })
    const spoofed = { ...edited, version: edited.version + 5, value: { ...edited.value, editRevision: 2, endedAt: 5000 } }
    expect((await first.rpc('merge_rhythm_records', { expected_user: alice, changes: [{ ...original, version: edited.version + 4 }, spoofed] })).error).toBeNull()
    expect((await outsider.rpc('merge_rhythm_records', { expected_user: alice, changes: [edited] })).error?.code).toBe('42501')
    expect((await reconcile(alice, [], first)).find(entry => entry.key === original.key)).toEqual(edited)
  }, 10_000)

  it('обрабатывает отказ Auth, действующую сессию и выход', async () => {
    const supabase = client()
    const invalid = await supabase.auth.signInWithPassword({ email: 'alice@example.test', password: 'invalid' })
    expect(invalid.error).toMatchObject({ status: 400, message: 'Invalid login credentials' })
    expect((await supabase.auth.getSession()).data.session).toBeNull()
    const valid = await supabase.auth.signInWithPassword({ email: 'alice@example.test', password: 'test-only-password' })
    expect(valid.data.user?.id).toBe(alice)
    expect((await supabase.auth.getSession()).data.session?.user.id).toBe(alice)
    expect((await supabase.auth.signOut({ scope: 'local' })).error).toBeNull()
    expect((await supabase.auth.getSession()).data.session).toBeNull()
  })
  it('не раскрывает чужие записи и отклоняет обход функции записи', async () => {
    const owner = await signIn()
    const stranger = await signIn('bob@example.test')
    const data = await mutate(newId(), [{ kind: 'preferences', id: 'main', value: { ...defaultPreferences, theme: 'light' } }])
    await reconcile(alice, data.entries, owner)
    const unauthenticated = await client().from('rhythm_records').select('*').retry(false)
    expect(unauthenticated.error?.code).toBe('42501')
    expect(await reconcile(alice, [], stranger)).toEqual([])
    expect((await stranger.rpc('merge_rhythm_records', { expected_user: alice, changes: data.entries })).error?.code).toBe('42501')
    expect((await owner.from('rhythm_records').insert({})).error?.code).toBe('42501')
    expect(await reconcile(alice, [], owner)).toHaveLength(1)
  })
  it('передаёт настройки, программу, план, черновик и результат между устройствами', async () => {
    const a = await signIn(), b = await signIn()
    const desktop = newId(), phone = newId()
    const draft = startSession(plan, catalog)
    const finished = completeSession(startSession({ ...plan, date: '2026-12-04' }, catalog))
    const custom = { ...catalog.get('curl')!, id: newId(), custom: true }
    await mutate(desktop, [{ kind: 'program', id: 'main', value: { ...defaultProgram, weights: [7.5, 8] } },
      { kind: 'preferences', id: 'main', value: { ...defaultPreferences, theme: 'dark' } },
      { kind: 'exercise', id: custom.id, value: custom }, { kind: 'plan', id: plan.date, value: plan },
      { kind: 'draft', id: draft.id, value: draft }, { kind: 'run', id: finished.id, value: finished }])
    const sent = await sync(desktop, alice, a)
    expect(sent.entries).toHaveLength(6)
    const received = unpack((await sync(phone, alice, b)).entries)
    expect(received.program.weights).toEqual([7.5, 8])
    expect(received.exercises).toEqual([custom])
    expect(received.plans[plan.date]).toEqual(plan)
    expect(received.drafts.map(item => item.id)).toEqual([draft.id])
    expect(received.history.map(item => item.id)).toContain(finished.id)
    await mutate(phone, [{ kind: 'preferences', id: 'main', value: { ...defaultPreferences, theme: 'light' } }])
    await sync(phone, alice, b)
    expect(unpack((await sync(desktop, alice, a)).entries).preferences.theme).toBe('light')
  }, 10_000)
  it('сохраняет офлайн-правки, восстанавливает обмен и не принимает старую настройку', async () => {
    const a = await signIn(), b = await signIn()
    const desktop = newId(), phone = newId()
    const old = await mutate(desktop, [{ kind: 'preferences', id: 'main', value: defaultPreferences }])
    await sync(desktop, alice, a)
    await sync(phone, alice, b)
    connected = false
    await mutate(phone, [{ kind: 'preferences', id: 'main', value: { ...defaultPreferences, theme: 'light' } }])
    expect(unpack((await readLocal(phone)).entries).preferences.theme).toBe('light')
    connected = true
    await sync(phone, alice, b)
    await a.rpc('merge_rhythm_records', { expected_user: alice, changes: old.entries })
    expect(unpack((await sync(desktop, alice, a)).entries).preferences.theme).toBe('light')
  }, 10_000)
  it('сводит один завершённый черновик к записи сервера и сохраняет альтернативу в JSON', async () => {
    const a = await signIn(), b = await signIn()
    const first = newId(), second = newId()
    const draft = startSession(plan, catalog)
    for (const profile of [first, second]) await mutate(profile, [{ kind: 'draft', id: draft.id, value: draft }])
    const left = completeSession({ ...draft, comment: 'Результат A' })
    const right = completeSession({ ...draft, comment: 'Результат B' })
    await mutate(first, [{ kind: 'run', id: left.id, value: left }, { kind: 'draft', id: left.id, value: null }])
    await mutate(second, [{ kind: 'run', id: right.id, value: right }, { kind: 'draft', id: right.id, value: null }])
    await sync(first, alice, a)
    const snapshot = await sync(second, alice, b)
    const restored = importBackup(exportBackup(snapshot.entries, snapshot.archivedRuns))
    const data = unpack(restored.entries)
    expect(data.history.filter(run => run.id === draft.id).map(run => run.comment)).toEqual(['Результат A'])
    expect(data.drafts).toEqual([])
    expect(restored.archivedRuns.map(entry => entry.value?.comment)).toEqual(['Результат B'])
    expect((await sync(second, alice, b)).archivedRuns).toHaveLength(1)
  }, 10_000)
  it('не восстанавливает уже закрытый черновик из более позднего автосохранения', async () => {
    const owner = await signIn()
    const profile = newId()
    const draft = startSession(plan, catalog)
    const initial = await mutate(profile, [{ kind: 'draft', id: draft.id, value: draft }])
    await sync(profile, alice, owner)
    await mutate(profile, [{ kind: 'draft', id: draft.id, value: null }])
    await sync(profile, alice, owner)
    const late: Entry = { ...initial.entries[0], version: initial.entries[0].version + 10_000 }
    await owner.rpc('merge_rhythm_records', { expected_user: alice, changes: [late] })
    const records = await reconcile(alice, [], owner)
    expect(records.find(entry => entry.key === entryKey('draft', draft.id))?.value).toBeNull()
  }, 10_000)

  it('изолирует Web Push-подписку и защищает от повторной отправки одного напоминания', async () => {
    const endpoint = 'https://web.push.apple.com/test-subscription'
    const subscription = { endpoint, keys: { p256dh: 'a'.repeat(87), auth: 'b'.repeat(22) } }
    await db.exec('set role authenticated')
    try {
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [alice])
      await db.query('select public.save_rhythm_subscription($1::uuid, $2::jsonb)', [alice, JSON.stringify(subscription)])
      await db.query('select public.save_rhythm_subscription($1::uuid, $2::jsonb)', [alice, JSON.stringify(subscription)])
      expect((await db.query('select endpoint from public.rhythm_subscriptions')).rows).toEqual([{ endpoint }])

      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [bob])
      expect((await db.query('select endpoint from public.rhythm_subscriptions')).rows).toEqual([])
      await expect(db.query('select public.save_rhythm_subscription($1::uuid, $2::jsonb)', [bob, JSON.stringify(subscription)]))
        .rejects.toMatchObject({ code: '42501' })

      await db.exec('reset role; set role service_role')
      const claim = (kind: 'morning' | 'evening') => db.query(
        'insert into public.rhythm_notifications (user_id, endpoint, target_day, kind) values ($1, $2, $3, $4)',
        [alice, endpoint, plan.date, kind],
      )
      await claim('morning')
      await expect(claim('morning')).rejects.toMatchObject({ code: '23505' })
      await claim('evening')
    } finally {
      await db.exec('reset role')
    }
  })
})
