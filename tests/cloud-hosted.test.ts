import 'fake-indexeddb/auto'
import { readFile } from 'node:fs/promises'
import { createClient } from '@supabase/supabase-js'
import { describe, expect, it } from 'vitest'
import { exerciseMap } from '../supabase/functions/_shared/rhythm/catalog.ts'
import { defaultPreferences, defaultProgram, newId, type Plan } from '../supabase/functions/_shared/rhythm/model.ts'
import { prescription } from '../supabase/functions/_shared/rhythm/planner.ts'
import { unpack } from '../supabase/functions/_shared/rhythm/records.ts'
import { reconcile } from '../src/data/cloud'
import { mergeRemote, mutate, readLocal } from '../src/data/local'
import { completeSession, startSession } from '../src/domain/training'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
const hosted = describe.runIf(process.env.MY_RHYTHM_TEST_HOSTED === '1')
function testClient(offline = () => false) {
  if (url !== 'https://dzbhrqmpusezyhnfumcr.supabase.co' || !key?.startsWith('sb_publishable_')) {
    throw new Error('Проверьте URL тестируемого проекта и Publishable Key в .env.local.')
  }
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (input, init) => {
      if (offline()) throw new DOMException('Тестовое отключение сети', 'AbortError')
      return fetch(input, { ...init, signal: AbortSignal.timeout(12_000) })
    } } })
}

async function testAccounts() {
  const raw = (await readFile('.backups/supabase-test.local.json', 'utf8')).replace(/^\uFEFF/, '')
  const { users } = JSON.parse(raw) as { users?: { email: string; password: string }[] }
  if (users?.length !== 2 || !users.every(user => /^myrhythm-qa-[ab]-[a-f0-9]{10}@example\.com$/.test(user.email))) {
    throw new Error('Нужны две выделенные тестовые учётные записи из локального файла.')
  }
  return users
}

async function signIn(client: ReturnType<typeof testClient>, credentials: { email: string; password: string }) {
  const { data, error } = await client.auth.signInWithPassword(credentials)
  if (error) throw error
  if (!data.user || !data.session) throw new Error('Supabase Auth не вернул пользователя и сессию.')
  return data.user.id
}

hosted('Проект Supabase «Мой ритм»', () => {
  it('отказывает незарегистрированному клиенту в чтении таблиц и записи через RPC', async () => {
    const anon = testClient()
    for (const table of ['rhythm_records', 'rhythm_subscriptions', 'rhythm_notifications']) {
      const { error } = await anon.from(table).select('*').limit(0).retry(false)
      expect(error?.code, table).toBe('42501')
    }
    const { error } = await anon.rpc('merge_rhythm_records', { expected_user: newId(), changes: [] }).retry(false)
    expect(error?.code).toBe('42501')
  }, 30_000)

  it('проверяет реальный вход, синхронизацию двух профилей и RLS на синтетических тренировках', async () => {
    const users = await testAccounts()
    const first = testClient(), second = testClient(), stranger = testClient()
    const input = [users[0], users[0], users[1]]
    const clients = [first, second, stranger]
    const catalog = exerciseMap([])
    const plan: Plan = { date: '2026-12-30', status: 'planned', items: [prescription(catalog.get('curl')!, defaultProgram)] }
    const draft = startSession(plan, catalog)
    draft.items[0].sets[0].done = true
    const left = newId(), right = newId()
    try {
      const [owner, sameOwner, strangerId] = await Promise.all(clients.map((client, index) => signIn(client, input[index])))
      expect(sameOwner).toBe(owner)
      expect(strangerId).not.toBe(owner)
      expect((await first.auth.getUser()).data.user?.id).toBe(owner)
      expect((await second.auth.getUser()).data.user?.id).toBe(owner)
      const sync = async (profile: string, client: ReturnType<typeof testClient>) =>
        mergeRemote(profile, await reconcile(owner, (await readLocal(profile)).entries, client))
      await sync(left, first)
      const exercise = { ...catalog.get('curl')!, id: newId(), name: 'Тестовое упражнение', custom: true }
      const snapshot = await mutate(left, [{ kind: 'program', id: 'main', value: defaultProgram },
        { kind: 'preferences', id: 'main', value: defaultPreferences }, { kind: 'plan', id: plan.date, value: plan },
        { kind: 'exercise', id: exercise.id, value: exercise },
        { kind: 'draft', id: draft.id, value: draft }])
      await sync(left, first)
      const small = unpack((await sync(right, second)).entries)
      expect(small.drafts.find(item => item.id === draft.id)?.items[0].sets[0].done).toBe(true)
      expect(small.plans[plan.date]).toEqual(plan)
      expect(small.exercises.find(item => item.id === exercise.id)).toEqual(exercise)

      const { data, error } = await stranger.from('rhythm_records').select('record_key').eq('user_id', owner)
      expect(error).toBeNull()
      expect(data).toEqual([])
      expect((await stranger.rpc('merge_rhythm_records', { expected_user: owner, changes: snapshot.entries.slice(0, 1) })).error?.code).toBe('42501')
      expect((await first.from('rhythm_records').insert({})).error?.code).toBe('42501')
      const strangerProfile = newId()
      await mergeRemote(strangerProfile, await reconcile(strangerId, [], stranger))
      const own = await mutate(strangerProfile, [{ kind: 'preferences', id: 'main', value: { ...defaultPreferences, theme: 'dark' } }])
      expect(unpack(await reconcile(strangerId, own.entries, stranger)).preferences.theme).toBe('dark')
      expect(await reconcile(strangerId, [], first)).toEqual([])

      const result = completeSession(draft)
      await mutate(right, [{ kind: 'run', id: result.id, value: result }, { kind: 'draft', id: draft.id, value: null },
        { kind: 'preferences', id: 'main', value: { ...defaultPreferences, theme: 'light' } }])
      await sync(right, second)
      const old = await first.rpc('merge_rhythm_records', { expected_user: owner, changes: snapshot.entries.filter(entry => entry.kind === 'draft' || entry.kind === 'preferences') })
      expect(old.error).toBeNull()
      const confirmed = unpack((await sync(left, first)).entries)
      expect(confirmed.drafts.some(item => item.id === draft.id)).toBe(false)
      expect(confirmed.preferences.theme).toBe('light')
      expect(confirmed.history.filter(item => item.id === result.id)).toHaveLength(1)
    } finally {
      await Promise.allSettled(clients.map(client => client.auth.signOut({ scope: 'local' })))
    }
  }, 45_000)

  it('сохраняет изменения офлайн и устраняет конфликт завершений после восстановления сети', async () => {
    const [account] = await testAccounts()
    let offline = false
    let interruptedRequests = 0
    const first = testClient(), second = testClient(() => {
      if (offline) interruptedRequests++
      return offline
    })
    const left = newId(), right = newId()
    const catalog = exerciseMap([])
    const plan: Plan = { date: '2026-12-31', status: 'planned', items: [prescription(catalog.get('curl')!, defaultProgram)] }
    const draft = startSession(plan, catalog)
    draft.items[0].sets[0].done = true

    try {
      const [owner, sameOwner] = await Promise.all([signIn(first, account), signIn(second, account)])
      expect(sameOwner).toBe(owner)
      const sync = async (profile: string, client: ReturnType<typeof testClient>) =>
        mergeRemote(profile, await reconcile(owner, (await readLocal(profile)).entries, client))
      await sync(left, first)
      await mutate(left, [{ kind: 'draft', id: draft.id, value: draft }])
      await sync(left, first)
      const fromServer = unpack((await sync(right, second)).entries).drafts.find(item => item.id === draft.id)
      if (!fromServer) throw new Error('Вторая сессия не получила черновик.')

      offline = true
      const alternate = completeSession({ ...fromServer, comment: 'Синтетическая офлайн-версия' })
      await mutate(right, [{ kind: 'run', id: alternate.id, value: alternate }, { kind: 'draft', id: draft.id, value: null },
        { kind: 'preferences', id: 'main', value: { ...defaultPreferences, theme: 'system' } }])
      await expect(sync(right, second)).rejects.toBeDefined()
      expect(interruptedRequests).toBeGreaterThan(0)
      expect(unpack((await readLocal(right)).entries).history.find(run => run.id === draft.id)?.comment).toBe(alternate.comment)
      const onlineSnapshot = unpack((await sync(left, first)).entries)
      expect(onlineSnapshot.drafts.some(item => item.id === draft.id)).toBe(true)
      expect(onlineSnapshot.history.some(run => run.id === draft.id)).toBe(false)

      const primary = completeSession({ ...draft, comment: 'Синтетическая серверная версия' })
      await mutate(left, [{ kind: 'run', id: primary.id, value: primary }, { kind: 'draft', id: draft.id, value: null }])
      await sync(left, first)
      offline = false
      const converged = await sync(right, second)
      const secondRead = unpack(converged.entries)
      expect(secondRead.history.filter(run => run.id === draft.id).map(run => run.comment)).toEqual([primary.comment])
      expect(secondRead.drafts.some(item => item.id === draft.id)).toBe(false)
      expect(converged.archivedRuns?.filter(entry => entry.value?.id === draft.id).map(entry => entry.value?.comment)).toEqual([alternate.comment])
      expect(unpack((await sync(left, first)).entries).preferences.theme).toBe('system')
      expect((await sync(right, second)).archivedRuns?.filter(entry => entry.value?.id === draft.id)).toHaveLength(1)
    } finally {
      offline = false
      await Promise.allSettled([first, second].map(client => client.auth.signOut({ scope: 'local' })))
    }
  }, 60_000)
})
