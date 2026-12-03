import { describe, expect, it } from 'vitest'
import { defaultPreferences, type Plan } from '../supabase/functions/_shared/rhythm/model.ts'
import { initialHistory, unpack } from '../supabase/functions/_shared/rhythm/records.ts'
import { dueReminders } from '../supabase/functions/rhythm-push/reminders.ts'

const today = '2026-12-08'
const tomorrow = '2026-12-09'
const plan = (date: string, exerciseId: string): Plan => ({
  date, status: 'planned', items: [{ exerciseId, weight: 8, reps: 12, sets: 3, seconds: 0, rest: 75 }],
})
const user = () => {
  const profile = unpack([], true)
  return { ...profile, program: { ...profile.program, selected: [] },
    plans: { [today]: plan(today, 'pushup-wide'), [tomorrow]: plan(tomorrow, 'curl') } }
}

describe('Серверные напоминания', () => {
  it('новый облачный профиль не наследует расписание или включённые напоминания', () => {
    expect(dueReminders(unpack([]), new Date('2026-12-02T01:00:00Z'))).toEqual([])
    expect(dueReminders(unpack([], true), new Date('2026-12-02T01:00:00Z'))).toHaveLength(1)
  })
  it('в 09:00 Иркутска называет разновидность из плана на сегодня', () => {
    expect(dueReminders(user(), new Date('2026-12-08T01:00:00Z'))).toEqual([
      { kind: 'morning', date: today, body: 'Сегодня тренировка: отжимания с широкой постановкой рук' },
    ])
  })

  it('в 21:00 Иркутска использует подходы и повторы из плана на завтра', () => {
    expect(dueReminders(user(), new Date('2026-12-08T13:00:00Z'))).toEqual([
      { kind: 'evening', date: tomorrow, body: 'Завтра тренировка: бицепс. 3 подхода по 12 повторений' },
    ])
  })

  it('учитывает своё время, независимые переключатели и задержку запуска cron', () => {
    const profile = { ...user(), preferences: { ...defaultPreferences,
      morning: { enabled: false, time: '09:00' }, evening: { enabled: true, time: '17:15' } } }
    expect(dueReminders(profile, new Date('2026-12-08T01:00:00Z'))).toEqual([])
    expect(dueReminders(profile, new Date('2026-12-08T09:14:59Z'))).toEqual([])
    expect(dueReminders(profile, new Date('2026-12-08T09:19:59Z')).map(item => item.kind)).toEqual(['evening'])
    expect(dueReminders(profile, new Date('2026-12-08T09:20:00Z'))).toEqual([])
  })

  it('пропускает восстановление, отменённый день и пустой план', () => {
    const profile = user()
    const now = new Date('2026-12-08T01:00:00Z')
    expect(dueReminders({ ...profile, plans: {} }, now)).toEqual([])
    for (const status of ['skipped', 'recovery'] as const) {
      expect(dueReminders({ ...profile, plans: { [today]: { ...profile.plans[today], status } } }, now)).toEqual([])
    }
    expect(dueReminders({ ...profile, plans: { [today]: { ...profile.plans[today], items: [] } } }, now)).toEqual([])
  })

  it('пропускает завершённую, частично выполненную и уже начатую тренировку', () => {
    const profile = user()
    const now = new Date('2026-12-08T01:00:00Z')
    for (const status of ['complete', 'partial'] as const) {
      expect(dueReminders({ ...profile, history: [{ ...initialHistory, date: today, status }] }, now)).toEqual([])
    }
    expect(dueReminders({ ...profile, drafts: [{ ...initialHistory, date: today }] }, now)).toEqual([])
  })

  it('не переносит окно отправки на следующую иркутскую дату', () => {
    const profile = { ...user(), preferences: { ...defaultPreferences, evening: { enabled: true, time: '23:59' } } }
    expect(dueReminders(profile, new Date('2026-12-08T15:59:59Z')).map(item => item.date)).toEqual([tomorrow])
    expect(dueReminders(profile, new Date('2026-12-08T16:00:00Z'))).toEqual([])
  })
})
