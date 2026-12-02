import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { X, Dumbbell, Layers3, Repeat2, Timer } from 'lucide-react'
import { numberFmt, STATUS, type Exercise, type History, type Prescription, type Status, type WorkoutItem } from '../../supabase/functions/_shared/rhythm/model.ts'
import { normalizeNumericText, parseNumericText } from '../domain/numbers'
import { workoutTiming } from '../domain/training'

export function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return <header className="page-heading"><h1>{title}</h1>{children}</header>
}
export function StatusPill({ status }: { status: Status }) {
  return <span className={'pill ' + status}><i />{STATUS[status]}</span>
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>
}
export function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  return <dialog ref={dialog} className="modal" aria-label={title} onCancel={event => { event.preventDefault(); onClose() }}
    onClick={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="modal-content">
      <div className="modal-head"><h2>{title}</h2><button className="icon-button" aria-label="Закрыть" onClick={onClose}><X size={20} /></button></div>
      {children}
    </div>
  </dialog>
}
type NumProps = { label: string; max: number; min?: number; step?: number; disabled?: boolean; placeholder?: string } &
  ({ optional?: false; value: number; onChange: (n: number) => void } | { optional: true; value: number | null; onChange: (n: number | null) => void })

export function Num(props: NumProps) {
  const { label, value, max, min = 0, step = 1, disabled, placeholder, onChange } = props
  const [editing, setEditing] = useState<string>()
  const [hint, setHint] = useState('')
  const hintId = useId()
  const bounds = `Введите ${step === 1 ? 'целое число' : 'число'} от ${min} до ${max}.`
  return <label className="field"><span>{label}</span><input type="text" inputMode={step === 1 ? 'numeric' : 'decimal'}
    aria-label={label} aria-describedby={hint ? hintId : undefined} autoComplete="off" disabled={disabled}
    placeholder={placeholder} value={editing ?? value ?? ''} onChange={event => {
      const text = normalizeNumericText(event.target.value)
      const number = parseNumericText(text, min, max, step)
      setEditing(text)
      setHint('')
      event.currentTarget.setCustomValidity(number !== undefined || (text === '' && props.optional) ? '' : bounds)
      if (!text && props.optional) props.onChange(null)
      else if (number !== undefined) onChange(number)
    }} onBlur={event => {
      if (editing !== undefined && !(editing === '' && props.optional) && parseNumericText(editing, min, max, step) === undefined) {
        setHint(`${bounds} Сохранено последнее допустимое значение.`)
      }
      event.currentTarget.setCustomValidity('')
      setEditing(undefined)
    }} />{hint && <small id={hintId} className="danger-text" role="status">{hint}</small>}</label>
}

export function WorkoutTiming({ run }: { run: History }) {
  const { start, end, durationMs } = workoutTiming(run)
  if (!start && !end) return null
  const minutes = durationMs === undefined ? undefined : Math.floor(durationMs / 60_000)
  const duration = minutes === undefined ? undefined : minutes === 0 ? Math.floor(durationMs! / 1000) + ' сек.' :
    minutes < 60 ? minutes + ' мин.' : `${Math.floor(minutes / 60)} ч ${minutes % 60} мин.`
  return <dl className="workout-timing">
    {start && <div><dt>Начало тренировки</dt><dd>{start}</dd></div>}
    {end && <div><dt>Завершение тренировки</dt><dd>{end}</dd></div>}
    {duration && <div><dt>Продолжительность</dt><dd>{duration}</dd></div>}
  </dl>
}
export function Summary({ target, exercise }: { target: Prescription; exercise?: Exercise }) {
  return <div className="exercise-metrics">
    {exercise?.metric === 'weight' && <span><Dumbbell />{numberFmt(target.weight)} кг</span>}
    <span><Layers3 />{target.sets} подх.</span>
    <span>{exercise?.metric === 'time' ? <Timer /> : <Repeat2 />}{exercise?.metric === 'time' ? target.seconds + ' сек.' : target.reps + ' повт.'}</span>
    <span><Timer />{target.rest} сек. отдых</span>
  </div>
}
export function WorkoutItemRow({ item }: { item: WorkoutItem }) {
  const done = item.sets.filter(set => set.done).length
  return <div className="lined-row">
    <span className="feature-icon"><Dumbbell size={20} /></span>
    <div><strong>{item.exercise.name}</strong><div className="exercise-metrics"><span><Layers3 />{done} из {item.plannedSets ?? item.sets.length} подх.</span></div></div>
  </div>
}
export const timeText = (ms: number) => {
  const value = Math.max(0, Math.ceil(ms / 1000))
  const seconds = String(value % 60).padStart(2, '0')
  const minutes = String(Math.floor(value / 60) % 60).padStart(2, '0')
  return value >= 3600 ? Math.floor(value / 3600) + ':' + minutes + ':' + seconds : minutes + ':' + seconds
}
