import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Copy, LockKeyhole, Shield } from 'lucide-react'
import { accessRequest, type AccessKind, type AccessStatus, type LegalDocuments } from '../data/access'
import { AccessPill, accessDate, accessKinds } from './Access'
import { Modal, Num } from './common'

type User = { id: string; email: string | null; created_at: string; kind: AccessKind | null; activated_at: string | null;
  expires_at: string | null; status: AccessStatus; confirmed: boolean }
type Invitation = { id: string; suffix: string; kind: 'month' | 'year'; created_at: string; valid_until: string;
  used_at: string | null; revoked_at: string | null; comment: string; status: 'active' | 'used' | 'expired' | 'revoked' }
type DraftDocument = { version: string; effective_on: string; body: string }
type LegalDraft = { operator_name: string; contact_email: string; terms: DraftDocument; privacy: DraftDocument & { requires_consent: boolean } }
interface Overview { registration_paused: boolean; user_limit: number | null; documents: LegalDocuments;
  drafts?: { revision: number; updated_at: string | null; payload: Partial<LegalDraft> };
  counts: Record<'total' | 'active' | 'expired' | 'blocked', number>; users: User[]; invites: Invitation[];
  audit: { operation: string; target_id: string | null; happened_at: string }[] }
const stateLabels = { active: 'Активное', used: 'Использовано', expired: 'Просрочено', revoked: 'Отозвано' }
const auditLabels: Record<string, string> = { open: 'Вход в панель', invite: 'Создание приглашения', revoke: 'Отзыв приглашения', grant: 'Изменение срока',
  block: 'Изменение блокировки', policy: 'Настройки регистрации', save_drafts: 'Сохранение черновиков', documents: 'Публикация документов', enable: 'Включение закрытого доступа' }
const errorText = (cause: unknown) => cause instanceof Error ? cause.message : 'Операцию выполнить не удалось.'

export function AdminCard({ online, owner }: { online: boolean; owner: string }) {
  const [open, setOpen] = useState(false)
  return <section className="card settings-card">
    <div className="section-head"><h2>Администрирование</h2><Shield size={22} className="accent" /></div>
    <button className="button secondary" disabled={!online} onClick={() => setOpen(true)}>Открыть панель</button>
    {open && <AdminPanel owner={owner} onClose={() => setOpen(false)} />}
  </section>
}

function AdminPanel({ owner, onClose }: { owner: string; onClose: () => void }) {
  const [password, setPassword] = useState(''), [ticket, setTicket] = useState(''), [value, setValue] = useState<Overview>()
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState(''), [code, setCode] = useState('')
  const [tab, setTab] = useState<'users' | 'invites' | 'policy' | 'audit'>('users')
  const [userOffset, setUserOffset] = useState(0), [inviteOffset, setInviteOffset] = useState(0)
  const [kind, setKind] = useState<'month' | 'year'>('month'), [days, setDays] = useState(30), [comment, setComment] = useState('')
  const issued = useRef('')
  const cancel = useRef(false)
  useEffect(() => {
    cancel.current = false
    return () => {
      cancel.current = true
      if (issued.current) void accessRequest({ action: 'close', ticket: issued.current }).catch(() => {})
    }
  }, [])
  useEffect(() => {
    if (!ticket) return
    const timeout = window.setTimeout(() => {
      setTicket(''); setValue(undefined); setCode(''); setError('Срок подтверждения вышел. Введите пароль ещё раз.')
    }, 5 * 60_000)
    return () => clearTimeout(timeout)
  }, [ticket])

  const overview = (credential: string, users = userOffset, invites = inviteOffset) =>
    accessRequest<Overview>({ action: 'overview', ticket: credential, values: { user_offset: users, invite_offset: invites } })
  const operation = async (task: () => Promise<void>) => {
    setBusy(true); setError(''); setMessage('')
    try { await task() }
    catch (cause) {
      const info = errorText(cause)
      if (/Войдите в панель заново|Раздел доступен владельцу/.test(info)) { setTicket(''); setValue(undefined); setCode('') }
      setError(info)
    } finally { setBusy(false) }
  }
  function unlock(event: FormEvent) {
    event.preventDefault()
    const entered = password
    setPassword('')
    void operation(async () => {
      const result = await accessRequest<{ ticket: string }>({ action: 'unlock', password: entered })
      if (cancel.current) { await accessRequest({ action: 'close', ticket: result.ticket }); return }
      issued.current = result.ticket
      const resultView = await overview(result.ticket, 0, 0)
      if (!cancel.current) { setUserOffset(0); setInviteOffset(0); setValue(resultView); setTicket(result.ticket) }
    })
  }
  const command = (action: string, values: object) => operation(async () => {
    const reply = await accessRequest<{ code?: string }>({ action, values, ticket })
    if (reply.code) { setCode(reply.code); setComment('') }
    setValue(await overview(ticket)); setMessage(action === 'save_drafts' ? 'Черновики сохранены.' : 'Изменения сохранены.')
  })
  const page = (users: number, invites: number) => operation(async () => {
    setValue(await overview(ticket, users, invites)); setUserOffset(users); setInviteOffset(invites)
  })

  return <Modal title="Администрирование" onClose={onClose}>
    {error && <p className="notice error" role="alert">{error}</p>}
    {!ticket || !value ? <form className="stack" onSubmit={unlock}>
      <p className="muted">Подтвердите пароль аккаунта владельца для этого входа в панель.</p>
      <label className="field"><span>Пароль владельца</span><input type="password" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)} /></label>
      <button className="button primary" disabled={busy}><LockKeyhole size={17} />Подтвердить пароль</button>
    </form> : <div className="stack">
      <dl className="admin-counts">{([['total', 'Зарегистрировано'], ['active', 'Доступ действует'], ['expired', 'Срок истёк'], ['blocked', 'Заблокировано']] as const)
        .map(([key, label]) => <div className="subcard" key={key}><dt>{label}</dt><dd>{value.counts[key]}</dd></div>)}</dl>
      <div className="chips" aria-label="Разделы панели">{([['users', 'Пользователи'], ['invites', 'Приглашения'], ['policy', 'Регистрация'], ['audit', 'Журнал']] as const)
        .map(([key, label]) => <button className={'chip ' + (tab === key ? 'active' : '')} aria-pressed={tab === key} onClick={() => setTab(key)} key={key}>{label}</button>)}</div>
      {message && <p className="notice" role="status">{message}</p>}
      {tab === 'users' && <>
        {value.users.map(user => <article className="subcard stack compact" key={user.id}>
          <div className="section-head"><strong className="admin-email">{user.email ?? 'Адрес отсутствует'}</strong><AccessPill status={user.status} kind={user.kind} /></div>
          <dl className="fact-list"><div><dt>Регистрация</dt><dd>{accessDate(user.created_at)}</dd></div>
            <div><dt>Тип доступа</dt><dd>{user.kind ? accessKinds[user.kind] : '—'}</dd></div>
            <div><dt>Активация</dt><dd>{accessDate(user.activated_at)}</dd></div>
            {user.expires_at && <div><dt>Окончание</dt><dd>{accessDate(user.expires_at)}</dd></div>}</dl>
          {!user.confirmed && <p className="muted">Адрес почты ожидает подтверждения.</p>}
          {user.id === owner ? <small className="muted">Владелец приложения</small> : <div className="chips">
            {user.kind !== 'permanent' && <><button className="chip" disabled={busy} onClick={() => void command('grant', { id: user.id, kind: 'month' })}>Добавить месяц</button>
              <button className="chip" disabled={busy} onClick={() => void command('grant', { id: user.id, kind: 'year' })}>Добавить год</button>
              <button className="chip" disabled={busy} onClick={() => void command('grant', { id: user.id, kind: 'permanent' })}>Бессрочно</button></>}
            <button className="chip" disabled={busy} onClick={() => void command('block', { id: user.id, blocked: user.status !== 'blocked' })}>{user.status === 'blocked' ? 'Разблокировать' : 'Заблокировать'}</button>
          </div>}
        </article>)}
        <Pager offset={userOffset} count={value.users.length} busy={busy} go={offset => void page(offset, inviteOffset)} />
      </>}
      {tab === 'invites' && <>
        <form className="subcard stack compact" onSubmit={event => { event.preventDefault(); void command('invite', { kind, days, comment }) }}>
          <h3>Создать приглашение</h3>
          <div className="form-grid"><label className="field"><span>Срок доступа</span><select value={kind} onChange={event => setKind(event.target.value as typeof kind)}>
            <option value="month">1 месяц</option><option value="year">1 год</option></select></label>
            <Num label="Срок приглашения, дней" min={1} max={365} value={days} onChange={setDays} /></div>
          <label className="field"><span>Внутренний комментарий</span><input maxLength={400} value={comment} onChange={event => setComment(event.target.value)} /></label>
          <button className="button primary" disabled={busy}>Создать код</button>
        </form>
        {code && <div className="notice stack compact"><label className="field"><span>Новый код показывается один раз</span><input readOnly value={code} /></label>
          <button className="button secondary" onClick={async () => {
            try { await navigator.clipboard.writeText(code); setMessage('Код скопирован.') }
            catch { setMessage('Выделите код и скопируйте его вручную.') }
          }}><Copy size={16} />Копировать код</button></div>}
        {value.invites.map(invite => <article className="subcard stack compact" key={invite.id}>
          <div className="section-head"><strong>•••• {invite.suffix.toUpperCase()}</strong><span className={'pill ' + (invite.status === 'active' ? 'complete' : invite.status === 'used' ? 'recovery' : 'skipped')}>{stateLabels[invite.status]}</span></div>
          <p className="muted">{accessKinds[invite.kind]} · до {accessDate(invite.valid_until)}</p>
          {invite.used_at && <p className="muted">Использовано {accessDate(invite.used_at)}</p>}
          {invite.comment && <p className="admin-email">{invite.comment}</p>}
          {invite.status === 'active' && <button className="button secondary" disabled={busy} onClick={() => void command('revoke', { id: invite.id })}>Отозвать приглашение</button>}
        </article>)}
        <Pager offset={inviteOffset} count={value.invites.length} busy={busy} go={offset => void page(userOffset, offset)} />
      </>}
      {tab === 'policy' && <PolicyForm key={`${value.registration_paused}:${value.user_limit}:${value.documents.terms?.version}:${value.documents.privacy?.version}`} value={value} busy={busy} save={command} />}
      {tab === 'audit' && <div className="stack compact">{value.audit.map((entry, index) => <p className="subcard" key={index}>
        <strong>{auditLabels[entry.operation] ?? entry.operation}</strong><small className="block muted">{accessDate(entry.happened_at)}{entry.target_id ? ' · ' + entry.target_id.slice(-8) : ''}</small></p>)}</div>}
    </div>}
  </Modal>
}

function Pager({ offset, count, busy, go }: { offset: number; count: number; busy: boolean; go: (offset: number) => void }) {
  if (!offset && count < 100) return null
  return <div className="chips"><button className="chip" disabled={busy || !offset} onClick={() => go(offset - 100)}>Предыдущая страница</button>
    <button className="chip" disabled={busy || count < 100} onClick={() => go(offset + 100)}>Следующая страница</button></div>
}

function PolicyForm({ value, busy, save }: { value: Overview; busy: boolean; save: (action: string, values: object) => void }) {
  const [paused, pause] = useState(value.registration_paused), [limit, setLimit] = useState(value.user_limit)
  return <>
    <form className="subcard stack" onSubmit={event => { event.preventDefault(); save('policy', { paused, user_limit: limit }) }}>
      <label className="toggle"><input type="checkbox" checked={paused} disabled={!value.documents.terms || !value.documents.privacy} onChange={event => pause(event.target.checked)} />Приостановить регистрацию</label>
      {(!value.documents.terms || !value.documents.privacy) && <p className="muted">Для открытия регистрации опубликуйте согласованные документы.</p>}
      <Num label="Максимум зарегистрированных аккаунтов" optional placeholder="Без лимита" min={1} max={1_000_000} value={limit} onChange={setLimit} />
      <button className="button secondary" disabled={busy}>Сохранить настройки регистрации</button>
    </form>
    <details className="detail-row"><summary>Юридические документы</summary>
      <LegalDraftForm key={value.drafts?.revision ?? 0} value={value} busy={busy} save={save} />
    </details>
  </>
}

function LegalDraftForm({ value, busy, save }: { value: Overview; busy: boolean; save: (action: string, values: object) => void }) {
  const original = value.drafts?.payload
  const [saved] = useState<LegalDraft>(() => ({
    operator_name: original?.operator_name ?? value.documents.privacy?.operator_name ?? '',
    contact_email: original?.contact_email ?? value.documents.privacy?.contact_email ?? '',
    terms: original?.terms ?? { version: '', effective_on: '', body: value.documents.terms?.body ?? '' },
    privacy: original?.privacy ?? { version: '', effective_on: '', body: value.documents.privacy?.body ?? '', requires_consent: !!value.documents.privacy?.requires_consent },
  }))
  const [draft, setDraft] = useState(saved)
  const [approved, approve] = useState(false)
  const expected_revision = value.drafts?.revision ?? 0
  const changed = !original?.terms || !original.privacy || draft !== saved
  const complete = draft.operator_name.trim().length >= 3 && /^\S+@[^\s@]+\.[^\s@]+$/.test(draft.contact_email.trim()) &&
    [draft.terms, draft.privacy].every(document => /^[a-zA-Z0-9._-]{1,32}$/.test(document.version) && !!document.effective_on &&
      !!document.body.trim() && !/\[\[|будет заполнено владельцем/i.test(document.body))
  const edit = (change: Partial<LegalDraft>) => { setDraft(current => ({ ...current, ...change })); approve(false) }
  const placeholder = 'Будет заполнено владельцем перед публикацией'
  return <div className="stack">
    <p className="muted">Черновики видны только владельцу. Сохранение черновика не изменяет действующие редакции.</p>
    {value.drafts?.updated_at && <p className="muted">Сохранено {accessDate(value.drafts.updated_at)}</p>}
    <form className="stack" noValidate onSubmit={event => { event.preventDefault(); save('save_drafts', { expected_revision, draft }) }}>
      <label className="field"><span>ФИО или наименование владельца</span><input maxLength={240} placeholder={placeholder} value={draft.operator_name} onChange={event => edit({ operator_name: event.target.value })} /></label>
      <label className="field"><span>Контактная электронная почта</span><input type="email" maxLength={254} placeholder={placeholder} value={draft.contact_email} onChange={event => edit({ contact_email: event.target.value })} /></label>
      {(['terms', 'privacy'] as const).map(kind => {
        const document = draft[kind]
        const title = kind === 'terms' ? 'Соглашение' : 'Политика'
        const change = (fields: Partial<DraftDocument>) => edit(kind === 'terms' ? { terms: { ...draft.terms, ...fields } } : { privacy: { ...draft.privacy, ...fields } })
        return <section className="subcard stack compact" key={kind}>
          <h3>{kind === 'terms' ? 'Пользовательское соглашение' : 'Политика обработки персональных данных'}</h3>
          <label className="field"><span>{title} · версия</span><input maxLength={32} value={document.version} onChange={event => change({ version: event.target.value })} /></label>
          <label className="field"><span>{title} · дата вступления в силу</span><input type="date" value={document.effective_on} onChange={event => change({ effective_on: event.target.value })} /></label>
          <label className="field"><span>{title} · текст</span><textarea rows={8} maxLength={30000} value={document.body} onChange={event => change({ body: event.target.value })} /></label>
        </section>
      })}
      <label className="toggle"><input type="checkbox" checked={draft.privacy.requires_consent} onChange={event => edit({ privacy: { ...draft.privacy, requires_consent: event.target.checked } })} />Требовать отдельное общее согласие на обработку данных</label>
      <button className="button secondary" disabled={busy || !changed}>Сохранить черновики</button>
    </form>
    <label className="toggle"><input type="checkbox" disabled={changed || !complete} checked={approved} onChange={event => approve(event.target.checked)} />Я проверил согласованные тексты и подтверждаю публикацию</label>
    {(!complete || changed) && <p className="muted">Для публикации заполните реквизиты, согласуйте все отмеченные места и сохраните черновики.</p>}
    <button className="button primary" disabled={busy || changed || !complete || !approved} onClick={() => save('documents', { expected_revision, approved })}>Опубликовать документы</button>
  </div>
}
