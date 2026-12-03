import { ArrowDownRight, ArrowUpRight, CalendarDays, ChevronRight, Dumbbell, Flame, MoonStar, Pencil, Play, Target, Timer } from 'lucide-react'
import { addDays, fmtDate, monthStart, shiftMonth, STATUS, weekday, workoutDayStatus, type History, type Plan } from '../../supabase/functions/_shared/rhythm/model.ts'
import type { Rhythm } from '../data/useRhythm'
import { go } from './App'
import { StatusPill, Summary, WorkoutItemRow, WorkoutTiming } from './common'

interface Props { data: Rhythm; launch: (plan: Plan) => void; resume: (id: string) => void; editWorkout: (run: History) => void }
export function Today({ data, launch, resume, editWorkout }: Props) {
  const { today, history, schedule, exercises, drafts } = data
  const plan = schedule.plans.get(today)
  const logs = history.filter(item => item.date === today)
  const draft = drafts.find(item => item.date === today)
  const planned = plan?.status === 'planned' && plan.items.length > 0 && !logs.length
  const status = workoutDayStatus(logs, plan, !!draft)
  const noProgram = !!data.program.setupPending && !plan && !logs.length && !draft
  const begin = addDays(today, -weekday(today))
  const week = Array.from({ length: 7 }, (_, i) => addDays(begin, i))
  const month = monthStart(today)
  const end = shiftMonth(month, 1)
  const monthHistory = history.filter(item => item.date >= month && item.date < end)
  const done = new Set(monthHistory.filter(item => item.status === 'complete').map(item => item.date)).size
  const monthDates = new Set([...monthHistory.map(item => item.date), ...drafts.filter(item => item.date >= month && item.date < end).map(item => item.date), ...[...schedule.plans.values()]
    .filter(item => item.date >= month && item.date < end && item.status !== 'recovery').map(item => item.date)])
  const total = monthDates.size
  const pct = total ? Math.round(100 * done / total) : 0
  const next = [...schedule.plans.values()].filter(item => item.date > today && item.status === 'planned' && item.items.length &&
    !history.some(run => run.date === item.date)).sort((a,b) => a.date.localeCompare(b.date))[0]
  const items = plan?.items ?? []
  const actualItems = logs[0]?.items
  const heroItems = draft?.items ?? actualItems
  const title = noProgram ? 'Ваш график пока пуст' : draft ? 'Тренировка в процессе' : status === 'complete' ? 'Тренировка выполнена' : status === 'partial' ? 'Тренировка завершена частично' :
    status === 'skipped' ? 'Тренировка пропущена' : planned ?
      items.length === 1 ? exercises.get(items[0].exerciseId)?.name ?? 'Тренировка' : 'Силовая тренировка' : 'День восстановления'
  return <>
    <header className="today-heading"><div className="eyebrow"><CalendarDays size={15} />{fmtDate(today, { weekday: 'long', day: 'numeric', month: 'long' })}</div><h1>Сегодня<span>.</span></h1></header>
    <div className="dashboard">
      <section className="today-column">
        <article className="hero">
          <div className="hero-content">
            {!noProgram && <div className="hero-meta"><span className="hero-tag">{planned || draft || logs.length ? <Flame size={15} /> : <MoonStar size={15} />}{planned || draft || logs.length ? 'ТРЕНИРОВКА ДНЯ' : 'ВОССТАНОВЛЕНИЕ'}</span></div>}
            <h2>{title}</h2>
            <p>{noProgram ? 'Календарь появится после настройки программы.' : draft ? 'Подходы сохранены. Продолжите с того места, где остановились.' :
              status === 'recovery' ? 'Дайте мышцам время восстановиться перед следующей нагрузкой.' : status === 'skipped' ? 'Откройте календарь, чтобы изменить расписание.' :
              logs.length ? 'Фактические результаты доступны в журнале.' : items.some(item => item.exerciseId === 'pushup-choice') ?
                'Выберите разновидность отжиманий перед началом.' : items.map(item => exercises.get(item.exerciseId)?.group).filter(Boolean).join(' · ')}</p>
            {data.access.canWrite && (draft || (planned && plan)) ? <button className="button primary hero-button" onClick={() => draft ? resume(draft.id) : launch(plan!)}><Play size={18} fill="currentColor" />{draft ? 'Продолжить тренировку' : 'Начать тренировку'}</button>
              : <button className="button hero-secondary" onClick={() => go('calendar', today)}>Открыть календарь <ChevronRight size={18} /></button>}
          </div>
        </article>
        <section className="card plan-card">
          <div className="section-head"><h2>{logs.length ? 'Результаты тренировки' : 'План на сегодня'}</h2>{!noProgram && <StatusPill status={status} />}</div>
          {heroItems?.length ? heroItems.map(item => <WorkoutItemRow item={item} key={item.exercise.id} />) : items.length ? items.map(item => <div className="lined-row" key={item.exerciseId}>
            <span className="feature-icon"><Dumbbell size={21} /></span>
            <div><strong>{exercises.get(item.exerciseId)?.name ?? 'Упражнение'}</strong><Summary target={item} exercise={exercises.get(item.exerciseId)} /></div>
          </div>) : <div className="lined-row"><span className="feature-icon"><MoonStar size={21} /></span><div><strong>{noProgram ? 'Тренировок пока нет' : 'Пауза в программе'}</strong><p className="muted">Существенная нагрузка сегодня не запланирована.</p></div></div>}
          {logs.map(run => <div className="day-log" key={run.id}><WorkoutTiming run={run} />
            {data.access.canWrite && <button className="button secondary" onClick={() => editWorkout(run)}><Pencil size={17} />Редактировать тренировку</button>}</div>)}
        </section>
      </section>
      <aside className="dashboard-side">
        <section className="card week-card">
          <div className="section-head"><h2>Эта неделя</h2><a href="#calendar" className="icon-button" aria-label="Календарь"><CalendarDays size={18} /></a></div>
          <div className="week-grid">{week.map((date, i) => {
            const dateLogs = history.filter(item => item.date === date), datePlan = schedule.plans.get(date), inProgress = drafts.some(item => item.date === date)
            const itemStatus = data.program.setupPending && !dateLogs.length && !datePlan && !inProgress ? undefined : workoutDayStatus(dateLogs, datePlan, inProgress)
            return <button key={date} className={'week-date ' + (itemStatus ?? '') + (date === today ? ' current' : '')} aria-label={fmtDate(date, { day: 'numeric', month: 'long' }) + ', ' + (itemStatus ? STATUS[itemStatus] : 'нет тренировок')}
              onClick={() => go('calendar', date)}><span>{['Пн','Вт','Ср','Чт','Пт','Сб','Вс'][i]}</span><b>{Number(date.slice(-2))}</b>{itemStatus && <i />}</button>
          })}</div>
          <div className="week-legend"><span><i className="dot complete" /> Выполнено</span><span><i className="dot planned" /> В плане</span><span><i className="dot recovery" /> Отдых</span></div>
        </section>
        <section className="card month-card">
          <div className="section-head"><h2>Прогресс месяца</h2><Target size={21} className="accent" /></div>
          <div className="month-inner"><div className="activity-ring" style={{ '--percent': pct + '%' } as React.CSSProperties}><strong>{pct}<small>%</small></strong></div>
            <div><strong>{done} из {total}</strong><span className="muted block">тренировок выполнено</span></div></div>
          <a className="text-link" href="#progress">Смотреть прогресс <ArrowUpRight size={16} /></a>
        </section>
        <section className="card next-card">
          <div className="section-head"><h2>Следующая тренировка</h2><ArrowDownRight size={19} className="accent" /></div>
          {next ? <button className="next-row" onClick={() => go('calendar', next.date)}><span className="feature-icon"><Timer size={20} /></span>
            <span><strong>{next.items.length === 1 ? exercises.get(next.items[0].exerciseId)?.name : 'Силовая тренировка'}</strong>
              <small>{fmtDate(next.date, { day: 'numeric', month: 'long', weekday: 'short' })}</small></span><ChevronRight size={17} /></button>
            : <p className="muted">Выберите упражнения в конструкторе, чтобы сформировать расписание.</p>}
        </section>
      </aside>
    </div>
  </>
}
