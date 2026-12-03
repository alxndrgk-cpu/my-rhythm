import { useMemo, useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, Dumbbell, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { equipLabel } from '../../supabase/functions/_shared/rhythm/catalog.ts'
import { addDays, daysBetween, fmtDate, monthStart, shiftMonth, weekday, workoutDayStatus, numberFmt, EFFORT, START, STATUS, type Exercise, type History, type Plan, type Prescription } from '../../supabase/functions/_shared/rhythm/model.ts'
import { buildSchedule, prescription } from '../../supabase/functions/_shared/rhythm/planner.ts'
import type { Rhythm } from '../data/useRhythm'
import { Empty, Heading, Modal, Num, StatusPill, Summary, WorkoutItemRow, WorkoutTiming } from './common'

export function TargetFields({ target, exercise, weights, onChange }: { target: Prescription; exercise: Exercise; weights: number[]; onChange: (next: Prescription) => void }) {
  return <div className="form-grid">
    {exercise.metric === 'weight' && <label className="field"><span>{equipLabel(exercise.metric, exercise.multiplier)}, кг</span>
      <select value={target.weight} onChange={event => onChange({ ...target, weight: +event.target.value })}>
        {![...new Set(weights)].includes(target.weight) && <option value={target.weight}>{numberFmt(target.weight)} — {target.weight ? 'нет в каталоге' : 'не выбран'}</option>}
        {[...new Set(weights)].sort((a,b) => a-b).map(weight => <option value={weight} key={weight}>{numberFmt(weight)}</option>)}
      </select></label>}
    <Num label="Подходы" value={target.sets} min={1} max={40} onChange={sets => onChange({ ...target, sets })} />
    {exercise.metric === 'time' ? <Num label="Секунды" value={target.seconds} min={1} max={7200} onChange={seconds => onChange({ ...target, seconds })} /> :
      <Num label="Повторения" value={target.reps} min={1} max={999} onChange={reps => onChange({ ...target, reps })} />}
    <Num label="Отдых, сек." value={target.rest} max={3600} onChange={rest => onChange({ ...target, rest })} />
  </div>
}
export function Calendar({ data, date, launch, editWorkout }: { data: Rhythm; date?: string; launch: (plan: Plan) => void; editWorkout: (run: History) => void }) {
  const [month, setMonth] = useState(monthStart(date ?? data.today))
  const [selected, setSelected] = useState(date ?? data.today)
  const [editor, setEditor] = useState<Plan>()
  const [move, setMove] = useState('')
  const [exerciseId, setExerciseId] = useState('')
  const [error, setError] = useState('')
  const lastDay = addDays(shiftMonth(month, 1), -1)
  const schedule = useMemo(() => lastDay < addDays(data.today, 75) ? data.schedule :
    buildSchedule(data.program, data.exercises, data.plans, data.history, data.drafts, data.today, lastDay, data.legacyStarter),
    [data.schedule, lastDay, data.today, data.program, data.exercises, data.plans, data.history, data.drafts, data.legacyStarter])
  const histories = new Map<string, typeof data.history>()
  for (const run of data.history) histories.set(run.date, [...(histories.get(run.date) ?? []), run])
  const draftDates = new Set(data.drafts.map(item => item.date))
  const dateStatus = (key: string) => data.program.setupPending && !histories.has(key) && !schedule.plans.has(key) && !draftDates.has(key)
    ? undefined : workoutDayStatus(histories.get(key) ?? [], schedule.plans.get(key), draftDates.has(key))
  const plan = schedule.plans.get(selected)
  const logs = histories.get(selected) ?? []
  const draft = data.drafts.find(item => item.date === selected)
  const status = dateStatus(selected)
  const blank: Plan = { date: selected, status: 'planned', items: [] }
  const gridStart = addDays(month, -weekday(month))
  const weeks = Math.ceil((daysBetween(gridStart, lastDay) + 1) / 7)
  const year = Number(month.slice(0,4))
  const maxYear = Number(data.today.slice(0,4)) + 10
  function selectMonth(next: string) {
    if (next < '1900-01-01' || next > maxYear + '-12-01') return
    setMonth(next); setSelected(next); setError('')
  }
  function openEditor() {
    setError(''); setMove(''); setExerciseId('')
    setEditor({ ...(plan ?? blank), status: 'planned' })
  }
  async function storeEditor(event: React.FormEvent) {
    event.preventDefault()
    if (!editor?.items.length) { setError('Добавьте хотя бы одно упражнение.'); return }
    if (editor.items.some(target => data.exercises.get(target.exerciseId)?.metric === 'weight' && !data.program.weights.includes(target.weight))) {
      setError('Выберите вес из доступного оборудования.'); return
    }
    if (await data.save([{ kind: 'plan', id: editor.date, value: editor }])) setEditor(undefined)
  }
  async function movePlan() {
    if (!plan || !move) return
    if (move < data.today || move === selected || move > maxYear + '-12-31') { setError('Выберите другую допустимую будущую дату.'); return }
    const candidate = buildSchedule(data.program, data.exercises, data.plans, data.history, data.drafts, data.today, move, data.legacyStarter).plans.get(move)
    if ((candidate?.status === 'planned' && candidate.items.length) || histories.has(move) || data.drafts.some(item => item.date === move)) {
      setError('Эта дата занята. Выберите свободный день.'); return
    }
    if (await data.save([{ kind: 'plan', id: selected, value: { date: selected, status: 'recovery', items: [], note: 'Тренировка перенесена.' } },
      { kind: 'plan', id: move, value: { ...plan, date: move, status: 'planned', note: 'Перенесено с ' + fmtDate(selected, { day: 'numeric', month: 'long' }) + '.' } }])) {
      setMonth(monthStart(move)); setSelected(move); setMove(''); setError('')
    }
  }
  return <>
    <Heading title="Календарь"><p>Расписание, дни восстановления и журнал тренировок.</p></Heading>
    <div className="calendar-layout">
      <section className="card calendar-card">
        <div className="section-head calendar-head">
          <button className="icon-button" aria-label="Предыдущий месяц" onClick={() => selectMonth(shiftMonth(month, -1))}><ChevronLeft /></button>
          <div className="calendar-select"><select aria-label="Месяц" value={Number(month.slice(5,7))} onChange={event => selectMonth(year + '-' + event.target.value.padStart(2, '0') + '-01')}>
            {Array.from({ length: 12 }, (_, index) => <option key={index} value={index + 1}>{fmtDate('2026-' + String(index + 1).padStart(2, '0') + '-01', { month: 'long' })}</option>)}</select>
            <select aria-label="Год" value={year} onChange={event => selectMonth(event.target.value + month.slice(4))}>
              {Array.from({ length: maxYear - 1899 }, (_, index) => <option key={index}>{1900 + index}</option>)}</select></div>
          <button className="icon-button" aria-label="Следующий месяц" onClick={() => selectMonth(shiftMonth(month, 1))}><ChevronRight /></button>
        </div>
        <div className="calendar-grid">
          {['Пн','Вт','Ср','Чт','Пт','Сб','Вс'].map(day => <span className="weekday" key={day}>{day}</span>)}
          {Array.from({ length: weeks * 7 }, (_, index) => {
            const day = addDays(gridStart, index)
            const current = day === data.today
            const state = dateStatus(day)
            return <button key={day} className={'calendar-day ' + (state ?? '') + (day === selected ? ' selected' : '') +
              (current ? ' current' : '') + (monthStart(day) !== month ? ' outside' : '')} aria-pressed={day === selected}
              aria-current={current ? 'date' : undefined} aria-description={state ? STATUS[state] : 'Нет тренировок'} aria-label={fmtDate(day, { day: 'numeric', month: 'long' })} onClick={() => {
                setSelected(day); setMonth(monthStart(day)); setMove(''); setError('')
              }}><span>{Number(day.slice(-2))}</span>{state && <i />}</button>
          })}
        </div>
        <div className="calendar-legend">{(['planned','complete','partial','skipped','recovery'] as const).map(item => <StatusPill key={item} status={item} />)}</div>
      </section>
      <section className="card calendar-detail">
        <div className="section-head"><h2>{fmtDate(selected, { day: 'numeric', month: 'long' })}</h2><CalendarDays size={20} className="accent" /></div>
        {status && <StatusPill status={status} />}
        {plan?.note && <p className="muted">{plan.note}</p>}
        {logs.map(run => <div className="day-log" key={run.id}>
          {logs.length > 1 && <StatusPill status={run.status} />}
          <WorkoutTiming run={run} />
          {run.unconfirmed && <p className="notice">Выполнение отмечено в исходном плане. Фактические подходы пока не подтверждены.</p>}
          {run.items.map(item => <details className="detail-row" key={item.exercise.id}><summary>{item.exercise.name}</summary>
            {item.sets.map((set, index) => <div className="history-line" key={set.id}>
              <strong>{index + 1}</strong><span>План: {item.exercise.metric === 'weight' ? numberFmt(set.planned.weight) + ' кг × ' : ''}{item.exercise.metric === 'time' ? set.planned.seconds + ' сек.' : set.planned.reps + ' повт.'} · отдых {set.planned.rest} сек.</span>
              <span>{run.unconfirmed ? 'Факт неизвестен' : set.done ? 'Факт: ' + (item.exercise.metric === 'weight' ? numberFmt(set.actual.weight) + ' кг × ' : '') +
                (item.exercise.metric === 'time' ? set.actual.seconds + ' сек.' : set.actual.reps + ' повт.') + (set.restActual === null ? '' : ' · отдых ' + set.restActual + ' сек.') : 'Не выполнен'}</span>
              {set.effort && <span>{EFFORT[set.effort]}</span>}{set.done && !set.quality && <span>Техника нарушена</span>}{set.comment && <span>{set.comment}</span>}
            </div>)}</details>)}
          <p className="muted">{[run.effort && EFFORT[run.effort], run.reserve === null ? '' : 'Запас: ' + run.reserve,
            run.pain && 'Отмечена боль', run.comment].filter(Boolean).join(' · ')}</p>
          {data.access.canWrite && <button className="button secondary" onClick={() => editWorkout(run)}><Pencil size={17} />Редактировать тренировку</button>}
        </div>)}
        {!logs.length && (draft ? draft.items.map(item => <WorkoutItemRow item={item} key={item.exercise.id} />) : plan?.items.length ? plan.items.map(target => <div className="lined-row" key={target.exerciseId}>
          <span className="feature-icon"><Dumbbell size={19} /></span><div><strong>{data.exercises.get(target.exerciseId)?.name}</strong>
            <Summary target={target} exercise={data.exercises.get(target.exerciseId)} /></div></div>) :
          <Empty>{data.legacyStarter && selected < START ? 'Программа начинается 1 декабря 2026 года.' : 'На этот день нет тренировки.'}</Empty>)}
        {error && !editor && <p className="notice error" role="alert">{error}</p>}
        {data.access.canWrite && <div className="stack compact calendar-actions">
          {draft ? !logs.length && <button className="button primary" onClick={() => launch(plan ?? blank)}><Play size={17} />Продолжить</button> :
            !logs.length && plan?.status === 'planned' && plan.items.length > 0 && selected <= data.today &&
              <button className="button primary" onClick={() => launch(plan)}><Play size={17} />Начать тренировку</button>}
          {!data.program.setupPending && !logs.length && !draft && (!data.legacyStarter || selected >= START) && <button className="button secondary" onClick={openEditor}>
            {plan?.items.length ? <Pencil size={17} /> : <Plus size={17} />}{plan?.items.length ? 'Редактировать план' : 'Добавить тренировку'}</button>}
          {!logs.length && !draft && plan?.status === 'planned' && !!plan.items.length && <>
            <button className="button quiet" onClick={() => void data.save([{ kind: 'plan', id: selected, value: { ...plan, status: 'skipped', note: 'Отмечено вручную.' } }])}>Пропустить</button>
            <div className="inline-form"><input type="date" aria-label="Дата переноса" value={move} min={data.today} max={maxYear + '-12-31'} onChange={event => { setMove(event.target.value); setError('') }} />
              <button className="button secondary" disabled={!move} onClick={movePlan}>Перенести</button></div>
          </>}
          {!logs.length && !draft && plan?.status === 'skipped' && <button className="button secondary" onClick={() => void data.save([{ kind: 'plan', id: selected, value: { ...plan, status: 'planned', note: undefined } }])}>Вернуть в план</button>}
        </div>}
      </section>
    </div>
    {!!schedule.warnings.length && <div className="notice"><ul>{schedule.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul></div>}
    {editor && data.access.canWrite && <Modal title={'Тренировка на ' + fmtDate(editor.date, { day: 'numeric', month: 'long' })} onClose={() => setEditor(undefined)}>
      <form className="stack" onSubmit={storeEditor}>
        {editor.items.map((target, index) => {
          const exercise = data.exercises.get(target.exerciseId)
          if (!exercise) return null
          return <div className="subcard" key={target.exerciseId}><div className="section-head"><strong>{exercise.name}</strong>
            <button className="icon-button" aria-label={'Удалить ' + exercise.name} type="button" onClick={() => setEditor({ ...editor, items: editor.items.filter((_, i) => i !== index) })}><Trash2 size={17} /></button></div>
            <TargetFields target={target} exercise={exercise} weights={data.program.weights} onChange={next => setEditor({ ...editor, items: editor.items.map((item, i) => i === index ? next : item) })} /></div>
        })}
        <div className="inline-form"><select aria-label="Упражнение" value={exerciseId} onChange={event => setExerciseId(event.target.value)}>
          <option value="">Выберите упражнение</option>
          {[...data.exercises.values()].filter(item => item.id !== 'pushup-choice' && !editor.items.some(target => target.exerciseId === item.id)).map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select><button title="Добавить" aria-label="Добавить упражнение" className="button secondary" type="button" disabled={!exerciseId} onClick={() => {
          const exercise = data.exercises.get(exerciseId)
          if (exercise) { setEditor({ ...editor, items: [...editor.items, prescription(exercise, data.program)] }); setExerciseId('') }
        }}><Plus size={19} /></button></div>
        {error && <p className="notice error" role="alert">{error}</p>}
        <button type="submit" className="button primary">Сохранить расписание</button>
      </form>
    </Modal>}
  </>
}
