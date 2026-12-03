import { exerciseMap } from '../_shared/rhythm/catalog.ts'
import { addDays, todayAt, ZONE } from '../_shared/rhythm/model.ts'
import { buildSchedule } from '../_shared/rhythm/planner.ts'
import type { unpack } from '../_shared/rhythm/records.ts'

const clock = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

function plural(value: number, forms: [string, string, string]) {
  const end = value % 10, last = value % 100
  return forms[last >= 11 && last <= 14 ? 2 : end === 1 ? 0 : end >= 2 && end <= 4 ? 1 : 2]
}

export function dueReminders(user: ReturnType<typeof unpack>, now: Date) {
  const today = todayAt(now)
  const tomorrow = addDays(today, 1)
  const recentTimes = new Set<string>()
  for (let offset = 0; offset < 5; offset++) {
    const candidate = new Date(now.getTime() - 60_000 * offset)
    if (todayAt(candidate) === today) recentTimes.add(clock.format(candidate))
  }
  const kinds = (['morning', 'evening'] as const).filter(kind => {
    const reminder = user.preferences[kind]
    return reminder.enabled && recentTimes.has(reminder.time)
  })
  if (!kinds.length) return []

  const exercises = exerciseMap(user.exercises)
  const { plans } = buildSchedule(user.program, exercises, user.plans, user.history, user.drafts, today, tomorrow, user.legacyStarter)
  return kinds.flatMap(kind => {
    const date = kind === 'morning' ? today : tomorrow
    const plan = plans.get(date)
    if (plan?.status !== 'planned' || !plan.items.length || user.history.some(run => run.date === date) || user.drafts.some(draft => draft.date === date)) return []
    const [first] = plan.items
    const names = plan.items.map(target => target.exerciseId === 'curl' && kind === 'evening' ? 'бицепс' :
      exercises.get(target.exerciseId)?.name.toLocaleLowerCase('ru') ?? '').filter(Boolean)
    if (!names.length) return []
    const isTimed = exercises.get(first.exerciseId)?.metric === 'time'
    const target = isTimed ? first.seconds + ' ' + plural(first.seconds, ['секунде', 'секунды', 'секунд']) :
      first.reps + ' ' + plural(first.reps, ['повторению', 'повторения', 'повторений'])
    const suffix = kind === 'evening' && plan.items.length === 1 ? '. ' + first.sets + ' ' + plural(first.sets, ['подход', 'подхода', 'подходов']) + ' по ' + target : ''
    const body = ((kind === 'morning' ? 'Сегодня тренировка: ' : 'Завтра тренировка: ') + names.join(', ') + suffix).slice(0, 240)
    return [{ kind, date, body }]
  })
}
