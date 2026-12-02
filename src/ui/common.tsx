import { useEffect, useRef, type ReactNode } from 'react'
import { X, Dumbbell, Layers3, Repeat2, Timer } from 'lucide-react'
import { numberFmt, STATUS, type Exercise, type Prescription, type Status, type WorkoutItem } from '../../supabase/functions/_shared/rhythm/model.ts'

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
export function Num({ label, value, onChange, max, min = 0, step = 1, disabled = false }: {
  label: string; value: number; onChange: (n: number) => void; max: number; min?: number; step?: number; disabled?: boolean
}) {
  return <label className="field"><span>{label}</span><input type="number" inputMode={step === 1 ? 'numeric' : 'decimal'} min={min} max={max} step={step} disabled={disabled}
    value={value} onChange={event => { const next = event.target.valueAsNumber; if (Number.isFinite(next)) onChange(Math.min(max, Math.max(min, step === 1 ? Math.trunc(next) : next))); else if (event.target.value === '') onChange(min) }} /></label>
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
    <div><strong>{item.exercise.name}</strong><div className="exercise-metrics"><span><Layers3 />{done} из {item.sets.length} подх.</span></div></div>
  </div>
}
export const timeText = (ms: number) => {
  const value = Math.max(0, Math.ceil(ms / 1000))
  const seconds = String(value % 60).padStart(2, '0')
  const minutes = String(Math.floor(value / 60) % 60).padStart(2, '0')
  return value >= 3600 ? Math.floor(value / 3600) + ':' + minutes + ':' + seconds : minutes + ':' + seconds
}
