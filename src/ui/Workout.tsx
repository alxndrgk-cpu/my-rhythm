import { useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, CircleCheck, Dumbbell, Pause, Play, Plus, Timer, Trash2 } from 'lucide-react'
import { equipLabel } from '../../supabase/functions/_shared/rhythm/catalog.ts'
import { EFFORT, fmtDate, numberFmt, type Effort, type Exercise, type Session, type WorkoutSet } from '../../supabase/functions/_shared/rhythm/model.ts'
import type { Rhythm } from '../data/useRhythm'
import { beginRest, completeSession, elapsed, makeSet, settleRest, timeLeft, togglePause } from '../domain/training'
import { Modal, Num, timeText } from './common'

function EffortPicker({ value, onChange, label }: { value: Effort | ''; onChange: (next: Effort | '') => void; label: string }) {
  return <label className="field"><span>{label}</span><select value={value} onChange={event => onChange(event.target.value as Effort | '')}>
    <option value="">Не указана</option>{Object.entries(EFFORT).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></label>
}
export function Workout({ data, draft, confirmInitial, onClose }: { data: Rhythm; draft: Session; confirmInitial: boolean; onClose: () => void }) {
  const [session, setSession] = useState(draft)
  const ref = useRef(draft)
  const [now, setNow] = useState(Date.now())
  const [review, setReview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [discard, setDiscard] = useState(false)
  const [saveStatus, setSaveStatus] = useState('Черновик сохранён')
  const [openSet, setOpenSet] = useState(() => draft.items.flatMap(item => item.sets).find(set => !set.done)?.id)
  const saving = useRef<Promise<boolean>>(Promise.resolve(true))
  const rest = timeLeft(session, now)
  const paused = session.pausedAt !== undefined
  const allSets = session.items.flatMap(item => item.sets)
  const done = allSets.filter(set => set.done).length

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
    const source = ref.current
    const result = completeSession(source)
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
          <strong>{done} / {allSets.length} <span>подходов</span></strong></div>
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
        <label className="field"><span>Повторы в запасе</span><input type="number" inputMode="numeric" placeholder="Не указано" min={0} max={99} value={session.reserve ?? ''}
          onChange={event => change({ ...ref.current, reserve: Number.isFinite(event.target.valueAsNumber) ? Math.max(0, Math.min(99, Math.trunc(event.target.valueAsNumber))) : null })} /></label>
        <label className="toggle"><input type="checkbox" checked={session.pain} onChange={event => change({ ...ref.current, pain: event.target.checked })} />Была боль</label>
        <label className="field"><span>Комментарий к тренировке</span><textarea maxLength={4000} value={session.comment} onChange={event => change({ ...ref.current, comment: event.target.value })} /></label>
        {done !== allSets.length && <p className="notice">Тренировка будет сохранена как частично выполненная.</p>}
        <button className="button primary" disabled={busy || (confirmInitial && !done)} onClick={finish}><CircleCheck size={19} />Сохранить результаты</button>
        <button className="button quiet" disabled={busy} onClick={() => setReview(false)}>Вернуться к подходам</button>
      </> : <>
        {session.items.map(item => {
          const previous = data.history.find(run => !run.unconfirmed && run.date <= session.date && run.items.some(old => old.exercise.id === item.exercise.id && old.sets.some(set => set.done)))
          const oldItem = previous?.items.find(old => old.exercise.id === item.exercise.id)
          return <section className="workout-item" key={item.exercise.id}>
            <div className="lined-row"><span className="feature-icon"><Dumbbell size={20} /></span><h3>{item.exercise.name}</h3></div>
            {oldItem && <details className="detail-row"><summary>Предыдущий результат · {fmtDate(previous!.date, { day: 'numeric', month: 'short' })}</summary>
              <p>{oldItem.sets.filter(set => set.done).map(set => displayActual(item.exercise, set)).join(' / ')}</p></details>}
            {item.sets.map((set, index) => <div className={'set-box' + (set.done ? ' done' : '')} key={set.id}>
              <div className="set-heading">
                <button className="set-title" onClick={() => setOpenSet(openSet === set.id ? undefined : set.id)} aria-expanded={openSet === set.id}>
                  <ChevronRight size={17} /><strong>Подход {index + 1}</strong><span>{set.done ? displayActual(item.exercise, set) : displayTarget(item.exercise, set)}</span></button>
                <button className={'check-button ' + (set.done ? 'checked' : '')} aria-label={'Отметить подход ' + (index + 1) + ' выполненным'}
                  aria-pressed={set.done} disabled={paused || busy || !valid(item.exercise, set)} onClick={() => {
                    updateSet(item.exercise.id, set.id, value => ({ ...value, done: !value.done }), true)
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
              const next = makeSet(item.sets.at(-1)?.planned ?? { weight: 0, reps: item.exercise.metric === 'time' ? 0 : 8, seconds: item.exercise.metric === 'time' ? 25 : 0, rest: 75 })
              change({ ...ref.current, items: ref.current.items.map(old => old.exercise.id === item.exercise.id ? { ...old, sets: [...old.sets, next] } : old) })
              setOpenSet(next.id)
            }}><Plus size={17} />Добавить подход</button>
          </section>
        })}
        <button className="button primary" disabled={(confirmInitial && !done) || allSets.some(set => set.done && !valid(session.items.find(item => item.sets.some(value => value.id === set.id))!.exercise, set))}
          onClick={() => { setReview(true); document.querySelector('.modal')?.scrollTo(0, 0) }}>Завершить тренировку</button>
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
const valid = (exercise: Exercise, set: WorkoutSet) => exercise.metric === 'time' ? set.actual.seconds > 0 : set.actual.reps > 0 && (exercise.metric !== 'weight' || set.actual.weight > 0)
const displayTarget = (exercise: Exercise, set: WorkoutSet) => exercise.metric === 'time' ? set.planned.seconds + ' сек.' :
  (exercise.metric === 'weight' ? numberFmt(set.planned.weight) + ' кг × ' : '') + set.planned.reps + ' повт.'
const displayActual = (exercise: Exercise, set: WorkoutSet) => exercise.metric === 'time' ? set.actual.seconds + ' сек.' :
  (exercise.metric === 'weight' ? numberFmt(set.actual.weight) + ' кг × ' : '') + set.actual.reps + ' повт.'

function SetFields({ exercise, set, confirming, timerActive, change, remove }: { exercise: Exercise; set: WorkoutSet; confirming: boolean;
  timerActive: boolean; change: (update: (previous: WorkoutSet) => WorkoutSet) => void; remove: () => void }) {
  return <div className="set-fields stack compact">
    <p className="muted">План · {displayTarget(exercise, set)}</p>
    <div className="form-grid">
      {exercise.metric === 'weight' && <Num label={equipLabel(exercise.metric, exercise.multiplier) + ', кг'} value={set.actual.weight} max={1000} step={0.01}
        onChange={weight => change(old => ({ ...old, actual: { ...old.actual, weight } }))} />}
      {exercise.metric === 'time' ? <Num label={equipLabel(exercise.metric, exercise.multiplier) + ', сек.'} value={set.actual.seconds} max={7200}
        onChange={seconds => change(old => ({ ...old, actual: { ...old.actual, seconds } }))} /> :
        <Num label="Фактические повторения" value={set.actual.reps} max={999} onChange={reps => change(old => ({ ...old, actual: { ...old.actual, reps } }))} />}
      {!confirming && <Num label="План отдыха, сек." value={set.planned.rest} max={3600} onChange={rest => change(old => ({ ...old, planned: { ...old.planned, rest } }))} />}
      <label className="field"><span>Фактический отдых, сек.</span><input type="number" min={0} max={3600} placeholder="Не указан" disabled={timerActive} value={set.restActual ?? ''}
        onChange={event => change(old => ({ ...old, restActual: Number.isFinite(event.target.valueAsNumber) ?
          Math.max(0, Math.min(3600, Math.trunc(event.target.valueAsNumber))) : null }))} /></label>
      <EffortPicker label="Сложность подхода" value={set.effort} onChange={effort => change(old => ({ ...old, effort }))} />
    </div>
    <label className="toggle"><input type="checkbox" checked={set.quality} onChange={event => change(old => ({ ...old, quality: event.target.checked }))} />Техника соблюдена</label>
    <label className="field"><span>Комментарий к подходу</span><input maxLength={4000} value={set.comment} onChange={event => change(old => ({ ...old, comment: event.target.value }))} /></label>
    <button className="button quiet danger-text" onClick={remove}><Trash2 size={16} />Удалить подход</button>
  </div>
}
