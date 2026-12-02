import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { accessDeadline } from '../src/data/access'
import { dueAccessNotices } from '../supabase/functions/_shared/rhythm/access-notices.ts'

const owner = '10000000-0000-4000-8000-000000000011'
const grandfathered = '10000000-0000-4000-8000-000000000012'
const tester = '10000000-0000-4000-8000-000000000013'
const learner = '10000000-0000-4000-8000-000000000014'
const another = '10000000-0000-4000-8000-000000000015'
const session = 'a'.repeat(64), secret = 'b'.repeat(64), userTicket = 'c'.repeat(64), otherTicket = 'd'.repeat(64)
const digest = (input: string) => createHash('sha256').update(input).digest('hex')
const db = new PGlite()
const published = { approved: true, terms: { version: 't1', body: 'Тестовое соглашение' }, privacy: { version: 'p1', body: 'Тестовая политика', requires_consent: true } }
const metadata = { operator_name: 'Тестовый оператор', contact_email: 'qa@fixture.example.edu' }
const draftFor = (copy = published) => ({ ...metadata, terms: { ...copy.terms, effective_on: '2020-02-29' }, privacy: { ...copy.privacy, effective_on: '2020-02-29' } })

beforeAll(async () => {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key, email text unique, email_confirmed_at timestamptz, created_at timestamptz not null default now(),
      raw_app_meta_data jsonb not null default '{"provider":"email"}', raw_user_meta_data jsonb not null default '{}',
      encrypted_password text, is_anonymous boolean not null default false);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated;
  `)
  for (const id of [owner, grandfathered, tester]) await db.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())', [id, id + '@example.test'])
  for (const file of ['20261201000000_rhythm.sql', '20261202000000_rhythm_history_edits.sql', '20261202010000_rhythm_access.sql', '20261202020000_rhythm_legal_drafts.sql']) {
    await db.exec(await readFile('supabase/migrations/' + file, 'utf8'))
  }
}, 20000)
afterAll(async () => { await db.close() })

const query = async <T = unknown>(sql: string, params: unknown[] = []) => (await db.query<{ result: T }>(sql, params)).rows[0]?.result
const changeRole = async (role: 'authenticated' | 'anon' | 'service_role', id = '') => {
  await db.exec('reset role; set local role ' + role)
  await db.query("select set_config('request.jwt.claim.sub', $1, true)", [id])
}
const admin = (action: string, data: unknown = {}, by = owner, binding = session, token = secret) =>
  query<Record<string, unknown>>('select public.rhythm_admin_command($1,$2,$3,$4,$5::jsonb) as result', [by, binding, digest(token), action, JSON.stringify(data)])
const revision = async () => (await admin('overview')).drafts as { revision: number; payload: unknown }
const saveDraft = async (draft: ReturnType<typeof draftFor>) => {
  const previous = (await revision()).revision
  await admin('save_drafts', { draft, expected_revision: previous })
  return previous + 1
}
const saveAndPublish = async (copy = published) => admin('documents', { approved: true, expected_revision: await saveDraft(draftFor(copy)) })
const prepare = (ticket: string, email: string, code: string, accepted = true, consent = true) =>
  query<boolean>('select public.rhythm_access_prepare($1,$2,$3,\'t1\',\'p1\',$4,$5) as result', [email, digest(code), digest(ticket), accepted, consent])
const signup = (id: string, email: string, ticket?: string, anonymous = false) => db.query(`insert into auth.users(id,email,raw_user_meta_data,encrypted_password,is_anonymous)
  values($1,$2,$3::jsonb,'fake-hash',$4)`, [id, email, JSON.stringify({ rhythm_ticket: ticket }), anonymous])
const newInvite = (code: string, kind = 'month') => admin('invite', { hash: digest(code), suffix: code.slice(-4), kind, days: 14, comment: 'Тест' })
const status = () => query<Record<string, unknown>>('select public.rhythm_access_status() as result')
async function fails(action: () => Promise<unknown>, code = '42501') {
  await db.exec('savepoint test_failure')
  try { await expect(action()).rejects.toMatchObject({ code }) }
  finally { await db.exec('rollback to test_failure; release test_failure') }
}

beforeEach(async () => {
  await db.exec('begin')
  await query('select rhythm_private.enable_access($1,$2::uuid[]) as result', [owner, [owner, grandfathered]])
  await query('select public.rhythm_admin_open($1,$2,$3) as result', [owner, session, digest(secret)])
  await saveAndPublish()
  await admin('policy', { paused: false, user_limit: null })
})
afterEach(async () => { await db.exec('rollback') })

describe('Серверный доступ и приватность', () => {
  it('сохраняет два существующих аккаунта и проверяет основание административного допуска', async () => {
    for (const id of [owner, grandfathered]) {
      await changeRole('authenticated', id)
      expect(await status()).toMatchObject({ enabled: true, owner: id === owner, status: 'active', kind: 'permanent', expires_at: null, write: true })
      await fails(() => admin('overview', {}, id))
    }
    await changeRole('service_role')
    expect(await query('select public.rhythm_admin_owner($1) as result', [tester])).toBe(false)
    await fails(() => admin('overview', {}, tester))
    await fails(() => admin('overview', {}, owner, 'e'.repeat(64)))
    await fails(() => admin('overview', {}, owner, session, userTicket))
    const view = await admin('overview')
    expect(view.counts).toMatchObject({ total: 3, active: 2, expired: 0, blocked: 0 })
    expect(JSON.stringify(view)).not.toMatch(/encrypted_password|rhythm_records|code_hash|ticket_hash/)
    expect(await query('select public.rhythm_admin_open($1,$2,$3) as result', [owner, session, digest(otherTicket)])).toBe(true)
    await fails(() => admin('overview'))
    expect(await admin('overview', {}, owner, session, otherTicket)).toHaveProperty('counts')
  })

  it('отклоняет прямую регистрацию без заверенного билета и запрещает чтение приватных таблиц', async () => {
    await fails(() => signup(learner, 'learner@example.test'))
    await fails(() => signup(learner, 'learner@example.test', userTicket))
    await changeRole('anon')
    await fails(() => query('select * from rhythm_private.invites'))
    await fails(() => prepare(userTicket, 'learner@example.test', '0'.repeat(32)))
    expect(await query('select public.rhythm_access_documents() as result')).toMatchObject({ open: true })
  })

  it('учитывает согласия, привязывает билет к почте и атомарно расходует приглашение', async () => {
    const code = '0'.repeat(32)
    await newInvite(code)
    expect(await prepare(userTicket, 'learner@example.test', code, false)).toBe(false)
    expect(await prepare(userTicket, 'learner@example.test', code, true, false)).toBe(false)
    expect(await prepare(userTicket, 'learner@example.test', code)).toBe(true)
    expect(await prepare(otherTicket, 'second@example.test', code)).toBe(true)
    await fails(() => signup(learner, 'other@example.test', userTicket))
    await fails(() => signup(learner, 'learner@example.test', userTicket, true))
    await signup(learner, 'learner@example.test', userTicket)
    await fails(() => signup(another, 'second@example.test', otherTicket))
    expect(await prepare(otherTicket, 'second@example.test', code)).toBe(false)
    const period = await query('select expires_at = rhythm_private.period_end(activated_at, \'month\') as result from rhythm_private.access_users where user_id=$1', [learner])
    expect(period).toBe(true)
    expect(await query('select raw_user_meta_data as result from auth.users where id=$1', [learner])).toEqual({})
    expect(await query('select count(*)::integer as result from rhythm_private.acceptances where user_id=$1 and consent', [learner])).toBe(2)
    await db.exec('set constraints all immediate')
  })

  it('отклоняет неверный, просроченный и отозванный код и соблюдает паузу и лимит', async () => {
    const revoked = '1'.repeat(32), expired = '2'.repeat(32), fresh = '3'.repeat(32)
    const a = await newInvite(revoked)
    await admin('revoke', { id: a.id })
    await newInvite(expired)
    await db.query("update rhythm_private.invites set valid_until=now()-interval '1 second' where code_hash=$1", [digest(expired)])
    for (const code of [revoked, expired, '0'.repeat(32)]) expect(await prepare(userTicket, 'first@example.test', code)).toBe(false)
    await newInvite(fresh)
    expect(await prepare(userTicket, 'first@example.test', fresh)).toBe(true)
    await admin('policy', { paused: false, user_limit: 3 })
    await fails(() => signup(learner, 'first@example.test', userTicket))
    await admin('policy', { paused: true, user_limit: 4 })
    await fails(() => signup(learner, 'first@example.test', userTicket))
    await admin('policy', { paused: false, user_limit: 4 })
    await signup(learner, 'first@example.test', userTicket)
    expect(await prepare(otherTicket, 'second@example.test', fresh)).toBe(false)
  })

  it('продлевает с даты окончания или текущего времени и учитывает календарные месяц и год', async () => {
    expect(await query("select rhythm_private.period_end('2028-01-31T08:00Z', 'month') = '2028-02-29T08:00Z'::timestamptz as result")).toBe(true)
    expect(await query("select rhythm_private.period_end('2028-02-29T08:00Z', 'year') = '2029-02-28T08:00Z'::timestamptz as result")).toBe(true)
    await admin('grant', { id: tester, kind: 'month' })
    for (const [i, kind] of ['year', 'month'].entries()) {
      const code = String(i + 4).repeat(32)
      if (i) await db.query("update rhythm_private.access_users set expires_at=now()-interval '1 day' where user_id=$1", [tester])
      const prior = await query<string>('select expires_at::text as result from rhythm_private.access_users where user_id=$1', [tester])
      await newInvite(code, kind)
      expect(await query('select public.rhythm_access_redeem($1,$2) as result', [tester, digest(code)])).toBe(true)
      expect(await query('select expires_at = rhythm_private.period_end(case when $4 then activated_at else $2::timestamptz end,$3) as result from rhythm_private.access_users where user_id=$1',
        [tester, prior, kind, !!i])).toBe(true)
    }
    await admin('grant', { id: tester, kind: 'permanent' })
    expect(await query('select expires_at is null as result from rhythm_private.access_users where user_id=$1', [tester])).toBe(true)
  })

  it('оставляет чтение собственного дневника и сервером запрещает запись при истечении и блокировке', async () => {
    await admin('grant', { id: tester, kind: 'year' })
    const stamp = [{ key: 'plan:2026-12-02', kind: 'plan', version: 1, writer: tester, value: { date: '2026-12-02' } }]
    const write = () => db.query('select public.merge_rhythm_records($1,$2::jsonb)', [tester, JSON.stringify(stamp)])
    await changeRole('authenticated', tester)
    await write()
    await db.exec('reset role')
    await db.query("update rhythm_private.access_users set expires_at=now()-interval '1 second' where user_id=$1", [tester])
    await changeRole('authenticated', tester)
    expect(await status()).toMatchObject({ status: 'expired', write: false })
    await fails(write)
    expect(await query('select count(*)::integer as result from public.rhythm_records')).toBe(1)
    await db.exec('reset role')
    await admin('block', { id: tester, blocked: true })
    await admin('grant', { id: tester, kind: 'month' })
    await changeRole('authenticated', tester)
    expect(await status()).toMatchObject({ status: 'blocked', write: false })
    await fails(write)
    await db.exec('reset role')
    await admin('block', { id: tester, blocked: false })
    await changeRole('authenticated', tester)
    expect(await status()).toMatchObject({ status: 'active', write: true })
    await write()
    await changeRole('authenticated', grandfathered)
    expect(await query('select count(*)::integer as result from public.rhythm_records')).toBe(0)
  })

  it('сохраняет версии документов и ограничивает перебор даже при смене сетевого признака', async () => {
    await fails(() => saveAndPublish({ ...published, terms: { ...published.terms, body: 'Подмена' } }), '22023')
    await saveAndPublish({ ...published, terms: { version: 't2', body: 'Новая версия' } })
    await changeRole('authenticated', grandfathered)
    await fails(() => query("select public.rhythm_access_acknowledge('t1','p1',true,true) as result"), '22023')
    await query("select public.rhythm_access_acknowledge('t2','p1',true,true) as result")
    expect(await status()).toMatchObject({ terms_accepted: true, privacy_accepted: true })
    await changeRole('service_role')
    for (let index = 0; index < 6; index++) {
      const allowed = await query("select public.rhythm_access_throttle('password',$1,$2) as result", [digest(owner), digest(String(index))])
      expect(allowed).toBe(index < 5)
    }
  })

  it('сохраняет неполный проект отдельно, защищает его от конкурирующих правок и не меняет принятые версии', async () => {
    await db.exec('update rhythm_private.access_policy set registration_paused = true')
    await changeRole('authenticated', grandfathered)
    await query("select public.rhythm_access_acknowledge('t1','p1',true,true) as result")
    await db.exec('reset role')
    const incomplete = { ...draftFor(), operator_name: '', contact_email: '', terms: { version: '', body: 'Закрытый черновик', effective_on: '' } }
    const saved = await saveDraft(incomplete)
    expect(await revision()).toMatchObject({ revision: saved, payload: incomplete })
    await fails(() => admin('save_drafts', { expected_revision: saved - 1, draft: draftFor() }), '40001')
    await fails(() => admin('documents', { expected_revision: saved, approved: true }), '22023')
    await fails(() => admin('documents', published), '40001')
    const legal = await query('select public.rhythm_access_documents() as result')
    expect(legal).toMatchObject({ open: false, terms: { version: 't1', body: published.terms.body }, privacy: { version: 'p1' } })
    expect(JSON.stringify(legal)).not.toContain('Закрытый черновик')
    await changeRole('authenticated', grandfathered)
    expect(await status()).toMatchObject({ status: 'active', kind: 'permanent', terms_accepted: true, privacy_accepted: true })
    await fails(() => query('select * from rhythm_private.legal_drafts'))
    await fails(() => admin('overview'))
  })

  it('отклоняет незаполненные и фиктивные поля, пометки и будущие даты атомарно', async () => {
    const ready = draftFor({ ...published, terms: { version: 't2', body: 'Тест новой редакции' } })
    for (const invalid of [{ ...ready, operator_name: 'Будет заполнено владельцем перед публикацией' },
      { ...ready, contact_email: '' }, { ...ready, contact_email: 'owner@example.com' },
      { ...ready, privacy: { ...ready.privacy, effective_on: '' } }, { ...ready, privacy: { ...ready.privacy, version: '' } },
      { ...ready, privacy: { ...ready.privacy, effective_on: '2999-12-31' } },
      { ...ready, privacy: { ...ready.privacy, body: '[[Раздел нуждается в проверке]]' } }]) {
      const saved = await saveDraft(invalid)
      await fails(() => admin('documents', { expected_revision: saved, approved: true }), '22023')
      expect(await query("select count(*)::integer as result from rhythm_private.documents where kind='terms' and version='t2'")).toBe(0)
    }
    const saved = await saveDraft(ready)
    await fails(() => admin('documents', { expected_revision: saved, approved: false }), '22023')
    await admin('documents', { expected_revision: saved, approved: true })
    expect(await query('select public.rhythm_access_documents() as result')).toMatchObject({ terms: {
      version: 't2', effective_on: '2020-02-29', ...metadata, published_at: expect.any(String),
    } })
    await changeRole('service_role')
    await fails(() => query("select rhythm_private.rhythm_admin_command(null,null,null,'documents','{}') as result"))
  })
})

describe('Проверка времени доступа и напоминания', () => {
  it('привязывает автономный доступ к серверному остатку и монотонному времени', () => {
    expect(accessDeadline({ write: true, server_at: '2026-12-02T08:00:00Z', expires_at: '2026-12-02T08:01:00Z' }, 1000)).toBe(61_000)
    expect(accessDeadline({ write: true, server_at: '2026-12-02T08:00:00Z', expires_at: null }, 1000)).toBe(901_000)
    expect(accessDeadline({ write: false, server_at: '2026-12-02T08:00:00Z', expires_at: null }, 1000)).toBe(1000)
  })
  it('предупреждает в Иркутске только за 7 и 1 календарный день, по сроку доступа', () => {
    const grant = { enabled: true, status: 'active', expires_at: '2026-12-09T14:59:59Z' }
    expect(dueAccessNotices(grant, new Date('2026-12-02T01:01Z'))).toEqual([expect.objectContaining({ kind: 'access-7', date: '2026-12-09' })])
    expect(dueAccessNotices(grant, new Date('2026-12-08T01:00Z'))).toEqual([expect.objectContaining({ kind: 'access-1', date: '2026-12-09' })])
    expect(dueAccessNotices(grant, new Date('2026-12-02T01:05Z'))).toEqual([])
    expect(dueAccessNotices({ ...grant, expires_at: null }, new Date('2026-12-02T01:00Z'))).toEqual([])
    expect(dueAccessNotices({ ...grant, status: 'blocked' }, new Date('2026-12-02T01:00Z'))).toEqual([])
  })
})
