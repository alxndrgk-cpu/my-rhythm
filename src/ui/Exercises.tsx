import { useState, type FormEvent } from 'react'
import { BicepsFlexed, Check, ChevronRight, Dumbbell, Plus, Search, SlidersHorizontal } from 'lucide-react'
import { matchesCatalogGroup } from '../../supabase/functions/_shared/rhythm/catalog.ts'
import { EQUIPMENT, MUSCLES, metricLabel, newId, type Equipment, type Exercise, type Metric, type Muscle, type Program } from '../../supabase/functions/_shared/rhythm/model.ts'
import { prescription } from '../../supabase/functions/_shared/rhythm/planner.ts'
import type { Rhythm } from '../data/useRhythm'
import { Empty, Heading, Modal, Num, Summary } from './common'
import { TargetFields } from './Calendar'

const days = ['Пн','Вт','Ср','Чт','Пт','Сб','Вс']
const newExercise = (): Exercise => ({
  id: '', name: '', group: 'Бицепс', primary: ['Бицепс'], secondary: [], equipment: ['Без оборудования'],
  difficulty: 'Начальный', metric: 'reps', multiplier: 1, family: '', technique: '', recovery: '', custom: true,
})

export function Exercises({ data }: { data: Rhythm }) {
  const [group, setGroup] = useState<Muscle | ''>('')
  const [query, setQuery] = useState('')
  const [activeOnly, setActiveOnly] = useState(false)
  const [detail, setDetail] = useState<Exercise>()
  const [custom, setCustom] = useState<Exercise>()
  const [builder, setBuilder] = useState<Program>()
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const rows = [...data.exercises.values()].filter(exercise => exercise.id !== 'pushup-choice' && matchesCatalogGroup(exercise, group) &&
    (!activeOnly || data.program.selected.includes(exercise.id)) &&
    (exercise.name + ' ' + exercise.primary.join(' ') + ' ' + exercise.equipment.join(' ')).toLocaleLowerCase('ru').includes(query.trim().toLocaleLowerCase('ru')))
  async function select(exercise: Exercise) {
    const selected = data.program.selected.filter(id => id !== exercise.id && (exercise.family !== 'pushup' || id !== 'pushup-choice'))
    if (!data.program.selected.includes(exercise.id)) selected.push(exercise.id)
    setWorking(true)
    await data.save([{ kind: 'program', id: 'main', value: { ...data.program, selected, manualChoices: data.program.manualChoices || exercise.family === 'pushup' } }])
    setWorking(false)
  }
  async function create(event: FormEvent) {
    event.preventDefault()
    if (!custom) return
    if (!custom.name.trim() || !custom.technique.trim() || !custom.recovery.trim() || !custom.primary.length || !custom.equipment.length) {
      setError('Заполните название, технику, восстановление, основные мышцы и оборудование.')
      return
    }
    const id = newId()
    if (await data.save([{ kind: 'exercise', id, value: { ...custom, id, family: id, name: custom.name.trim() } }])) {
      setCustom(undefined); setGroup(''); setQuery(''); setActiveOnly(false)
    }
  }
  return <>
    <Heading title="Упражнения"><p>Выберите движения и разновидности для своей программы.</p></Heading>
    <section className="card program-banner">
      <div className="lined-row"><span className="feature-icon"><BicepsFlexed size={25} /></span><div><h2>Конструктор программы</h2>
        <p className="muted">{data.program.selected.length} в программе · до {data.program.perWeek} тренировок в неделю · {data.program.recoveryHours} ч восстановления</p></div></div>
      <button className="button secondary" disabled={!data.access.canWrite} onClick={() => { setBuilder(structuredClone(data.program)); setError('') }}><SlidersHorizontal size={18} />Параметры программы</button>
    </section>
    {!!data.schedule.warnings.length && <div className="notice"><ul>{data.schedule.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul></div>}
    <div className="toolbar">
      <label className="search"><Search size={19} /><input aria-label="Поиск по каталогу" placeholder="Поиск по каталогу" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <button className="button secondary" disabled={!data.access.canWrite} onClick={() => { setCustom(newExercise()); setError('') }}><Plus size={18} />Своё упражнение</button>
    </div>
    <div className="chips">
      {(['', ...MUSCLES.filter(name => name !== 'Трицепс')] as (Muscle | '')[]).map(name => <button className={'chip ' + (group === name ? 'active' : '')} key={name}
        onClick={() => setGroup(name)}>{name === 'Грудь' ? 'Грудь и трицепс' : name || 'Все группы'}</button>)}
      <button className={'chip ' + (activeOnly ? 'active' : '')} aria-pressed={activeOnly} onClick={() => setActiveOnly(value => !value)}>В программе</button>
    </div>
    {data.program.selected.includes('pushup-choice') && <div className="notice">Отжимания запланированы. Поставьте галочку у нужных разновидностей, чтобы включить их чередование.</div>}
    {rows.length ? <div className="exercise-grid">{rows.map(exercise => {
      const selected = data.program.selected.includes(exercise.id)
      return <article className="card exercise-card" key={exercise.id}>
        <div className="section-head"><span className="feature-icon"><Dumbbell size={20} /></span>
          <button className={'check-button ' + (selected ? 'checked' : '')} aria-label={exercise.name + ' в программе'} aria-pressed={selected} disabled={working || !data.access.canWrite} onClick={() => select(exercise)}>{selected && <Check size={18} />}</button></div>
        <h2>{exercise.name}</h2><p>{exercise.equipment.join(' · ')} <span>·</span> {exercise.difficulty}</p>
        <button className="text-link" onClick={() => { setDetail(exercise); setError('') }}>Техника и параметры <ChevronRight size={17} /></button>
      </article>
    })}</div> : <div className="card"><Empty>По этим фильтрам ничего не найдено.</Empty></div>}
    {detail && <Modal title={detail.name} onClose={() => setDetail(undefined)}><div className="stack">
      <p>{detail.technique}</p>
      <dl className="fact-list"><div><dt>Основные мышцы</dt><dd>{detail.primary.join(', ')}</dd></div><div><dt>Вспомогательные</dt><dd>{detail.secondary.join(', ') || '—'}</dd></div>
        <div><dt>Оборудование</dt><dd>{detail.equipment.join(', ')}</dd></div><div><dt>Сложность</dt><dd>{detail.difficulty}</dd></div>
        <div><dt>Измерение</dt><dd>{metricLabel[detail.metric]}</dd></div></dl>
      <div className="subcard"><strong>Восстановление</strong><p className="muted">{detail.recovery}</p></div>
      <h3>Плановая нагрузка</h3>{data.program.setupPending && !data.program.targets[detail.id] ? <p className="muted">Задайте нагрузку при настройке своей программы.</p> :
        data.access.canWrite ? <EditTarget key={detail.id} exercise={detail} data={data} /> : <Summary target={prescription(detail, data.program)} exercise={detail} />}
      <button className="button secondary" disabled={working || !data.access.canWrite} onClick={() => select(detail)}>{data.program.selected.includes(detail.id) ? 'Убрать из программы' : 'Добавить в программу'}</button>
    </div></Modal>}
    {builder && <Modal title="Параметры программы" onClose={() => setBuilder(undefined)}><form className="stack" onSubmit={async event => {
      event.preventDefault()
      if (!builder.days.length) { setError('Выберите хотя бы один доступный день.'); return }
      if (await data.save([{ kind: 'program', id: 'main', value: { ...data.program, days: builder.days, minutes: builder.minutes, perWeek: builder.perWeek, recoveryHours: builder.recoveryHours } }])) setBuilder(undefined)
    }}>
      <fieldset><legend>Доступные дни</legend><div className="chips">{days.map((day, index) => <button type="button" key={day} className={'chip ' + (builder.days.includes(index) ? 'active' : '')} aria-pressed={builder.days.includes(index)}
        onClick={() => setBuilder({ ...builder, days: builder.days.includes(index) ? builder.days.filter(item => item !== index) : [...builder.days, index] })}>{day}</button>)}</div></fieldset>
      <div className="form-grid"><Num label="Тренировок в неделю" value={builder.perWeek} min={1} max={7} onChange={perWeek => setBuilder({ ...builder, perWeek })} />
        <Num label="Лимит, мин." value={builder.minutes} min={5} max={180} onChange={minutes => setBuilder({ ...builder, minutes })} />
        <Num label="Восстановление, ч" value={builder.recoveryHours} max={168} onChange={recoveryHours => setBuilder({ ...builder, recoveryHours })} /></div>
      {error && <p className="notice error" role="alert">{error}</p>}<button className="button primary">Перестроить расписание</button>
    </form></Modal>}
    {custom && <Modal title="Новое упражнение" onClose={() => setCustom(undefined)}>
      <form className="stack" onSubmit={create}>
        <label className="field"><span>Название</span><input required maxLength={150} value={custom.name} onChange={event => setCustom({ ...custom, name: event.target.value })} /></label>
        <div className="form-grid">
          <label className="field"><span>Группа каталога</span><select value={custom.group} onChange={event => setCustom({ ...custom, group: event.target.value as Muscle })}>{MUSCLES.map(item => <option key={item}>{item}</option>)}</select></label>
          <label className="field"><span>Сложность</span><select value={custom.difficulty} onChange={event => setCustom({ ...custom, difficulty: event.target.value as Exercise['difficulty'] })}>{['Начальный', 'Средний', 'Высокий'].map(item => <option key={item}>{item}</option>)}</select></label>
          <label className="field"><span>Измерение</span><select value={custom.metric} onChange={event => setCustom({ ...custom, metric: event.target.value as Metric })}>{Object.entries(metricLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          {custom.metric !== 'reps' && <label className="field"><span>{custom.metric === 'weight' ? 'Множитель веса' : 'Сторон'}</span><select value={custom.multiplier} onChange={event => setCustom({ ...custom, multiplier: +event.target.value })}><option value="1">1</option><option value="2">2</option></select></label>}
        </div>
        {(['primary','secondary','equipment'] as const).map(key => <fieldset key={key}><legend>{{ primary: 'Основные мышцы', secondary: 'Вспомогательные мышцы', equipment: 'Оборудование' }[key]}</legend>
          <div className="chips">{(key === 'equipment' ? EQUIPMENT : MUSCLES).map(item => {
            const options = custom[key] as string[]
            return <button className={'chip ' + (options.includes(item) ? 'active' : '')} aria-pressed={options.includes(item)} type="button" key={item}
              onClick={() => {
                const next = options.includes(item) ? options.filter(value => value !== item) : [...options, item]
                if (key === 'equipment') setCustom({ ...custom, equipment: next as Equipment[] })
                else {
                  const other = key === 'primary' ? 'secondary' : 'primary'
                  setCustom({ ...custom, [key]: next as Muscle[], [other]: custom[other].filter(value => !next.includes(value)) })
                }
              }}>{item}</button>
          })}</div></fieldset>)}
        <label className="field"><span>Техника</span><textarea required maxLength={4000} value={custom.technique} onChange={event => setCustom({ ...custom, technique: event.target.value })} /></label>
        <label className="field"><span>Восстановление</span><textarea required maxLength={4000} value={custom.recovery} onChange={event => setCustom({ ...custom, recovery: event.target.value })} /></label>
        {error && <p className="notice error" role="alert">{error}</p>}<button className="button primary">Добавить в каталог</button>
      </form>
    </Modal>}
  </>
}

function EditTarget({ exercise, data }: { exercise: Exercise; data: Rhythm }) {
  const [target, setTarget] = useState(() => prescription(exercise, data.program))
  const [saved, setSaved] = useState(false)
  return <div className="stack compact">
    <Summary target={target} exercise={exercise} />
    <TargetFields target={target} exercise={exercise} weights={data.program.weights} onChange={next => { setTarget(next); setSaved(false) }} />
    <button className="button primary" disabled={exercise.metric === 'weight' && !data.program.weights.includes(target.weight)} onClick={async () => {
      if (await data.save([{ kind: 'program', id: 'main', value: { ...data.program, targets: { ...data.program.targets, [exercise.id]: target } } }])) setSaved(true)
    }}>{saved ? 'Нагрузка сохранена' : 'Сохранить нагрузку'}</button>
  </div>
}
