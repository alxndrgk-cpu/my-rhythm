import { useState, type FormEvent } from 'react'
import { addDays, EQUIPMENT, numberFmt, type Equipment } from '../../supabase/functions/_shared/rhythm/model.ts'
import { buildSchedule, prescription } from '../../supabase/functions/_shared/rhythm/planner.ts'
import type { Rhythm } from '../data/useRhythm'
import { TargetFields } from './Calendar'
import { Modal, Num } from './common'

const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']

export function ProgramSetup({ data, onClose }: { data: Rhythm; onClose: () => void }) {
  const [program, setProgram] = useState(data.program)
  const [reminders, setReminders] = useState(() => ({ morning: data.preferences.morning, evening: data.preferences.evening }))
  const [newWeight, setNewWeight] = useState<number | null>(null)
  const [exerciseId, setExerciseId] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const available = [...data.exercises.values()].filter(exercise => exercise.id !== 'pushup-choice')
  const selected = available.filter(exercise => program.selected.includes(exercise.id))
  const usable = (exercise: typeof available[number]) => exercise.equipment.every(gear => gear === 'Без оборудования' || program.equipment.includes(gear)) &&
    (exercise.metric !== 'weight' || program.weights.length > 0)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !data.access.canWrite) return
    if (!selected.length || !program.days.length) { setError('Выберите хотя бы одно упражнение и один день тренировки.'); return }
    if (selected.some(exercise => !usable(exercise))) { setError('Проверьте оборудование и веса выбранных упражнений.'); return }
    if (Object.values(reminders).some(reminder => !/^([01]\d|2[0-3]):[0-5]\d$/.test(reminder.time))) {
      setError('Введите время обоих напоминаний.'); return
    }
    const next = { ...program, selected: selected.map(exercise => exercise.id), setupPending: false, manualChoices: true,
      targets: Object.fromEntries(selected.map(exercise => [exercise.id, prescription(exercise, program)])) }
    const preview = buildSchedule(next, data.exercises, data.plans, data.history, data.drafts, data.today, addDays(data.today, 14))
    if (![...preview.plans.values()].some(plan => plan.status === 'planned' && plan.date >= data.today)) {
      setError('График не помещается в выбранные дни и лимит времени. Проверьте параметры.'); return
    }
    setBusy(true)
    try {
      if (await data.save([{ kind: 'program', id: 'main', value: next },
        { kind: 'preferences', id: 'main', value: { ...data.preferences, ...reminders } }])) onClose()
      else setError('Не удалось сохранить программу. Проверьте доступ и попробуйте снова.')
    } finally { setBusy(false) }
  }

  function toggleGear(gear: Equipment) {
    setProgram(current => ({ ...current, equipment: current.equipment.includes(gear) ? current.equipment.filter(item => item !== gear) : [...current.equipment, gear] }))
  }

  return <Modal title="Настроить свой график" onClose={() => { if (!busy) onClose() }}>
    <form className="stack" noValidate onSubmit={save}>
      <fieldset><legend>Оборудование</legend><div className="chips">{EQUIPMENT.filter(gear => gear !== 'Без оборудования').map(gear =>
        <button key={gear} type="button" className={'chip ' + (program.equipment.includes(gear) ? 'active' : '')}
          aria-pressed={program.equipment.includes(gear)} onClick={() => toggleGear(gear)}>{gear}</button>)}</div>
        <p className="muted">Упражнения без оборудования доступны всегда.</p>
        {program.equipment.includes('Гантели') && <div className="stack compact">
          <Num label="Вес одной гантели, кг" min={0.01} max={1000} step={0.01} optional value={newWeight} onChange={setNewWeight} />
          <button type="button" className="button secondary" disabled={!newWeight || program.weights.includes(newWeight) || program.weights.length >= 200} onClick={() => {
            if (newWeight) setProgram(current => ({ ...current, weights: [...current.weights, newWeight] }))
            setNewWeight(null)
          }}>Добавить вес</button>
          <div className="chips">{program.weights.map(weight => <button key={weight} type="button" className="chip active" aria-label={'Убрать вес ' + numberFmt(weight)}
            onClick={() => setProgram(current => ({ ...current, weights: current.weights.filter(value => value !== weight) }))}>{numberFmt(weight)} кг ×</button>)}</div>
        </div>}
      </fieldset>
      <fieldset><legend>Упражнения и нагрузка</legend><div className="stack compact">
        <label className="field"><span>Упражнение из каталога</span><select value={exerciseId} onChange={event => setExerciseId(event.target.value)}>
          <option value="">Выберите упражнение</option>{available.filter(exercise => !program.selected.includes(exercise.id)).map(exercise =>
            <option key={exercise.id} value={exercise.id} disabled={!usable(exercise)}>{exercise.name}</option>)}</select></label>
        <button type="button" className="button secondary" disabled={!exerciseId || !available.some(exercise => exercise.id === exerciseId && usable(exercise))}
          onClick={() => { setProgram(current => ({ ...current, selected: [...current.selected, exerciseId] })); setExerciseId('') }}>Добавить упражнение</button>
        {selected.map(exercise => <div className="subcard stack compact" key={exercise.id}>
          <div className="section-head"><strong>{exercise.name}</strong><button type="button" className="button quiet" aria-label={'Убрать ' + exercise.name}
            onClick={() => setProgram(current => ({ ...current, selected: current.selected.filter(id => id !== exercise.id) }))}>Убрать</button></div>
          <TargetFields target={prescription(exercise, program)} exercise={exercise} weights={program.weights}
            onChange={target => setProgram(current => ({ ...current, targets: { ...current.targets, [exercise.id]: target } }))} />
        </div>)}
      </div></fieldset>
      <fieldset><legend>Дни тренировок и восстановления</legend><div className="chips">{weekdays.map((day, index) =>
        <button key={day} type="button" className={'chip ' + (program.days.includes(index) ? 'active' : '')} aria-pressed={program.days.includes(index)}
          onClick={() => setProgram(current => ({ ...current, days: current.days.includes(index) ? current.days.filter(value => value !== index) : [...current.days, index] }))}>{day}</button>)}</div>
        <p className="muted">Невыбранные дни остаются для отдыха.</p>
        <div className="form-grid">
          <Num label="Тренировок в неделю" value={program.perWeek} min={1} max={7} onChange={perWeek => setProgram(current => ({ ...current, perWeek }))} />
          <Num label="Лимит, мин." value={program.minutes} min={5} max={180} onChange={minutes => setProgram(current => ({ ...current, minutes }))} />
          <Num label="Восстановление, ч" value={program.recoveryHours} max={168} onChange={recoveryHours => setProgram(current => ({ ...current, recoveryHours }))} />
        </div>
      </fieldset>
      <fieldset><legend>Напоминания по времени Иркутска</legend><div className="stack compact">{(['morning', 'evening'] as const).map(kind => {
        const title = kind === 'morning' ? 'Утром о тренировке сегодня' : 'Вечером о тренировке завтра'
        return <div className="subcard stack compact" key={kind}>
          <label className="toggle"><input type="checkbox" checked={reminders[kind].enabled} onChange={event => setReminders({ ...reminders, [kind]: { ...reminders[kind], enabled: event.target.checked } })} />{title}</label>
          <label className="field"><span>Время · {title.toLowerCase()}</span><input type="time" value={reminders[kind].time}
            onChange={event => setReminders({ ...reminders, [kind]: { ...reminders[kind], time: event.target.value } })} /></label>
        </div>
      })}</div></fieldset>
      {!data.access.canWrite && <p className="notice">Можно ознакомиться с настройкой. Для сохранения программы нужен действующий доступ.</p>}
      {error && <p className="notice error" role="alert">{error}</p>}
      <button className="button primary" disabled={busy || !data.access.canWrite}>Сохранить и создать календарь</button>
    </form>
  </Modal>
}
