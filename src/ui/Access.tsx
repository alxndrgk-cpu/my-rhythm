import { useEffect, useId, useState, type FormEvent } from 'react'
import { BookOpen, KeyRound } from 'lucide-react'
import { accessRequest, readDocuments, type AccessKind, type AccessStatus, type LegalDocuments } from '../data/access'
import { supabase } from '../data/cloud'
import type { Rhythm } from '../data/useRhythm'
import { invitationNotice } from '../domain/legal'
import { ZONE } from '../../supabase/functions/_shared/rhythm/model.ts'
import { Modal } from './common'

export const accessKinds: Record<AccessKind, string> = { month: 'Месячный', year: 'Годовой', permanent: 'Бессрочный' }
const statuses: Record<AccessStatus, string> = { active: 'Доступ действует', expired: 'Срок доступа закончился', blocked: 'Доступ заблокирован', none: 'Доступ не назначен' }
const formatter = new Intl.DateTimeFormat('ru-RU', { timeZone: ZONE, dateStyle: 'medium', timeStyle: 'short' })
export const accessDate = (value?: string | null) => value && Number.isFinite(Date.parse(value)) ? formatter.format(new Date(value)) : '—'
const errorMessage = (error: unknown) => error && typeof error === 'object' && 'message' in error ? String(error.message) : 'Операцию выполнить не удалось.'

export function AccessPill({ status, kind, days }: { status?: AccessStatus; kind?: AccessKind | null; days?: number }) {
  const near = status === 'active' && days !== undefined && days <= 7
  const label = status === 'active' && kind === 'permanent' ? 'Бессрочный доступ' : near ? 'Срок скоро закончится' : status ? statuses[status] : 'Доступ не подтверждён'
  return <span className={'pill ' + (near ? 'planned' : status === 'active' ? 'complete' : status === 'expired' || status === 'blocked' ? 'skipped' : 'recovery')}><i />{label}</span>
}

export function useLegal(online: boolean) {
  const [documents, setDocuments] = useState<LegalDocuments>()
  useEffect(() => {
    if (!online) return
    let current = true
    void readDocuments().then(result => { if (current) setDocuments(result) }).catch(() => {})
    return () => { current = false }
  }, [online])
  return documents
}

export function LegalLinks({ documents }: { documents?: LegalDocuments }) {
  const id = useId()
  const [expanded, setExpanded] = useState<'terms' | 'privacy'>()
  return <div className="stack compact">{(['terms', 'privacy'] as const).map(kind => {
    const document = documents?.[kind]
    const panel = `${id}-${kind}`
    return <div key={kind}><a className="text-link" href={'#' + panel} aria-controls={panel} aria-expanded={expanded === kind} onClick={event => {
      event.preventDefault(); setExpanded(expanded === kind ? undefined : kind)
    }}>{kind === 'terms' ? 'Пользовательское соглашение' : 'Политика обработки персональных данных'}</a>
      <section id={panel} hidden={expanded !== kind}>
        {document ? <>
          <p className="muted">Версия {document.version} · опубликовано {accessDate(document.published_at)}
            {document.effective_on && ` · действует с ${document.effective_on.split('-').reverse().join('.')}`}</p>
          {document.operator_name && <p>Владелец приложения — {document.operator_name}</p>}
          {document.contact_email && <p><a className="text-link" href={'mailto:' + document.contact_email}>{document.contact_email}</a></p>}
          <div className="legal-text">{document.body}</div>
        </> : <p className="muted">Утверждённая редакция пока недоступна.</p>}
      </section>
    </div>
  })}</div>
}

function LegalChecks({ documents, accepted, consent, onAccept, onConsent }: { documents?: LegalDocuments; accepted: boolean; consent: boolean;
  onAccept: (next: boolean) => void; onConsent: (next: boolean) => void }) {
  return <>
    <LegalLinks documents={documents} />
    <label className="toggle"><input type="checkbox" required checked={accepted} onChange={event => onAccept(event.target.checked)} />
      Я принимаю условия пользовательского соглашения</label>
    {documents?.privacy?.requires_consent && <label className="toggle"><input type="checkbox" required checked={consent} onChange={event => onConsent(event.target.checked)} />
      Я даю согласие на обработку персональных данных в соответствии с политикой</label>}
  </>
}

export function Registration({ online, documents, onClose }: { online: boolean; documents?: LegalDocuments; onClose: () => void }) {
  const [email, setEmail] = useState(''), [code, setCode] = useState(''), [password, setPassword] = useState('')
  const [accepted, accept] = useState(false), [consent, allow] = useState(false)
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [done, setDone] = useState(false)
  const available = !!documents?.open && !!documents.terms && !!documents.privacy
  useEffect(() => { accept(false); allow(false) }, [documents?.terms?.version, documents?.privacy?.version])
  async function register(event: FormEvent) {
    event.preventDefault()
    if (!available || !online || busy || !accepted) return
    setBusy(true); setError('')
    try {
      const { ticket } = await accessRequest<{ ticket: string }>({ action: 'prepare', email, code, terms: documents.terms!.version,
        privacy: documents.privacy!.version, accepted, consent })
      const result = await supabase!.auth.signUp({ email: email.trim().toLowerCase(), password,
        options: { emailRedirectTo: new URL(import.meta.env.BASE_URL, location.origin).href, data: { rhythm_ticket: ticket } } })
      if (result.error) throw Error('Регистрация не завершилась. Проверьте адрес почты и актуальность приглашения или обратитесь к администратору.')
      setPassword(''); setCode(''); setDone(true)
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }
  return <Modal title="Регистрация" onClose={() => { if (!busy) onClose() }}>
    {done ? <p className="notice" role="status">Откройте письмо от «Моего ритма» и подтвердите адрес. Затем войдите в приложение.</p> : <form className="stack" onSubmit={register}>
      <label className="field"><span>Почта</span><input type="email" required autoComplete="email" maxLength={254} value={email} onChange={event => setEmail(event.target.value)} /></label>
      <label className="field"><span>Пароль</span><input type="password" required minLength={8} maxLength={72} autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} /></label>
      <label className="field"><span>Код приглашения</span><input required maxLength={80} autoComplete="off" autoCapitalize="characters"
        spellCheck={false} value={code} onChange={event => setCode(event.target.value)} /></label>
      <small className="muted">{invitationNotice}</small>
      <LegalChecks documents={documents} accepted={accepted} consent={consent} onAccept={accept} onConsent={allow} />
      {!available && <p className="notice">Регистрация сейчас закрыта. За информацией обратитесь к администратору.</p>}
      {error && <p className="notice error" role="alert">{error}</p>}
      <button className="button primary" disabled={!available || !online || busy || !accepted || (!!documents?.privacy?.requires_consent && !consent)}>Зарегистрироваться</button>
    </form>}
  </Modal>
}

export function MyAccess({ data }: { data: Rhythm }) {
  const [expanded, expand] = useState(false), [code, setCode] = useState(''), [busy, setBusy] = useState(false), [message, setMessage] = useState('')
  const access = data.access
  const value = access.value
  return <section className="card settings-card" id="my-access">
    <div className="section-head"><h2>Мой доступ</h2><KeyRound className="accent" size={22} /></div>
    {data.account ? <>
      <AccessPill status={access.status} kind={value?.kind} days={access.days} />
      {value?.kind && <dl className="fact-list">
        <div><dt>Тип доступа</dt><dd>{accessKinds[value.kind]}</dd></div>
        <div><dt>Дата активации</dt><dd>{accessDate(value.activated_at)}</dd></div>
        {value.expires_at && <><div><dt>Дата окончания</dt><dd>{accessDate(value.expires_at)}</dd></div><div><dt>Осталось дней</dt><dd>{access.days ?? '—'}</dd></div></>}
      </dl>}
      {!access.canWrite && <p className="muted">Дневник доступен для просмотра. Для запуска и редактирования тренировок нужен действующий доступ, подтверждённый сервером.</p>}
      {access.status === 'blocked' && <p className="muted">Обратитесь к администратору для восстановления доступа.</p>}
      {value?.kind !== 'permanent' && access.status !== 'blocked' && <>
        <button className="button secondary" aria-expanded={expanded} onClick={() => expand(!expanded)}>Продлить доступ</button>
        {expanded && <form className="stack compact" onSubmit={async event => {
          event.preventDefault(); setBusy(true); setMessage('')
          try {
            await accessRequest({ action: 'redeem', code }); await access.update(); await data.sync()
            setMessage('Код принят.'); setCode(''); expand(false)
          } catch (error) { setMessage(errorMessage(error)) }
          finally { setBusy(false) }
        }}><label className="field"><span>Новый код приглашения</span><input required autoComplete="off" spellCheck={false} maxLength={80} value={code} onChange={event => setCode(event.target.value)} /></label>
          <button className="button primary" disabled={busy || !data.online}>Применить код</button></form>}
      </>}
      {message && <p className="notice" role="status">{message}</p>}
    </> : <p className="muted">Войдите в существующий аккаунт или зарегистрируйтесь по индивидуальному коду.</p>}
  </section>
}

export function LegalSettings({ data, documents }: { data: Rhythm; documents?: LegalDocuments }) {
  const [accepted, accept] = useState(false), [consent, allow] = useState(false), [busy, setBusy] = useState(false), [message, setMessage] = useState('')
  const value = data.access.value
  const acknowledge = data.account && documents?.terms && documents.privacy && (!value?.terms_accepted || !value?.privacy_accepted)
  useEffect(() => { accept(false); allow(false) }, [documents?.terms?.version, documents?.privacy?.version])
  return <section className="card settings-card">
    <div className="section-head"><h2>Документы</h2><BookOpen className="accent" size={22} /></div>
    {acknowledge ? <form className="stack compact" onSubmit={async event => {
      event.preventDefault(); setBusy(true); setMessage('')
      try {
        const { error } = await supabase!.rpc('rhythm_access_acknowledge', { p_terms: documents.terms!.version, p_privacy: documents.privacy!.version,
          p_accepted: accepted, p_consent: consent })
        if (error) throw error
        await data.access.update(); setMessage('Ознакомление подтверждено.')
      } catch (error) { setMessage(errorMessage(error)) }
      finally { setBusy(false) }
    }}><LegalChecks documents={documents} accepted={accepted} consent={consent} onAccept={accept} onConsent={allow} />
      <button className="button secondary" disabled={busy || !data.online || !accepted}>Подтвердить ознакомление</button></form> : <LegalLinks documents={documents} />}
    {message && <p className="notice" role="status">{message}</p>}
  </section>
}
