import { useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, CircleCheck, Dumbbell, Pause, Play, Plus, Timer, Trash2 } from 'lucide-react'
import { equipLabel } from '../../supabase/functions/_shared/rhythm/catalog.ts'
import { EFFORT, fmtDate, numberFmt, type Effort, type Exercise, type History, type Session, type WorkoutItem, type WorkoutSet } from '../../supabase/functions/_shared/rhythm/model.ts'
import { prescription } from '../../supabase/functions/_shared/rhythm/planner.ts'
import type { Rhythm } from '../data/useRhythm'
import { beginRest, completeSession, elapsed, makeSet, recordedSet, reportActual, settleRest, timeLeft, togglePause, validActual, workoutResult } from '../domain/training'
import { Modal, Num, StatusPill, timeText, WorkoutTiming } from './common'

function EffortPicker({ value, onChange, label }: { value: Effort | ''; onChange: (next: Effort | '') => void; label: string }) {
  return <label className="field"><span>{label}</span><select value={value} onChange={event => onChange(event.target.value as Effort | '')}>
    <option value="">Не указана</option>{Object.entries(EFFORT).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></label>
}
export function Workout({ data, draft, confirmInitial, onClose }: { data: Rhythm; draft: Session; confirmInitial: boolean; onClose: () => void }) {
  const [session, setSession] = useState(draft)
  const ref = useRef(draft)
  const [now, setNow] = useState(Date.now())
  const [review, setReview] = useState(draft.endedAt !== undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [discard, setDiscard] = useState(false)
  const [saveStatus, setSaveStatus] = useState('Черновик сохранён')
  const [openSet, setOpenSet] = useState(() => draft.items.flatMap(item => item.sets).find(set => !set.done)?.id)
  const saving = useRef<Promise<boolean>>(Promise.resolve(true))
  const rest = timeLeft(session, now)
  const paused = session.pausedAt !== undefined
  const plannedSets = session.items.reduce((total, item) => total + (item.plannedSets ?? item.sets.length), 0)
  const done = session.items.reduce((total, item) => total + item.sets.filter(set => recordedSet(item.exercise, set)).length, 0)

  function change(next: Session) {
    ref.current = next
    setSession(next)
    setSaveStatus('Сохраняем…')
    const current = data.save([{ kind: 'draft', id: next.id, value: next }])
    saving.current = current
    void current.then(ok => {
      if (saving.current === current) setSaveStatus(ok ? 'Черновик сохранён' : 'Ошибка сохранения')
    })
  }

  useEffect(() => {
    const update = () => setNow(Date.now())
    const tick = window.setInterval(update, 400)
    document.addEventListener('visibilitychange', update)
    return () => { clearInterval(tick); document.removeEventListener('visibilitychange', update) }
  }, [])
  useEffect(() => {
    if (!paused && session.restSetId && rest === 0 && ref.current.restSetId === session.restSetId && timeLeft(ref.current, Date.now()) === 0) {
      change(settleRest(ref.current, Date.now()))
    }
  }, [rest, paused, session.restSetId])

  function updateSet(exerciseId: string, id: string, update: (value: WorkoutSet) => WorkoutSet, timer = false) {
    const current = ref.current
    let set: WorkoutSet | undefined
    let next = { ...current, items: current.items.map(item => item.exercise.id === exerciseId ?
      { ...item, sets: item.sets.map(value => {
        if (value.id !== id) return value
        const result = update(value)
        set = result
        return result
      }) } : item) }
    if (timer && set?.done && !confirmInitial) next = beginRest(next, set)
    if (timer && !set?.done && next.restSetId === id) next = settleRest(next, Date.now())
    change(next)
  }
  async function finish() {
    if (busy || (confirmInitial && !done)) return
    setBusy(true)
    const source = confirmInitial ? { ...ref.current, startedAt: 0, pausedMs: 0, pausedAt: undefined } : ref.current
    const result = completeSession(source, confirmInitial ? 0 : source.endedAt ?? Date.now())
    if (await data.save([{ kind: 'run', id: result.id, value: result }, { kind: 'draft', id: source.id, value: null }])) onClose()
    else setBusy(false)
  }
  async function close() {
    const ok = await saving.current
    if (ok) onClose()
    else setError('Повторите сохранение после исправления ошибки хранилища.')
  }
  return <Modal title={confirmInitial ? 'Результаты за 1 декабря' : 'Тренировка'} onClose={close}>
    <div className="stack workout">
      <div className="workout-summary">
        <div><p className="muted">{fmtDate(session.date, { weekday: 'long', day: 'numeric', month: 'long' })}</p>
          <strong>{done} / {plannedSets} <span>подходов</span></strong></div>
        {!confirmInitial && <div className="workout-time"><strong>{timeText(elapsed(session, now))}</strong>
          <button className="icon-button" aria-label={paused ? 'Продолжить тренировку' : 'Пауза'} disabled={busy} onClick={() => change(togglePause(ref.current))}>{paused ? <Play size={19} /> : <Pause size={19} />}</button></div>}
      </div>
      <div className="save-status" aria-live="polite">{paused ? 'Пауза · ' : ''}{saveStatus}</div>
      {!!session.restSetId && <div className="rest-timer" role="timer" aria-label="Таймер отдыха">
        <Timer size={23} /><div><span>Отдых{paused ? ' · пауза' : ''}</span><strong>{timeText(rest)}</strong></div>
        <button className="button secondary" onClick={() => change(settleRest(ref.current, ref.current.pausedAt ?? Date.now()))}>Завершить отдых</button>
      </div>}
      {error && <p className="notice error" role="alert">{error}</p>}
      {review ? <>
        <h3>Как прошла тренировка?</h3>
        <EffortPicker label="Общая сложность" value={session.effort} onChange={effort => change({ ...ref.current, effort })} />
        <Num label="Повторы в запасе" optional max={99} placeholder="Не указано" value={session.reserve}
          onChange={reserve => change({ ...ref.current, reserve })} />
        <label className="toggle"><input type="checkbox" checked={session.pain} onChange={event => change({ ...ref.current, pain: event.target.checked })} />Была боль</label>
        <label className="field"><span>Комментарий к тренировке</span><textarea maxLength={4000} value={session.comment} onChange={event => change({ ...ref.current, comment: event.target.value })} /></label>
        {workoutResult(session.items) === 'partial' && <p className="notice">Тренировка будет сохранена как частично выполненная.</p>}
        <button className="button primary" disabled={busy || (confirmInitial && !done)} onClick={finish}><CircleCheck size={19} />Сохранить результаты</button>
        <button className="button quiet" disabled={busy} onClick={() => { change({ ...ref.current, endedAt: undefined }); setReview(false) }}>Вернуться к подходам</button>
      </> : <>
        {session.items.map(item => {
          const previous = data.history.find(run => !run.unconfirmed && run.date <= session.date && run.items.some(old => old.exercise.id === item.exercise.id && old.sets.some(set => set.done)))
          const oldItem = previous?.items.find(old => old.exercise.id === item.exercise.id)
          return <section className="workout-item" key={item.exercise.id}>
            <div className="lined-row"><span className="feature-icon"><Dumbbell size={20} /></span><h3>{item.exercise.name}</h3></div>
            {oldItem && <details className="detail-row"><summary>Предыдущий результат · {fmtDate(previous!.date, { day: 'numeric', month: 'short' })}</summary>
              <p>{oldItem.sets.filter(set => set.done).map(set => displayActual(item.exercise, set)).join(' / ')}</p></details>}
            {item.sets.map((set, index) => <div className={'set-box' + (recordedSet(item.exercise, set) ? ' done' : '')} key={set.id}>
              <div className="set-heading">
                <button className="set-title" onClick={() => setOpenSet(openSet === set.id ? undefined : set.id)} aria-expanded={openSet === set.id}>
                  <ChevronRight size={17} /><strong>Подход {index + 1}</strong><span>{recordedSet(item.exercise, set) ? displayActual(item.exercise, set) : displayTarget(item.exercise, set)}</span></button>
                <button className={'check-button ' + (set.done ? 'checked' : '')} aria-label={'Отметить подход ' + (index + 1) + ' выполненным'}
                  aria-pressed={set.done} disabled={paused || busy || (!set.done && !validActual(item.exercise, set))} onClick={() => {
                    updateSet(item.exercise.id, set.id, value => ({ ...value, done: !value.done, reported: undefined }), true)
                    if (!set.done) setOpenSet(item.sets[index + 1]?.id)
                  }}>{set.done && <Check size={18} />}</button>
              </div>
              {openSet === set.id && <SetFields exercise={item.exercise} set={set} confirming={confirmInitial}
                timerActive={session.restSetId === set.id} change={update => updateSet(item.exercise.id, set.id, update)}
                remove={() => {
                  const current = ref.current
                  const next = current.restSetId === set.id ? settleRest(current, current.pausedAt ?? Date.now()) : current
                  change({ ...next, items: next.items.map(old => old.exercise.id === item.exercise.id ? { ...old, sets: old.sets.filter(value => value.id !== set.id) } : old) })
                }} />}
            </div>)}
            <button className="button secondary full" disabled={item.sets.length >= 40} onClick={() => {
              const next = makeSet(item.sets.at(-1)?.planned ?? defaultTargets(item.exercise, data))
              change({ ...ref.current, items: ref.current.items.map(old => old.exercise.id === item.exercise.id ? { ...old, sets: [...old.sets, next] } : old) })
              setOpenSet(next.id)
            }}><Plus size={17} />Добавить подход</button>
          </section>
        })}
        <button className="button primary" disabled={(confirmInitial && !done) || hasInvalidMarkedSet(session.items)}
          onClick={() => { change({ ...ref.current, endedAt: Date.now() }); setReview(true); document.querySelector('.modal')?.scrollTo(0, 0) }}>Завершить тренировку</button>
        <button className="button secondary" onClick={close}>Закрыть и продолжить позже</button>
        {discard ? <div className="notice error"><p>Удалить черновик этой тренировки?</p><div className="inline-form">
          <button className="button secondary" onClick={() => setDiscard(false)}>Отмена</button>
          <button className="button danger" onClick={async () => {
            if (await data.save([{ kind: 'draft', id: session.id, value: null }])) onClose()
          }}>Удалить черновик</button></div></div> : <button className="button quiet" onClick={() => setDiscard(true)}>Удалить черновик</button>}
      </>}
    </div>
  </Modal>
}
const hasInvalidMarkedSet = (items: WorkoutItem[]) => items.some(item => item.sets.some(set => set.done && !validActual(item.exercise, set)))
const defaultTargets = (exercise: Exercise, data: Rhythm) => {
  const { weight, reps, seconds, rest } = prescription(exercise, data.program)
  return { weight, reps, seconds, rest }
}
const displayTarget = (exercise: Exercise, set: WorkoutSet) => exercise.metric === 'time' ? set.planned.seconds + ' сек.' :
  (exercise.metric === 'weight' ? numberFmt(set.planned.weight) + ' кг × ' : '') + set.planned.reps + ' повт.'
const displayActual = (exercise: Exercise, set: WorkoutSet) => exercise.metric === 'time' ? set.actual.seconds + ' сек.' :
  (exercise.metric === 'weight' ? numberFmt(set.actual.weight) + ' кг × ' : '') + set.actual.reps + ' повт.'

function SetFields({ exercise, set, confirming, timerActive, change, remove }: { exercise: Exercise; set: WorkoutSet; confirming: boolean;
  timerActive: boolean; change: (update: (previous: WorkoutSet) => WorkoutSet) => void; remove: () => void }) {
  return <div className="set-fields stack compact">
    <p className="muted">План · {displayTarget(exercise, set)}</p>
    <div className="form-grid">
      <ActualFields exercise={exercise} set={set} change={change} report />
      {!confirming && <Num label="План отдыха, сек." value={set.planned.rest} max={3600} onChange={rest => change(old => ({ ...old, planned: { ...old.planned, rest } }))} />}
      <Num label="Фактический отдых, сек." optional max={3600} placeholder="Не указан" disabled={timerActive} value={set.restActual}
        onChange={restActual => change(old => ({ ...old, restActual }))} />
      <EffortPicker label="Сложность подхода" value={set.effort} onChange={effort => change(old => ({ ...old, effort }))} />
    </div>
    <label className="toggle"><input type="checkbox" checked={set.quality} onChange={event => change(old => ({ ...old, quality: event.target.checked }))} />Техника соблюдена</label>
    <label className="field"><span>Комментарий к подходу</span><input maxLength={4000} value={set.comment} onChange={event => change(old => ({ ...old, comment: event.target.value }))} /></label>
    <button className="button quiet danger-text" onClick={remove}><Trash2 size={16} />Удалить подход</button>
  </div>
}

function ActualFields({ exercise, set, change, report = false }: { exercise: Exercise; set: WorkoutSet;
  change: (update: (previous: WorkoutSet) => WorkoutSet) => void; report?: boolean }) {
  const update = (field: 'seconds' | 'reps', value: number) => change(old => {
    const actual = { ...old.actual, [field]: value }
    return report ? reportActual(exercise, old, actual) : { ...old, actual }
  })
  return <>
    {exercise.metric === 'weight' && <Num label={equipLabel(exercise.metric, exercise.multiplier) + ', кг'} value={set.actual.weight} max={1000} step={0.01}
      onChange={weight => change(old => ({ ...old, actual: { ...old.actual, weight } }))} />}
    {exercise.metric === 'time' ? <Num label={equipLabel(exercise.metric, exercise.multiplier) + ', сек.'} value={set.actual.seconds} max={7200}
      onChange={seconds => update('seconds', seconds)} /> :
      <Num label="Фактические повторения" value={set.actual.reps} max={999} onChange={reps => update('reps', reps)} />}
  </>
}

export function HistoryEditor({ data, run, onSave, onClose }: { data: Rhythm; run: History;
  onSave: (items: WorkoutItem[]) => Promise<boolean>; onClose: () => void }) {
  const [items, setItems] = useState(() => run.items.map(item => ({ ...item, plannedSets: item.plannedSets ?? item.sets.length })))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const updateSets = (index: number, edit: (sets: WorkoutSet[]) => WorkoutSet[]) => setItems(current => current.map((item, i) =>
    i === index ? { ...item, sets: edit(item.sets) } : item))
  const hasResults = items.some(item => item.sets.some(set => recordedSet(item.exercise, set)))

  return <Modal title="Редактировать тренировку" onClose={() => { if (!busy) onClose() }}>
    <div className="stack workout">
      <div className="section-head"><p>{fmtDate(run.date, { day: 'numeric', month: 'long', year: 'numeric' })}</p><StatusPill status={workoutResult(items)} /></div>
      <WorkoutTiming run={run} />
      {items.map(({ exercise, sets }, itemIndex) => <section key={itemIndex} className="workout-item">
        <h3>{exercise.name}</h3>
        {sets.map((set, index) => <div key={set.id} className="set-box set-fields stack compact">
          <div className="section-head"><strong>Подход {index + 1}</strong>
            <button className="icon-button danger-text" aria-label={'Удалить подход ' + (index + 1)} disabled={busy}
              onClick={() => updateSets(itemIndex, current => current.filter(value => value.id !== set.id))}><Trash2 size={16} /></button></div>
          <div className="form-grid"><ActualFields exercise={exercise} set={set} change={update =>
            updateSets(itemIndex, current => current.map(value => value.id === set.id ? update(value) : value))} /></div>
          <label className="toggle"><input type="checkbox" checked={set.done} disabled={busy || (!set.done && !validActual(exercise, set))}
            onChange={event => {
              const done = event.target.checked
              updateSets(itemIndex, current => current.map(value => value.id === set.id ? { ...value, done, reported: undefined } : value))
            }} />Подход выполнен</label>
        </div>)}
        <button className="button secondary full" disabled={busy || sets.length >= 40} onClick={() => updateSets(itemIndex, current =>
          [...current, makeSet(current.at(-1)?.planned ?? defaultTargets(exercise, data))])}><Plus size={17} />Добавить подход</button>
      </section>)}
      {error && <p className="notice error" role="alert">Правки не сохранены. Проверьте сообщение в дневнике или откройте тренировку заново.</p>}
      <button className="button primary" disabled={busy || hasInvalidMarkedSet(items) || (run.unconfirmed && !hasResults)} onClick={async () => {
        setBusy(true)
        if (await onSave(items)) onClose()
        else { setError(true); setBusy(false) }
      }}><CircleCheck size={19} />Сохранить изменения</button>
    </div>
  </Modal>
}
