import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Bell, Check, Cloud, Database, Download, Dumbbell, Globe2, Monitor, Moon, Sun, Upload, X } from 'lucide-react'
import { EQUIPMENT, numberFmt, todayAt, ZONE, type Preferences, type Program } from '../../supabase/functions/_shared/rhythm/model.ts'
import { download, exportBackup, importBackup } from '../data/backup'
import { pushConfigured, readPushStatus, subscribePush, supabase, testPush, unsubscribePush, type PushStatus } from '../data/cloud'
import { readLocal } from '../data/local'
import type { Rhythm } from '../data/useRhythm'
import { historyCsv } from '../domain/training'
import { normalizeNumericText, parseNumericText } from '../domain/numbers'
import { Heading, Modal } from './common'
import { LegalSettings, MyAccess, Registration, useLegal } from './Access'
import { AdminCard } from './Admin'
import { PasswordRecoveryRequest } from './PasswordRecovery'
import { go } from './App'

export function Settings({ data }: { data: Rhythm }) {
  const [registering, setRegistering] = useState(false)
  const [recovering, setRecovering] = useState(false)
  const documents = useLegal(data.online)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [backup, setBackup] = useState<File>()
  const [weight, setWeight] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [offlineReady, setOfflineReady] = useState(Boolean(navigator.serviceWorker?.controller))
  const [push, setPush] = useState<{ userId: string; online: boolean; status: PushStatus }>()
  const userId = data.account?.id
  const online = data.online
  const pushStatus = userId && pushConfigured
    ? push?.userId === userId && push.online === online ? push.status : 'checking'
    : 'disconnected'
  const file = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const worker = navigator.serviceWorker
    const update = () => setOfflineReady(Boolean(worker?.controller))
    worker?.addEventListener('controllerchange', update)
    update()
    return () => worker?.removeEventListener('controllerchange', update)
  }, [])
  useEffect(() => {
    if (!userId || !pushConfigured) { setPush(undefined); return }
    if (busy) return
    const worker = navigator.serviceWorker
    let pending: AbortController | undefined
    const refresh = () => {
      pending?.abort()
      const request = new AbortController()
      pending = request
      void readPushStatus(userId, online, request.signal).then(status => {
        if (!request.signal.aborted) setPush({ userId, online, status })
      })
    }
    const onVisible = () => { if (document.visibilityState === 'visible') refresh() }
    refresh()
    worker?.addEventListener('controllerchange', refresh)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      pending?.abort()
      worker?.removeEventListener('controllerchange', refresh)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [userId, online, busy])
  const action = async (task: () => Promise<string>) => {
    setBusy(true); setError(''); setStatus('')
    try { setStatus(await task()) } catch (cause) {
      setError(cause instanceof Error ? cause.message : typeof cause === 'object' && cause && 'message' in cause ? String(cause.message) : String(cause))
    } finally { setBusy(false) }
  }
  function preferences(next: Preferences) {
    return data.save([{ kind: 'preferences', id: 'main', value: next }])
  }
  function program(next: Program) {
    return data.save([{ kind: 'program', id: 'main', value: next }])
  }
  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const client = supabase
    if (!client) return
    const submit = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null
    const register = submit?.value === 'signup' && !data.access.configured
    await action(async () => {
      const home = new URL(import.meta.env.BASE_URL, location.origin).href
      const result = register ? await client.auth.signUp({ email, password, options: { emailRedirectTo: home } }) :
        await client.auth.signInWithPassword({ email, password })
      if (result.error) throw Error(register ? 'Не удалось завершить регистрацию. Проверьте данные и попробуйте снова.' :
        result.error.status && result.error.status < 500 ? 'Не удалось войти. Проверьте почту и пароль или воспользуйтесь восстановлением.' :
          'Сервис входа временно недоступен. Попробуйте ещё раз.')
      setPassword('')
      return register && !result.data.session ? 'Откройте письмо от «Моего ритма» и подтвердите адрес. Затем войдите в приложение.' : 'Вход выполнен.'
    })
  }
  function addWeight(event: FormEvent) {
    event.preventDefault()
    const kg = parseNumericText(weight, 0.01, 1000, 0.01)
    if (kg === undefined) {
      setError('Введите вес от 0,01 до 1000 кг с точностью до двух знаков.'); return
    }
    if (data.program.weights.length >= 200) { setError('В каталоге можно сохранить до 200 значений.'); return }
    setError(''); setWeight('')
    void program({ ...data.program, weights: [...new Set([...data.program.weights, kg])].sort((a,b) => a-b),
      equipment: [...new Set([...data.program.equipment, 'Гантели' as const])] })
  }
  const human = new Intl.DateTimeFormat('ru-RU', { timeZone: ZONE, timeZoneName: 'longOffset', hour: 'numeric' })
    .formatToParts(new Date()).find(item => item.type === 'timeZoneName')?.value.replace('GMT', 'UTC')
  const [reminderEdits, setReminderEdits] = useState<Partial<Record<'morning' | 'evening', string>>>({})
  return <>
    <Heading title="Настройки"><p>Оборудование, уведомления и данные дневника.</p></Heading>
    {(status || error) && <div className={'notice' + (error ? ' error' : '')} role={error ? 'alert' : 'status'}>{error || status}</div>}
    <div className="settings-grid">
      {data.access.configured && <MyAccess key={data.account?.id ?? 'guest'} data={data} />}
      {data.access.configured && data.account && data.access.value?.owner && <AdminCard key={data.account.id} online={data.online} owner={data.account.id} />}
      <section className="card settings-card">
        <div className="section-head"><h2>Внешний вид</h2><Sun size={22} className="accent" /></div>
        <div className="chips">{([{ value: 'dark', label: 'Тёмная', icon: Moon }, { value: 'light', label: 'Светлая', icon: Sun },
          { value: 'system', label: 'Системная', icon: Monitor }] as const).map(({ value, label, icon: Icon }) => <button key={value}
            className={'chip ' + (value === data.preferences.theme ? 'active' : '')} aria-pressed={value === data.preferences.theme}
            onClick={() => preferences({ ...data.preferences, theme: value })}><Icon size={17} />{label}</button>)}</div>
        <div className="lined-row"><span className="feature-icon"><Globe2 size={20} /></span><div><strong>Часовой пояс</strong><p className="muted">{ZONE} · {human}</p></div></div>
      </section>
      <section className="card settings-card">
        <div className="section-head"><h2>Оборудование</h2><Dumbbell size={22} className="accent" /></div>
        <div className="chips">{EQUIPMENT.filter(item => item !== 'Без оборудования').map(item => {
          const enabled = data.program.equipment.includes(item)
          return <button className={'chip ' + (enabled ? 'active' : '')} key={item} aria-pressed={enabled} disabled={!data.access.canWrite} onClick={() => program({ ...data.program, equipment: enabled ?
            data.program.equipment.filter(value => value !== item) : [...data.program.equipment, item] })}>{item}</button>
        })}</div>
        <h3>Доступные веса одной гантели</h3><p className="muted">Добавьте каждый вес, включая комбинации разборных гантелей.</p>
        <div className="chips">{data.program.weights.map(kg => <button key={kg} className="chip" disabled={!data.access.canWrite} aria-label={'Удалить вес ' + numberFmt(kg) + ' кг'}
          onClick={() => program({ ...data.program, weights: data.program.weights.filter(item => item !== kg) })}>{numberFmt(kg)} кг <X size={15} /></button>)}</div>
        <form onSubmit={addWeight} className="inline-form"><input aria-label="Новый вес гантели" disabled={!data.access.canWrite} value={weight} onChange={event => setWeight(normalizeNumericText(event.target.value))} inputMode="decimal" placeholder="Например, 7,5" />
          <button className="button secondary" disabled={!data.access.canWrite}>Добавить вес</button></form>
      </section>
      <section className="card settings-card">
        <div className="section-head"><h2>Напоминания</h2><Bell size={22} className="accent" /></div>
        {(['morning','evening'] as const).map(key => <div key={key} className="reminder-row">
          <label className="toggle"><input type="checkbox" checked={data.preferences[key].enabled} onChange={event =>
            preferences({ ...data.preferences, [key]: { ...data.preferences[key], enabled: event.target.checked } })} />
            {key === 'morning' ? 'Утром · на сегодня' : 'Вечером · на завтра'}</label>
          <input type="time" aria-label={key === 'morning' ? 'Время утреннего напоминания' : 'Время вечернего напоминания'}
            value={reminderEdits[key] ?? data.preferences[key].time} onChange={event => setReminderEdits({ ...reminderEdits, [key]: event.target.value })} />
        </div>)}
        {Object.entries(reminderEdits).some(([key, time]) => time && time !== data.preferences[key as 'morning' | 'evening'].time) &&
          <button className="button secondary" onClick={async () => {
            if (await preferences({ ...data.preferences, morning: { ...data.preferences.morning, time: reminderEdits.morning || data.preferences.morning.time },
              evening: { ...data.preferences.evening, time: reminderEdits.evening || data.preferences.evening.time } })) { setReminderEdits({}); setStatus('Время напоминаний сохранено.') }
          }}>Сохранить время</button>}
        {pushStatus === 'disconnected' && <p className="muted">Для Web Push нужен вход в облако. На iPhone установите приложение через Safari и откройте его с домашнего экрана. Подключите это устройство и разрешите уведомления.</p>}
        {pushStatus === 'unavailable' && <p className="muted" role="status">{online ? 'Не удалось проверить подписку. Попробуйте ещё раз.' : 'Статус подписки можно проверить при подключении к интернету.'}</p>}
        {!pushConfigured && <p className="notice">Сервер Web Push пока не настроен.</p>}
        <div className="stack compact">
          {pushStatus === 'connected' && <p className="push-connected" role="status"><Check size={19} aria-hidden="true" />Устройство подключено</p>}
          {pushStatus === 'checking' && <p className="muted" role="status">Проверяем подписку…</p>}
          {(pushStatus === 'disconnected' || pushStatus === 'unavailable') && <button className="button primary" disabled={busy || !data.account || !pushConfigured || !data.online} onClick={() => action(async () => {
            await subscribePush(data.account!.id); await data.sync(); return 'Это устройство подключено к напоминаниям.'
          })}>Подключить это устройство</button>}
          <button className="button secondary" disabled={busy || !data.account || !pushConfigured || !data.online} onClick={() => action(async () => {
            await testPush(); return 'Сервер отправил тестовое уведомление.'
          })}>Проверить уведомления</button>
          {data.account && pushConfigured && <button className="button quiet" disabled={busy} onClick={() => action(async () => {
            await unsubscribePush(data.account!.id); return 'Уведомления на этом устройстве отключены.'
          })}>Отключить на этом устройстве</button>}
        </div>
      </section>
      <section className="card settings-card">
        <div className="section-head"><h2>Облачный аккаунт</h2><Cloud size={22} className="accent" /></div>
        {data.account ? <div className="stack">
          <div><strong>{data.account.email || 'Облачный профиль на устройстве'}</strong><p className="muted">{data.online ? data.syncStatus : 'Офлайн · изменения сохраняются на устройстве'}</p></div>
          <button className="button secondary" disabled={busy || !data.online} onClick={data.sync}>Синхронизировать</button>
          <button className="button secondary" disabled={busy || !data.access.canWrite} onClick={() => action(async () => {
            const local = await readLocal('guest')
            await data.importEntries(local.entries, local.archivedRuns)
            return 'Данные локального профиля объединены с аккаунтом.'
          })}>Перенести данные из локального профиля</button>
          <button className="button quiet" disabled={busy} onClick={() => action(async () => {
            try { await unsubscribePush(data.account!.id) } catch (cause) { if (data.online) throw cause }
            const { error } = await supabase!.auth.signOut({ scope: 'local' })
            if (error) throw error
            return 'Открыт локальный профиль.'
          })}>Выйти</button>
        </div> : supabase ? <form className="stack" onSubmit={login}>
          <label className="field"><span>Почта</span><input type="email" required autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} /></label>
          <label className="field"><span>Пароль</span><input type="password" required minLength={8} autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} /></label>
          <div className="inline-form"><button className="button primary" disabled={busy || !data.online} value="login">Войти</button>
            {data.access.configured ? <button type="button" className="button secondary" disabled={busy} onClick={() => setRegistering(true)}>Зарегистрироваться</button>
              : <button className="button secondary" disabled={busy || !data.online} value="signup">Зарегистрироваться</button>}</div>
          <button className="text-link" type="button" disabled={busy} onClick={() => setRecovering(true)}>Забыли пароль?</button>
        </form> : <p className="muted">Данные сохраняются на этом устройстве. Для входа и синхронизации подключите проект Supabase по инструкции в README.</p>}
      </section>
      <section className="card settings-card">
        <div className="section-head"><h2>Резервные копии</h2><Database size={22} className="accent" /></div>
        <p className="muted">{offlineReady ? 'Приложение готово к автономному запуску.' : import.meta.env.DEV ? 'Для автономного запуска откройте собранную версию.' : 'Автономная копия приложения пока не активна.'}</p>
        <div className="stack compact">
          <button className="button secondary" onClick={() => download(exportBackup(data.entries, data.archivedRuns), 'my-rhythm-' + todayAt() + '.json', 'application/json')}><Download size={18} />Выгрузить резервную копию JSON</button>
          <button className="button secondary" disabled={!data.access.canWrite} onClick={() => file.current?.click()}><Upload size={18} />Восстановить из JSON</button>
          <input hidden ref={file} type="file" accept=".json,application/json" onChange={event => { setBackup(event.target.files?.[0]); event.target.value = '' }} />
          <button className="button secondary" onClick={() => download(historyCsv(data.history), 'my-rhythm-history-' + todayAt() + '.csv', 'text/csv;charset=utf-8')}><Download size={18} />Экспорт истории CSV</button>
        </div>
      </section>
      {!!data.drafts.length && <section className="card settings-card"><div className="section-head"><h2>Незавершённые тренировки</h2></div>
        {data.drafts.map(draft => <button className="button secondary" key={draft.id} onClick={() => go('calendar', draft.date)}>
          {draft.date.split('-').reverse().join('.')} · {draft.items.map(item => item.exercise.name).join(', ')}</button>)}</section>}
      {data.access.configured && <LegalSettings key={data.account?.id ?? 'guest'} data={data} documents={documents} />}
    </div>
    {registering && !data.account && <Registration online={data.online} documents={documents} onClose={() => setRegistering(false)} />}
    {recovering && !data.account && <PasswordRecoveryRequest email={email} onClose={() => setRecovering(false)} />}
    {backup && <Modal title="Импорт резервной копии" onClose={() => setBackup(undefined)}>
      <p className="muted">{backup.name}</p><p>Записи из файла будут объединены с этим профилем по версиям. Тренировки с разными идентификаторами сохранятся.</p>
      {error && <p className="notice error" role="alert">{error}</p>}
      <button className="button primary full" disabled={busy} onClick={() => action(async () => {
        if (backup.size > 30_000_000) throw new Error('Файл превышает 30 МБ.')
        let imported
        try { imported = importBackup(await backup.text()) }
        catch { throw new Error('Файл повреждён или имеет неподдерживаемый формат резервной копии.') }
        await data.importEntries(imported.entries, imported.archivedRuns); setBackup(undefined)
        return 'Резервная копия импортирована.'
      })}>Объединить записи</button>
    </Modal>}
  </>
}
