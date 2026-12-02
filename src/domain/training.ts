import { EFFORT, numberFmt, newId, type Effort, type Exercise, type History, type Plan, type Program, type Session, type WorkoutSet } from '../../supabase/functions/_shared/rhythm/model.ts'
import { prescription } from '../../supabase/functions/_shared/rhythm/planner.ts'

export function makeSet(target: WorkoutSet['planned']): WorkoutSet {
  return { id: newId(), planned: { ...target }, actual: { weight: target.weight, reps: target.reps, seconds: target.seconds },
    done: false, restActual: null, effort: '', quality: true, comment: '' }
}
export function startSession(plan: Plan, exercises: Map<string, Exercise>, now = Date.now()): Session {
  return {
    id: newId(), date: plan.date, startedAt: now, pausedMs: 0, effort: '', pain: false, reserve: null, comment: '',
    items: plan.items.flatMap(target => {
      const exercise = exercises.get(target.exerciseId)
      return exercise ? [{ exercise, sets: Array.from({ length: target.sets }, () => makeSet({
        weight: target.weight, reps: target.reps, seconds: target.seconds, rest: target.rest,
      })) }] : []
    }),
  }
}
export function completeSession(session: Session, now = Date.now()): History {
  const stop = session.pausedAt ?? now
  const normalized = settleRest(session, stop)
  const sets = session.items.flatMap(item => item.sets)
  return { ...normalized, endedAt: now, pausedAt: undefined,
    pausedMs: accumulatedPause(session, now),
    status: sets.length > 0 && sets.every(set => set.done) ? 'complete' : 'partial' }
}
const accumulatedPause = (session: Session, now: number) => Math.max(0, session.pausedMs) + Math.max(0, now - (session.pausedAt ?? now))
export const timeLeft = (session: Session, now = Date.now()) => Math.max(0,
  Math.min(session.restDuration ?? Infinity, session.restRemaining ?? (session.restUntil ?? 0) - now))
export function settleRest(session: Session, now: number): Session {
  if (!session.restSetId) return session
  const restActual = Math.round(Math.max(0, (session.restDuration ?? 0) - timeLeft(session, now)) / 1000)
  return { ...session, restUntil: undefined, restRemaining: undefined, restStartedAt: undefined, restDuration: undefined, restSetId: undefined,
    items: session.items.map(item => ({ ...item, sets: item.sets.map(set => set.id === session.restSetId ? { ...set, restActual } : set) })) }
}
export function togglePause(session: Session, now = Date.now()): Session {
  if (session.pausedAt !== undefined) {
    const left = timeLeft(session, now)
    return { ...session, pausedAt: undefined, pausedMs: accumulatedPause(session, now),
      restRemaining: undefined, restUntil: left ? now + left : undefined }
  }
  return { ...session, pausedAt: now, restRemaining: timeLeft(session, now), restUntil: undefined }
}
export function beginRest(session: Session, set: WorkoutSet, now = Date.now()) {
  const clean = settleRest(session, now)
  if (!set.planned.rest) return clean
  const restDuration = set.planned.rest * 1000
  return { ...clean, restUntil: now + restDuration, restStartedAt: now, restDuration, restSetId: set.id }
}
export const volume = (exercise: Exercise, set: WorkoutSet) =>
  set.done && exercise.metric === 'weight' ? set.actual.weight * set.actual.reps * exercise.multiplier : 0
export const elapsed = (session: Session, now: number) => Math.max(0, (session.endedAt ?? session.pausedAt ?? now) - session.startedAt - Math.max(0, session.pausedMs))

interface Recommendation { type: 'rest' | 'reduce' | 'hold' | 'reps' | 'weight' | 'time'; text: string; next?: { weight?: number; reps?: number; seconds?: number } }
const effortRank: Record<Effort, number> = { easy: 0, normal: 1, hard: 2, 'too-hard': 3 }
export function recommend(exercise: Exercise, history: History[], program: Program): Recommendation {
  const relevant = history.filter(run => !run.unconfirmed && run.items.some(item => item.exercise.id === exercise.id))
  if (relevant.slice(0, 3).some(run => run.pain)) return { type: 'rest', text: 'В недавней тренировке отмечена боль. Возьмите дополнительный отдых перед следующей нагрузкой на эту группу.' }
  const samples = relevant.flatMap(run => {
    const item = run.items.find(x => x.exercise.id === exercise.id && x.sets.some(set => set.done))
    return item ? [{ run, sets: item.sets.filter(set => set.done), count: item.sets.length }] : []
  }).slice(0, 3)
  if (samples.length < 2) return { type: 'hold', text: 'Сохраните нагрузку. Для рекомендации нужны результаты минимум двух тренировок этого упражнения.' }
  const current = prescription(exercise, program)
  const reliable = (sample: typeof samples[number]) => sample.sets.length === sample.count && sample.sets.length >= current.sets &&
    sample.sets.every(set => set.quality && (exercise.metric === 'time' ? set.actual.seconds >= current.seconds : set.actual.reps >= current.reps) &&
      (exercise.metric !== 'weight' || set.actual.weight >= current.weight))
  const rank = (sample: typeof samples[number]) => Math.max(sample.run.effort ? effortRank[sample.run.effort] : -1,
    ...sample.sets.map(set => set.effort ? effortRank[set.effort] : -1))
  const weights = [...new Set(program.weights.filter(weight => weight > 0))].sort((a, b) => a - b)
  const latest = samples.slice(0, 2)
  if (latest.every(sample => rank(sample) >= 2 || !reliable(sample))) {
    const lower = weights.filter(weight => weight < current.weight).at(-1)
    if (exercise.metric === 'weight' && lower !== undefined) return { type: 'reduce', text: `Снизьте вес до ${numberFmt(lower)} кг.`, next: { weight: lower } }
    if (exercise.metric === 'time') return current.seconds > 5 ? { type: 'reduce', text: 'Сократите удержание на 5 секунд.', next: { seconds: current.seconds - 5 } }
      : { type: 'rest', text: 'Возьмите дополнительный день восстановления.' }
    return current.reps > 1 ? { type: 'reduce', text: 'Сократите число повторений на одно.', next: { reps: current.reps - 1 } }
      : { type: 'rest', text: 'Возьмите дополнительный день восстановления.' }
  }
  if (latest.every(sample => reliable(sample) && (rank(sample) === 0 || ((sample.run.reserve ?? 0) >= 2 && rank(sample) < 2)))) {
    const next = weights.find(weight => weight > current.weight && weight <= current.weight * 1.25)
    if (exercise.metric === 'weight' && next !== undefined) return { type: 'weight', text: `Попробуйте ${numberFmt(next)} кг.`, next: { weight: next } }
    if (exercise.metric === 'time') return { type: 'time', text: 'Добавьте 5 секунд удержания.', next: { seconds: Math.min(7200, current.seconds + 5) } }
    return { type: 'reps', text: 'Добавьте одно повторение к каждому подходу.', next: { reps: Math.min(999, current.reps + 1) } }
  }
  return { type: 'hold', text: 'Сохраните нагрузку и продолжайте записывать результаты.' }
}
export function historyCsv(history: History[]) {
  const rows: (string | number)[][] = [['Дата', 'Упражнение', 'Разновидность ID', 'Статус', 'Подход', 'Вес план', 'Повторы план', 'Секунды план',
    'Вес факт', 'Повторы факт', 'Секунды факт', 'Отдых план', 'Отдых факт', 'Объём кг', 'Сложность подхода', 'Техника', 'Комментарий подхода',
    'Сложность тренировки', 'Повторы в запасе', 'Боль', 'Комментарий тренировки']]
  for (const run of history) for (const item of run.items) item.sets.forEach((set, index) => {
    const known = !run.unconfirmed && set.done
    rows.push([run.date, item.exercise.name, item.exercise.id, run.unconfirmed ? 'Факт не подтверждён' : set.done ? 'Выполнен' : 'Не выполнен', index + 1,
      set.planned.weight, set.planned.reps, set.planned.seconds, known ? set.actual.weight : '', known ? set.actual.reps : '',
      known ? set.actual.seconds : '', set.planned.rest, run.unconfirmed ? '' : set.restActual ?? '', known ? volume(item.exercise, set) : '',
      set.effort ? EFFORT[set.effort] : '', known ? set.quality ? 'Соблюдена' : 'Нарушена' : '', set.comment,
      run.effort ? EFFORT[run.effort] : '', run.reserve ?? '', run.pain ? 'Да' : '', run.comment])
  })
  const cell = (value: string | number) => {
    const text = typeof value === 'number' ? String(value).replace('.', ',') : (/^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(value) ? "'" + value : value)
    return '"' + text.replaceAll('"', '""') + '"'
  }
  return '\uFEFF' + rows.map(row => row.map(cell).join(';')).join('\r\n')
}
