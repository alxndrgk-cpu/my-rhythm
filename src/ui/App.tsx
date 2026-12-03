import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Activity, CalendarDays, ChartNoAxesCombined, Cloud, CloudOff, Dumbbell, House, Settings as SettingsIcon, X } from 'lucide-react'
import { catalog } from '../../supabase/functions/_shared/rhythm/catalog.ts'
import { type History, type Plan, type Session } from '../../supabase/functions/_shared/rhythm/model.ts'
import { entryKey, initialHistory } from '../../supabase/functions/_shared/rhythm/records.ts'
import { prescription } from '../../supabase/functions/_shared/rhythm/planner.ts'
import { useRhythm } from '../data/useRhythm'
import type { RunStamp } from '../data/local'
import { startSession } from '../domain/training'
import { Modal } from './common'
import { Today } from './Today'
import { Calendar } from './Calendar'
import { Exercises } from './Exercises'
import { Settings } from './Settings'
import { HistoryEditor, Workout } from './Workout'
import { useStartupScreen } from './Startup'
import { ProgramSetup } from './ProgramSetup'

const Progress = lazy(() => import('./Progress').then(module => ({ default: module.Progress })))

const tabs = [
  { key: 'today', label: 'Сегодня', icon: House },
  { key: 'calendar', label: 'Календарь', icon: CalendarDays },
  { key: 'exercises', label: 'Упражнения', icon: Dumbbell },
  { key: 'progress', label: 'Прогресс', icon: ChartNoAxesCombined },
  { key: 'settings', label: 'Настройки', icon: SettingsIcon },
] as const
type Route = typeof tabs[number]['key']
function readRoute() {
  const [key, date] = location.hash.slice(1).split('/')
  return { key: (tabs.some(tab => tab.key === key) ? key : 'today') as Route, date: /^\d{4}-\d{2}-\d{2}$/.test(date ?? '') && Number.isFinite(Date.parse(date)) ? date : undefined }
}
export const go = (route: Route, date?: string) => { location.hash = route + (date ? '/' + date : '') }

export function App() {
  const data = useRhythm()
  return <ProfileApp key={data.profileId} data={data} />
}

function ProfileApp({ data }: { data: ReturnType<typeof useRhythm> }) {
  const [route, setRoute] = useState(readRoute)
  const [setup, setSetup] = useState(false)
  const [active, setActive] = useState<string>()
  const [confirmation, setConfirmation] = useState(false)
  const [choose, setChoose] = useState<{ plan: Plan; startedAt: number }>()
  const [correction, setCorrection] = useState<{ run: History; stamp?: RunStamp; accountId?: string }>()
  const opening = useRef(false)
  const draft = data.drafts.find(item => item.id === active)

  useEffect(() => {
    const update = () => { setRoute(readRoute()); window.scrollTo(0, 0) }
    addEventListener('hashchange', update)
    return () => removeEventListener('hashchange', update)
  }, [])
  useLayoutEffect(() => {
    if (!data.ready || !data.startup.complete) return
    const system = matchMedia('(prefers-color-scheme: dark)')
    const update = () => {
      const light = data.preferences.theme === 'light' || (data.preferences.theme === 'system' && !system.matches)
      document.documentElement.dataset.theme = light ? 'light' : 'dark'
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', light ? '#f1f3f6' : '#101216')
      try { localStorage.setItem('my-rhythm-theme:' + data.profileId, data.preferences.theme) } catch { /* The selected theme still applies. */ }
    }
    update()
    system.addEventListener('change', update)
    return () => system.removeEventListener('change', update)
  }, [data.ready, data.startup.complete, data.preferences.theme, data.profileId])
  useStartupScreen(data.startup, data.retryStartup)

  async function open(session: Session) {
    if (opening.current) return
    opening.current = true
    try {
      if (await data.save([{ kind: 'draft', id: session.id, value: session }])) setActive(session.id)
    } finally { opening.current = false }
  }
  async function launch(plan: Plan) {
    if (!data.access.writeNow()) { go('settings'); return }
    const existing = data.drafts.find(item => item.date === plan.date)
    if (existing) { setActive(existing.id); return }
    const startedAt = Date.now()
    if (plan.items.some(item => item.exerciseId === 'pushup-choice')) { setChoose({ plan, startedAt }); return }
    if (plan.items.length) await open(startSession(plan, data.exercises, startedAt))
  }
  function editWorkout(run: History) {
    if (!data.access.writeNow()) { go('settings'); return }
    const existing = run.unconfirmed && data.drafts.find(item => item.date === initialHistory.date)
    if (existing) { setActive(existing.id); setConfirmation(true); return }
    const stamp = data.entries.find(item => item.key === entryKey('run', run.id))
    setCorrection({ run, stamp, accountId: data.account?.id })
  }
  function finish() {
    setActive(undefined)
    setConfirmation(false)
  }
  const activeDraft = draft && data.access.canWrite && <Workout key={draft.id} data={data} draft={draft} confirmInitial={confirmation || (data.legacyStarter && draft.date === initialHistory.date)} onClose={finish} />
  return <div className="app-shell" inert={!data.startup.complete}>
    <aside className="sidebar">
      <a href="#today" className="brand" aria-label="Мой ритм — сегодня"><img src={import.meta.env.BASE_URL + 'icons/icon-192.png'} alt="" /><span>Мой<span> ритм</span><small>ДНЕВНИК ТРЕНИРОВОК</small></span></a>
      <nav className="navigation" aria-label="Основная навигация">
        {tabs.map(({ key, label, icon: Icon }) => <a key={key} href={'#' + key} aria-current={route.key === key ? 'page' : undefined}><Icon size={21} strokeWidth={1.8} /><span>{label}</span></a>)}
      </nav>
      <div className="sidebar-foot"><Activity size={17} /><span>Asia/Irkutsk</span></div>
    </aside>
    <main className="main-content">
      <div className="topline"><a href="#today" className="mobile-brand"><img src={import.meta.env.BASE_URL + 'icons/icon-192.png'} alt="" />Мой ритм</a>
        <span className="desktop-context">Личный дневник</span>
        <a className="connection" href="#settings" title={data.connectionNotice ?? data.syncStatus}>
          {data.connectionNotice || !data.account ? <CloudOff size={15} /> : <Cloud size={15} />}
          <span>{data.connectionNotice ?? (data.account ? 'Облако' : 'На устройстве')}</span></a>
      </div>
      {data.issue && <div className="notice error" role="alert"><span>{data.issue}</span><button className="icon-button" onClick={() => data.notify('')} aria-label="Закрыть сообщение"><X size={18} /></button></div>}
      {data.ready && data.access.configured && !data.access.canWrite && route.key !== 'settings' && <p className="notice">
        {data.access.status === 'expired' ? 'Срок доступа закончился. ' : data.access.status === 'blocked' ? 'Доступ ограничен. ' : 'Дневник открыт для просмотра. '}
        <a className="text-link" href="#settings">Мой доступ</a></p>}
      {data.ready && data.program.setupPending && (!!data.account || !data.access.configured) && <section className="card program-banner">
        <div><h2>Создайте свою программу</h2><p className="muted">Выберите упражнения, нагрузку, дни тренировок и время напоминаний.</p></div>
        <button className="button secondary" onClick={() => setSetup(true)}>Настроить программу</button>
      </section>}
      {!data.ready ? <div className="card empty" role="status">Открываем дневник…</div> :
        route.key === 'today' ? <Today data={data} launch={launch} resume={id => setActive(id)} editWorkout={editWorkout} /> :
        route.key === 'calendar' ? <Calendar key={route.date ?? 'month'} data={data} date={route.date} launch={launch} editWorkout={editWorkout} /> :
        route.key === 'exercises' ? <Exercises key={data.account?.id ?? 'guest'} data={data} /> :
        route.key === 'progress' ? <Suspense fallback={<div className="card empty" role="status">Открываем прогресс…</div>}>
          <Progress data={data} editWorkout={editWorkout} /></Suspense> : <Settings data={data} />}
    </main>
    {activeDraft}
    {setup && data.program.setupPending && <ProgramSetup data={data} onClose={() => setSetup(false)} />}
    {correction && data.access.canWrite && correction.accountId === data.account?.id && <HistoryEditor key={correction.run.id} data={data} run={correction.run}
      onClose={() => setCorrection(undefined)} onSave={items => data.editRun(correction.run, items, correction.stamp)} />}
    {choose && data.access.canWrite && <Modal title="Какие отжимания выполнить?" onClose={() => setChoose(undefined)}>
      <p className="muted">Выбор добавится в программу. При выборе нескольких разновидностей они будут чередоваться.</p>
      <div className="stack compact">{catalog.filter(item => item.family === 'pushup' && item.equipment.every(gear => gear === 'Без оборудования' || data.program.equipment.includes(gear))).map(item =>
        <button key={item.id} className="button secondary full" onClick={async () => {
          const program = { ...data.program, selected: [...new Set([...data.program.selected.filter(id => id !== 'pushup-choice'), item.id])], manualChoices: true }
          const plan = { ...choose.plan, items: choose.plan.items.map(target => target.exerciseId === 'pushup-choice' ? prescription(item, program) : target) }
          if (await data.save([{ kind: 'program', id: 'main', value: program }, ...(data.plans[plan.date] ? [{ kind: 'plan' as const, id: plan.date, value: plan }] : [])])) {
            setChoose(undefined)
            await open(startSession(plan, data.exercises, choose.startedAt))
          }
        }}>{item.name}</button>)}</div>
    </Modal>}
  </div>
}
