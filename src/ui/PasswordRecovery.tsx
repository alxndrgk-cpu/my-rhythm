import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { KeyRound } from 'lucide-react'
import { createRecoveryClient } from '../data/cloud'
import { invalidRecoveryLink, passwordIssue, recoveryRequestNotice, type RecoveryLink } from '../domain/recovery'
import { Modal } from './common'

type AuthFailure = { code?: string; status?: number }
const temporarilyUnavailable = (error: AuthFailure) => !error.status || error.status >= 500 || error.status === 429

function RecoveryRequestForm({ email: initialEmail = '' }: { email?: string }) {
  const [email, setEmail] = useState(initialEmail)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)

  async function request(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setError('')
    const address = email.trim()
    if (address.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setError('Введите корректный адрес электронной почты.'); return
    }
    if (!navigator.onLine) { setError('Нет подключения к интернету. Подключитесь и попробуйте снова.'); return }
    const client = createRecoveryClient()
    if (!client) { setError('Восстановление пароля сейчас недоступно.'); return }
    setBusy(true)
    try {
      await client.auth.resetPasswordForEmail(address)
    } catch { /* The result shown to the user never depends on whether the address exists. */ }
    finally { setBusy(false); setSent(true) }
  }

  if (sent) return <p className="notice" role="status">{recoveryRequestNotice}</p>
  return <form className="stack" noValidate onSubmit={request}>
    <p className="muted">Укажите почту облачного аккаунта. По ссылке из письма можно задать новый пароль.</p>
    <label className="field"><span>Электронная почта</span><input type="email" autoComplete="email" autoCapitalize="none"
      spellCheck={false} required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} /></label>
    {error && <p className="notice error" role="alert">{error}</p>}
    <button className="button primary" disabled={busy}>{busy ? 'Запрашиваем письмо…' : 'Отправить ссылку'}</button>
  </form>
}

export function PasswordRecoveryRequest({ email, onClose }: { email: string; onClose: () => void }) {
  return <Modal title="Восстановление пароля" onClose={onClose}><RecoveryRequestForm email={email} /></Modal>
}

export function PasswordRecoveryScreen({ link, onExit }: { link: RecoveryLink; onExit: () => void }) {
  const [password, setPassword] = useState(''), [confirmation, setConfirmation] = useState('')
  const [visible, setVisible] = useState(false), [busy, setBusy] = useState(false)
  const [invalid, setInvalid] = useState(!link.token), [sent, setSent] = useState(false)
  const [requesting, setRequesting] = useState(false), [error, setError] = useState('')
  const recovery = useRef<ReturnType<typeof createRecoveryClient>>(null)
  const verified = useRef(false)
  const mounted = useRef(false)

  useLayoutEffect(() => {
    mounted.current = true
    const splash = document.getElementById('startup-screen')
    if (splash) { splash.dataset.managed = 'true'; splash.dataset.complete = 'true' }
    return () => {
      mounted.current = false
      if (verified.current) void recovery.current?.auth.signOut({ scope: 'local' }).catch(() => {})
    }
  }, [])

  async function update(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const issue = passwordIssue(password, confirmation)
    setError(issue)
    if (issue) return
    if (!navigator.onLine) { setError('Нет подключения к интернету. Подключитесь и попробуйте снова.'); return }
    const client = recovery.current ??= createRecoveryClient()
    if (!client || !link.token) { setInvalid(true); return }
    setBusy(true)
    try {
      if (!verified.current) {
        const result = await client.auth.verifyOtp({ type: 'recovery', token_hash: link.token })
        if (result.error || !result.data.session) {
          if (result.error && temporarilyUnavailable(result.error)) setError('Не удалось проверить ссылку. Попробуйте ещё раз чуть позже.')
          else setInvalid(true)
          return
        }
        if (!mounted.current) { void client.auth.signOut({ scope: 'local' }).catch(() => {}); return }
        verified.current = true
      }
      const { error: updateError } = await client.auth.updateUser({ password })
      if (updateError) {
        if (updateError.code === 'same_password') setError('Выберите пароль, который отличается от текущего.')
        else if (updateError.code === 'weak_password') setError('Этот пароль слишком простой. Выберите более сложный.')
        else if (updateError.status === 401 || updateError.code === 'session_not_found' || updateError.code === 'reauthentication_needed') setInvalid(true)
        else setError('Не удалось сохранить пароль. Попробуйте ещё раз.')
        return
      }
      setPassword(''); setConfirmation(''); setVisible(false); setSent(true)
      verified.current = false
      void client.auth.signOut({ scope: 'local' }).catch(() => {})
    } catch { setError('Сервис восстановления временно недоступен. Попробуйте ещё раз.') }
    finally { setBusy(false) }
  }

  return <main className="recovery-page">
    <section className="card stack recovery-card">
      <div className="section-head"><h1>Восстановление пароля</h1><KeyRound size={25} className="accent" aria-hidden="true" /></div>
      {sent ? <p className="notice" role="status">Пароль обновлён. Теперь можно войти с новым паролем.</p> : invalid ? <>
        <p className="notice error" role="alert">{invalidRecoveryLink}</p>
        {requesting ? <RecoveryRequestForm /> : <button type="button" className="button primary" onClick={() => setRequesting(true)}>Запросить новую ссылку</button>}
      </> : <form className="stack" noValidate onSubmit={update}>
        <p className="muted">Придумайте новый пароль длиной не менее 8 символов.</p>
        <label className="field"><span>Новый пароль</span><input type={visible ? 'text' : 'password'} autoComplete="new-password"
          autoCapitalize="none" spellCheck={false} required maxLength={72} value={password} onChange={event => setPassword(event.target.value)} /></label>
        <label className="field"><span>Повторите новый пароль</span><input type={visible ? 'text' : 'password'} autoComplete="new-password"
          autoCapitalize="none" spellCheck={false} required maxLength={72} value={confirmation} onChange={event => setConfirmation(event.target.value)} /></label>
        <label className="toggle"><input type="checkbox" checked={visible} onChange={event => setVisible(event.target.checked)} />Показать пароли</label>
        {error && <p className="notice error" role="alert">{error}</p>}
        <button className="button primary" disabled={busy}>{busy ? 'Сохраняем пароль…' : 'Сохранить новый пароль'}</button>
      </form>}
      <button type="button" className="button secondary" disabled={busy} onClick={onExit}>{sent ? 'Перейти ко входу' : 'Вернуться в приложение'}</button>
    </section>
  </main>
}
