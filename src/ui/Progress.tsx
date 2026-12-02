import { useMemo, useState } from 'react'
import { BarChart3, CalendarDays, ChevronRight, Dumbbell, Gauge, Pencil, Target, Trophy } from 'lucide-react'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { addDays, fmtDate, monthStart, MUSCLES, numberFmt, shiftMonth, weekday, type History } from '../../supabase/functions/_shared/rhythm/model.ts'
import { prescription } from '../../supabase/functions/_shared/rhythm/planner.ts'
import type { Rhythm } from '../data/useRhythm'
import { recommend, volume } from '../domain/training'
import { go } from './App'
import { Empty, Heading, StatusPill, WorkoutTiming } from './common'

type Period = 'week' | 'month' | 'year'
const ranges = { week: 'Неделя', month: 'Месяц', year: 'Год' }
function bounds(now: string, unit: Period) {
  if (unit === 'week') {
    const start = addDays(now, -weekday(now))
    return [addDays(start, -7), start, addDays(start, 7)]
  }
  if (unit === 'month') {
    const start = monthStart(now)
    return [shiftMonth(start, -1), start, shiftMonth(start, 1)]
  }
  const year = Number(now.slice(0,4))
  return [year - 1 + '-01-01', year + '-01-01', year + 1 + '-01-01']
}
function workoutStats(runs: History[]) {
  let totalVolume = 0, reps = 0, seconds = 0
  const groups = new Map<string, number>()
  for (const entry of runs) if (!entry.unconfirmed) {
    for (const item of entry.items) for (const set of item.sets) if (set.done) {
      totalVolume += volume(item.exercise, set)
      if (item.exercise.metric === 'time') seconds += set.actual.seconds * item.exercise.multiplier
      else reps += set.actual.reps
      for (const group of new Set(item.exercise.primary)) groups.set(group, (groups.get(group) ?? 0) + 1)
    }
  }
  return { sessions: runs.length, totalVolume, reps, seconds, groups }
}
export function Progress({ data, editWorkout }: { data: Rhythm; editWorkout: (run: History) => void }) {
  const [period, setPeriod] = useState<Period>('month')
  const [choice, setChoice] = useState<string>()
  const [line, setLine] = useState<'weight' | 'reps'>('weight')
  const [applied, setApplied] = useState('')
  const variants = useMemo(() => {
    const index = new Map(data.history.flatMap(run => run.items.map(item => [item.exercise.id, item.exercise] as const)))
    for (const id of data.program.selected) {
      const item = data.exercises.get(id)
      if (item && id !== 'pushup-choice') index.set(id, item)
    }
    return [...index.values()].sort((a,b) => a.name.localeCompare(b.name, 'ru'))
  }, [data.history, data.program.selected, data.exercises])
  const exercise = variants.find(item => item.id === choice) ?? variants[0]
  const [prior, start, end] = bounds(data.today, period)
  const logs = data.history.filter(run => run.date >= start && run.date < end)
  const current = workoutStats(logs)
  const previous = workoutStats(data.history.filter(run => run.date >= prior && run.date < start))
  const relevant = new Set([...logs.map(run => run.date), ...data.drafts.filter(draft => draft.date >= start && draft.date <= data.today).map(draft => draft.date), ...[...data.schedule.plans.values()]
    .filter(plan => plan.date >= start && plan.date <= data.today && plan.status !== 'recovery').map(plan => plan.date)])
  const completed = new Set(logs.filter(run => run.status === 'complete').map(run => run.date)).size
  const percentage = relevant.size ? Math.round(100 * completed / relevant.size) : 0
  const chart = exercise ? logs.filter(run => !run.unconfirmed).flatMap(run => {
    const sets = run.items.find(item => item.exercise.id === exercise.id)?.sets.filter(set => set.done) ?? []
    return sets.length ? [{ date: run.date, name: fmtDate(run.date, { day: 'numeric', month: 'short' }),
      weight: Math.max(...sets.map(set => set.actual.weight)), reps: sets.reduce((sum, set) => sum + set.actual.reps, 0),
      seconds: Math.max(...sets.map(set => set.actual.seconds)) }] : []
  }).reverse() : []
  const metric = exercise?.metric === 'time' ? 'seconds' : exercise?.metric === 'weight' ? line : 'reps'
  const units = { weight: 'кг', reps: 'повт.', seconds: 'сек.' }[metric]
  const best = exercise ? data.history.filter(run => !run.unconfirmed).flatMap(run => run.items
    .filter(item => item.exercise.id === exercise.id).flatMap(item => item.sets.filter(set => set.done)
      .map(set => exercise.metric === 'weight' ? set.actual.weight : exercise.metric === 'time' ? set.actual.seconds : set.actual.reps))) : []
  const recommendation = exercise ? recommend(exercise, data.history, data.program) : null
  const maxGroup = Math.max(1, ...current.groups.values())
  return <>
    <Heading title="Прогресс"><p>Динамика нагрузки, личные рекорды и история подходов.</p></Heading>
    <div className="chips period-select">{Object.entries(ranges).map(([key, label]) => <button className={'chip ' + (period === key ? 'active' : '')}
      aria-pressed={period === key} key={key} onClick={() => setPeriod(key as Period)}>{label}</button>)}</div>
    <div className="stats-grid">
      <Stat icon={<CalendarDays size={21} />} title="Тренировки" value={String(current.sessions)} caption={comparison(current.sessions, previous.sessions)} />
      <Stat icon={<Target size={21} />} title="Выполнение плана" value={percentage + '%'} caption={completed + ' из ' + relevant.size + ' к текущей дате'} />
      <Stat icon={<Dumbbell size={21} />} title="Объём с весом" value={numberFmt(current.totalVolume) + ' кг'} caption={comparison(current.totalVolume, previous.totalVolume, ' кг')} />
      <Stat icon={<Gauge size={21} />} title="Повторения" value={numberFmt(current.reps)} caption={comparison(current.reps, previous.reps) + (current.seconds ? ' · Удержание ' + numberFmt(current.seconds) + ' сек.' : '')} />
    </div>
    <div className="progress-layout">
      <section className="card chart-card">
        <div className="section-head"><h2>Динамика упражнения</h2><BarChart3 size={22} className="accent" /></div>
        {exercise && <div className="inline-form chart-controls">
          <select aria-label="Разновидность упражнения" value={exercise.id} onChange={event => { setChoice(event.target.value); setApplied('') }}>
            {variants.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
          {exercise.metric === 'weight' && <select value={line} aria-label="Показатель графика" onChange={event => setLine(event.target.value as typeof line)}>
            <option value="weight">Вес гантели</option><option value="reps">Повторения</option></select>}
        </div>}
        {chart.length ? <div className="plot"><ResponsiveContainer width="100%" height="100%">
          <LineChart data={chart} margin={{ top: 12, right: 15, left: -13, bottom: 5 }}>
            <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="3 5" />
            <XAxis dataKey="name" stroke="var(--muted)" tick={{ fontSize: 12 }} tickLine={false} />
            <YAxis allowDecimals={metric === 'weight'} stroke="var(--muted)" tick={{ fontSize: 12 }} tickLine={false} minTickGap={12} />
            <Tooltip formatter={value => [numberFmt(Number(value)) + ' ' + units, { weight: 'Макс. вес гантели', reps: 'Сумма повторений', seconds: 'Макс. удержание' }[metric]]}
              contentStyle={{ background: 'var(--card)', borderColor: 'var(--line)', borderRadius: 12, color: 'var(--text)' }}
              itemStyle={{ color: 'var(--text)' }} isAnimationActive={false} />
            <Line type="monotone" dataKey={metric} stroke="#FF8A35" strokeWidth={3} dot={{ r: 4, fill: '#FF8A35' }} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer></div> : <Empty>График появится после записи фактических подходов за выбранный период.</Empty>}
      </section>
      <section className="card personal-card">
        <div className="section-head"><h2>Личный рекорд</h2><Trophy size={21} className="accent" /></div>
        {best.length && exercise ? <div className="record"><strong>{numberFmt(Math.max(...best))}</strong><small>{exercise.metric === 'weight' ? 'кг' : exercise.metric === 'time' ? 'сек.' : 'повт.'}</small>
          <p className="muted">{exercise.name}</p></div> : <p className="muted">Подтверждённых результатов пока нет.</p>}
        {recommendation && <div className="recommendation"><h3>Следующая нагрузка</h3><p>{recommendation.text}</p>
          {recommendation.next && exercise && data.exercises.has(exercise.id) && <button className="button secondary" disabled={applied === exercise.id || !data.access.canWrite} onClick={async () => {
            const next = { ...prescription(exercise, data.program), ...recommendation.next }
            if (await data.save([{ kind: 'program', id: 'main', value: { ...data.program, targets: { ...data.program.targets, [exercise.id]: next } } }])) setApplied(exercise.id)
          }}>{applied === exercise.id ? 'Нагрузка обновлена' : 'Подтвердить и применить'}</button>}</div>}
      </section>
      <section className="card history-card">
        <div className="section-head"><h2>История тренировок</h2></div>
        {logs.length ? logs.map(run => <div className="history-row" key={run.id}>
          <button className="next-row" onClick={() => go('calendar', run.date)}><span className="feature-icon"><CalendarDays size={18} /></span>
            <span><strong>{fmtDate(run.date, { day: 'numeric', month: 'long' })}</strong>
              <small>{run.items.map(item => item.exercise.name).join(' · ') || 'Тренировка'}</small></span><ChevronRight size={18} /></button>
          <StatusPill status={run.status} />
          <WorkoutTiming run={run} />
          {data.access.canWrite && <button className="button secondary" onClick={() => editWorkout(run)}><Pencil size={17} />Редактировать тренировку</button>}
        </div>) : <Empty>За выбранный период тренировок нет.</Empty>}
      </section>
      <section className="card muscle-card">
        <div className="section-head"><h2>Мышечные группы</h2></div>
        <p className="muted">Выполненные подходы по основным мышцам</p>
        {MUSCLES.map(group => <div key={group} className="muscle-row"><div><span>{group}</span><strong>{current.groups.get(group) ?? 0}</strong></div>
          <div className="bar-track"><i style={{ width: (current.groups.get(group) ?? 0) / maxGroup * 100 + '%' }} /></div></div>)}
      </section>
    </div>
  </>
}
function comparison(current: number, previous: number, unit = '') {
  const delta = current - previous
  return delta === 0 ? 'Как в прошлом периоде' : (delta > 0 ? '+' : '−') + numberFmt(Math.abs(delta)) + unit + ' к прошлому периоду'
}
function Stat({ icon, title, value, caption }: { icon: React.ReactNode; title: string; value: string; caption: string }) {
  return <div className="card stat-card"><span className="feature-icon">{icon}</span><p>{title}</p><strong>{value}</strong><small>{caption}</small></div>
}
