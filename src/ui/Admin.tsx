import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Copy, LockKeyhole, Shield } from 'lucide-react'
import { accessRequest, type AccessKind, type AccessStatus, type LegalDocuments } from '../data/access'
import { termsDraft, privacyDraft } from '../domain/legal'
import { AccessPill, accessDate, accessKinds } from './Access'
import { Modal, Num } from './common'

type User = { id: string; email: string | null; created_at: string; kind: AccessKind | null; activated_at: string | null;
  expires_at: string | null; status: AccessStatus; confirmed: boolean }
type Invitation = { id: string; suffix: string; kind: 'month' | 'year'; created_at: string; valid_until: string;
  used_at: string | null; revoked_at: string | null; comment: string; status: 'active' | 'used' | 'expired' | 'revoked' }
interface Overview { registration_paused: boolean; user_limit: number | null; documents: LegalDocuments;
  counts: Record<'total' | 'active' | 'expired' | 'blocked', number>; users: User[]; invites: Invitation[];
  audit: { operation: string; target_id: string | null; happened_at: string }[] }
const stateLabels = { active: 'Активное', used: 'Использовано', expired: 'Просрочено', revoked: 'Отозвано' }
const auditLabels: Record<string, string> = { open: 'Вход в панель', invite: 'Создание приглашения', revoke: 'Отзыв приглашения', grant: 'Изменение срока',
  block: 'Изменение блокировки', policy: 'Настройки регистрации', documents: 'Публикация документов', enable: 'Включение закрытого доступа' }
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
    setValue(await overview(ticket)); setMessage('Изменения сохранены.')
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
            <option value="month">1 календарный месяц</option><option value="year">1 календарный год</option></select></label>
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
  const [termsVersion, setTermsVersion] = useState(value.documents.terms?.version ?? '')
  const [policyVersion, setPolicyVersion] = useState(value.documents.privacy?.version ?? '')
  const [terms, setTerms] = useState(value.documents.terms?.body ?? termsDraft), [policy, setPolicy] = useState(value.documents.privacy?.body ?? privacyDraft)
  const [consent, setConsent] = useState(!!value.documents.privacy?.requires_consent), [approved, approve] = useState(false)
  return <>
    <form className="subcard stack" onSubmit={event => { event.preventDefault(); save('policy', { paused, user_limit: limit }) }}>
      <label className="toggle"><input type="checkbox" checked={paused} disabled={!value.documents.terms || !value.documents.privacy} onChange={event => pause(event.target.checked)} />Приостановить регистрацию</label>
      {(!value.documents.terms || !value.documents.privacy) && <p className="muted">Для открытия регистрации опубликуйте согласованные документы.</p>}
      <Num label="Максимум зарегистрированных аккаунтов" optional placeholder="Без лимита" min={1} max={1_000_000} value={limit} onChange={setLimit} />
      <button className="button secondary" disabled={busy}>Сохранить настройки регистрации</button>
    </form>
    <details className="detail-row"><summary>Публикация документов</summary>
      <form className="stack" onSubmit={event => {
        event.preventDefault()
        save('documents', { approved, terms: { version: termsVersion, body: terms }, privacy: { version: policyVersion, body: policy, requires_consent: consent } })
      }}>
        <label className="field"><span>Версия соглашения</span><input required maxLength={32} value={termsVersion} onChange={event => setTermsVersion(event.target.value)} /></label>
        <label className="field"><span>Текст соглашения</span><textarea required rows={8} maxLength={30000} value={terms} onChange={event => setTerms(event.target.value)} /></label>
        <label className="field"><span>Версия политики</span><input required maxLength={32} value={policyVersion} onChange={event => setPolicyVersion(event.target.value)} /></label>
        <label className="field"><span>Текст политики</span><textarea required rows={8} maxLength={30000} value={policy} onChange={event => setPolicy(event.target.value)} /></label>
        <label className="toggle"><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />Требовать отдельное согласие на обработку данных</label>
        <label className="toggle"><input type="checkbox" required checked={approved} onChange={event => approve(event.target.checked)} />Я проверил тексты и подтверждаю публикацию</label>
        <button className="button primary" disabled={busy || !approved}>Опубликовать документы</button>
      </form>
    </details>
  </>
}
