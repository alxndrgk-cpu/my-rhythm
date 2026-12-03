import { DEFAULT_REPS, START, addDays, daysBetween, weekday, type Exercise, type History, type Muscle, type Plan, type Prescription, type Program, type Session } from './model.ts'

export function prescription(exercise: Exercise, program: Program): Prescription {
  const target = program.targets[exercise.id]
  const weights = program.weights.filter(x => x > 0).sort((a, b) => a - b)
  const usualWeight = exercise.id === 'curl' ? 8 : weights[0] ?? 0
  const desired = target?.weight ?? usualWeight
  const weight = exercise.metric === 'weight' ? weights.filter(x => x <= desired).at(-1) ?? weights[0] ?? 0 : 0
  return { exerciseId: exercise.id, sets: target?.sets ?? 3, reps: exercise.metric === 'time' ? 0 : target?.reps ?? DEFAULT_REPS,
    seconds: exercise.metric === 'time' ? target?.seconds ?? 25 : 0, weight, rest: target?.rest ?? 75 }
}

type Load = Map<Muscle, number>
function loadFor(items: { exercise: Exercise; sets: number }[]): Load {
  const load: Load = new Map()
  for (const { exercise, sets } of items) {
    for (const muscle of exercise.primary) load.set(muscle, (load.get(muscle) ?? 0) + sets)
    for (const muscle of exercise.secondary) load.set(muscle, (load.get(muscle) ?? 0) + sets * (muscle === 'Корпус' ? 0.25 : 0.5))
  }
  return load
}
const planLoad = (plan: Plan, exercises: Map<string, Exercise>) => loadFor(plan.items.flatMap(item => {
  const exercise = exercises.get(item.exerciseId)
  return exercise ? [{ exercise, sets: item.sets }] : []
}))
const performedLoad = (session: Session) => loadFor(session.items.map(({ exercise, sets }) => ({
  exercise, sets: sets.filter(set => set.done).length || ('unconfirmed' in session && session.unconfirmed ? sets.length : 0),
})))
function overlaps(a: Load, b: Load) {
  for (const [muscle, value] of a) {
    const other = b.get(muscle) ?? 0
    if (value >= 1 && other >= 1 && value + other >= 3) return true
  }
  return false
}
const estimate = (target: Prescription) => target.sets * (Math.max(30, target.seconds, target.reps * 3) + 15) + Math.max(0, target.sets - 1) * target.rest
const monday = (date: string) => addDays(date, -weekday(date))

export interface Schedule { plans: Map<string, Plan>; warnings: string[] }
export function buildSchedule(program: Program, exercises: Map<string, Exercise>, overrides: Record<string, Plan>, history: History[],
  drafts: Session[], today: string, until: string, legacyStarter = false): Schedule {
  const start = legacyStarter && today < START ? START : today
  const first = legacyStarter && start < '2026-12-04' ? START : monday(start)
  const plans = new Map<string, Plan>()
  const warnings = new Set<string>()
  if (program.setupPending) return { plans: new Map(Object.entries(overrides)), warnings: [] }
  const hasEquipment = (exercise: Exercise) => exercise.equipment.every(item => item === 'Без оборудования' || program.equipment.includes(item))
  const active = program.selected.flatMap(id => {
    const exercise = exercises.get(id)
    if (!exercise) return []
    if (!hasEquipment(exercise) || (exercise.metric === 'weight' && !program.weights.some(x => x > 0))) {
      warnings.add(`«${exercise.name}» требует доступного оборудования или веса.`)
      return []
    }
    if (estimate(prescription(exercise, program)) > program.minutes * 60) {
      warnings.add(`«${exercise.name}» не помещается в лимит времени. Сократите число подходов или увеличьте лимит.`)
      return []
    }
    return [exercise]
  })
  const fixed = new Map<string, Load>()
  const weekCounts = new Map<string, number>()
  const counted = new Set<string>()
  const recent = new Map<string, string>()
  const recordChoice = (id: string, date: string) => {
    if (date < start && (recent.get(id) ?? '') < date) recent.set(id, date)
  }
  const count = (date: string) => {
    if (counted.has(date)) return
    counted.add(date)
    const week = monday(date)
    weekCounts.set(week, (weekCounts.get(week) ?? 0) + 1)
  }
  const recordLoad = (date: string, load: Load) => {
    const current = fixed.get(date) ?? new Map<Muscle, number>()
    for (const [muscle, value] of load) current.set(muscle, (current.get(muscle) ?? 0) + value)
    fixed.set(date, current)
  }
  for (const entry of history) {
    count(entry.date)
    recordLoad(entry.date, performedLoad(entry))
    for (const item of entry.items) recordChoice(item.exercise.id, entry.date)
  }
  for (const entry of drafts) {
    count(entry.date)
    recordLoad(entry.date, loadFor(entry.items.map(item => ({ exercise: item.exercise, sets: item.sets.length }))))
    for (const item of entry.items) recordChoice(item.exercise.id, entry.date)
  }
  const preset = exercises.get('pushup-choice')
  const seedPush = program.manualChoices ? active.filter(item => item.family === 'pushup')[0] : preset
  if (legacyStarter && seedPush && !history.some(item => item.date === '2026-12-02') && !drafts.some(item => item.date === '2026-12-02')) {
    plans.set('2026-12-02', { date: '2026-12-02', status: 'planned', items: [prescription(seedPush, program)] })
  }
  if (legacyStarter) plans.set('2026-12-03', { date: '2026-12-03', status: 'recovery', items: [], note: 'День восстановления по исходному плану.' })
  for (const [date, plan] of Object.entries(overrides)) plans.set(date, plan)

  const occupied = new Set([...history, ...drafts].map(item => item.date))
  const distance = Math.ceil(program.recoveryHours / 24)
  function conflict(date: string, load: Load) {
    for (let offset = 1 - distance; offset < distance; offset++) {
      if (!offset) continue
      const previous = fixed.get(addDays(date, offset))
      if (previous && overlaps(load, previous)) return true
    }
    return false
  }
  for (const [date, plan] of plans) {
    if (plan.status !== 'planned' || occupied.has(date)) continue
    count(date)
    const load = planLoad(plan, exercises)
    if (date >= start) {
      if (conflict(date, load)) warnings.add('В ручном расписании есть пересекающиеся нагрузки без полного интервала восстановления.')
      if (overrides[date] && (plan.items.reduce((seconds, item) => seconds + estimate(item), 0) > program.minutes * 60 ||
        plan.items.some(item => {
          const exercise = exercises.get(item.exerciseId)
          return exercise && (!hasEquipment(exercise) || (exercise.metric === 'weight' && !program.weights.includes(item.weight)))
        }))) warnings.add('Некоторые ручные тренировки требуют другого оборудования, веса или больше времени.')
    }
    recordLoad(date, load)
    for (const item of plan.items) recordChoice(item.exerciseId, date)
  }
  const lastScheduled = new Map(recent)
  const orientation = active.length ? program.perWeek : 0
  for (let date = first; date <= until; date = addDays(date, 1)) {
    if (occupied.has(date)) continue
    const explicit = plans.get(date)
    if (explicit) {
      if (date >= start && explicit.status === 'planned') for (const item of explicit.items) lastScheduled.set(item.exerciseId, date)
      continue
    }
    if (date < start || (legacyStarter && date < '2026-12-04')) continue

    const week = monday(date)
    const weekCount = weekCounts.get(week) ?? 0
    const allowed = program.days.includes(weekday(date))
    if (!allowed || weekCount >= orientation) continue
    const daysLeft = program.days.filter(day => day >= weekday(date)).length
    const spacing = orientation ? Math.floor(7 / orientation) : 0
    const previous = Array.from({ length: Math.max(0, spacing - 1) }, (_, index) => addDays(date, -(index + 1)))
    if (daysLeft > orientation - weekCount && previous.some(day => counted.has(day))) continue

    const candidates = [...active].sort((a, b) => (lastScheduled.get(a.id) ?? '').localeCompare(lastScheduled.get(b.id) ?? ''))
    const chosen: Prescription[] = []
    const families = new Set<string>()
    let elapsed = 0
    let accumulated: Load = new Map()
    for (const exercise of candidates) {
      const item = prescription(exercise, program)
      const added = estimate(item)
      const load = loadFor([{ exercise, sets: item.sets }])
      if (families.has(exercise.family) || elapsed + added > program.minutes * 60 || overlaps(accumulated, load)) continue
      const combined = new Map(accumulated)
      for (const [muscle, value] of load) combined.set(muscle, (combined.get(muscle) ?? 0) + value)
      if (conflict(date, combined)) continue
      chosen.push(item)
      families.add(exercise.family)
      elapsed += added
      accumulated = combined
      // When the available exercises are few and the frequency is high, split work across days.
      if (active.length <= 2 && orientation * distance > 7) break
    }
    if (!chosen.length) continue
    for (const item of chosen) lastScheduled.set(item.exerciseId, date)
    recordLoad(date, accumulated)
    count(date)
    plans.set(date, { date, status: 'planned', items: chosen })
  }
  if (orientation && (program.days.length < orientation || Array.from({ length: Math.max(0, Math.min(4, Math.floor(daysBetween(first, until) / 7) - 1)) }, (_, i) => addDays(first, (i + 1) * 7))
    .some(week => (weekCounts.get(week) ?? 0) < orientation))) {
    warnings.add('Часть недель содержит меньше тренировок, чем задано. Добавьте доступные дни, снизьте частоту или сократите объём подходов.')
  }
  return { plans, warnings: [...warnings] }
}
