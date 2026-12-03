import { describe, expect, it } from 'vitest'
import { exerciseMap } from '../supabase/functions/_shared/rhythm/catalog.ts'
import { defaultProgram, emptyProgram, todayAt, type Plan, type Program } from '../supabase/functions/_shared/rhythm/model.ts'
import { buildSchedule, prescription } from '../supabase/functions/_shared/rhythm/planner.ts'
import { initialHistory } from '../supabase/functions/_shared/rhythm/records.ts'

const catalog = exerciseMap([])
const changes = (program: Partial<Program>, from = '2026-12-07', until = '2027-02-28', overrides: Record<string, Plan> = {}) =>
  buildSchedule({ ...defaultProgram, ...program }, catalog, overrides, [initialHistory], [], from, until, true)
const planned = (result: ReturnType<typeof changes>, since = '2026-12-07') =>
  [...result.plans.values()].filter(item => item.status === 'planned' && item.date >= since)

describe('Генерация расписания', () => {
  it('создаёт личный график только после настройки, независимо от исходных дат', () => {
    const pending = { ...emptyProgram, selected: ['squat'] }
    const personal = (program: Program) => buildSchedule(program, catalog, {}, [], [], '2026-12-02', '2026-12-09')
    expect(personal(pending).plans.size).toBe(0)
    expect(personal({ ...pending, setupPending: false }).plans.get('2026-12-02')?.items[0]?.exerciseId).toBe('squat')
    expect([...personal({ ...pending, setupPending: false }).plans.values()].every(item => item.items.every(target => target.exerciseId === 'squat'))).toBe(true)
  })
  it('учитывает предыдущую дату и полночь в Иркутске', () => {
    expect(todayAt(new Date('2026-12-01T15:59:59Z'))).toBe('2026-12-01')
    expect(todayAt(new Date('2026-12-01T16:00:00Z'))).toBe('2026-12-02')
  })
  it('сохраняет исходные даты и оставляет выбор отжиманий пользователю', () => {
    const output = changes({}, '2026-12-02')
    expect(output.plans.has(initialHistory.date)).toBe(false)
    expect(output.plans.get('2026-12-02')?.items[0].exerciseId).toBe('pushup-choice')
    expect(output.plans.get('2026-12-03')?.status).toBe('recovery')
    expect(prescription(catalog.get('curl')!, defaultProgram)).toMatchObject({ weight: 8, reps: 12, sets: 3 })
    expect(planned(output).filter(plan => plan.date <= '2026-12-13')).toHaveLength(4)
  })
  it('чередует выбранные отжимания и поддерживает интервалы через границу месяца', () => {
    const program = { selected: ['pushup-wide', 'pushup-narrow'], manualChoices: true }
    const variants = planned(changes(program)).map(plan => [plan.date, plan.items.map(item => item.exerciseId)] as const)
    expect(variants.length).toBeGreaterThan(15)
    for (let i = 1; i < variants.length; i++) {
      expect(Date.parse(variants[i][0]) - Date.parse(variants[i - 1][0])).toBeGreaterThanOrEqual(48 * 3_600_000)
      expect(variants[i][1]).toHaveLength(1)
      expect(variants[i][1][0]).not.toBe(variants[i - 1][1][0])
    }
  })
  it('учитывает бицепс как вспомогательную группу у тяг', () => {
    const result = changes({ selected: ['row-single', 'curl'], manualChoices: true, perWeek: 7 })
    const dates = planned(result).map(plan => plan.date)
    expect(dates.length).toBeGreaterThan(20)
    for (let i = 1; i < dates.length; i++) expect(Date.parse(dates[i]) - Date.parse(dates[i - 1])).toBeGreaterThanOrEqual(48 * 3_600_000)
    expect(result.warnings.some(entry => entry.includes('меньше тренировок'))).toBe(true)
  })
  it('объединяет совместимые упражнения при достаточном времени', () => {
    const program = { selected: ['curl', 'squat'], perWeek: 3 }
    expect(planned(changes(program))[0].items.map(item => item.exerciseId).sort()).toEqual(['curl', 'squat'])
    expect(planned(changes({ ...program, minutes: 6 }))[0].items).toHaveLength(1)
  })
  it('фильтрует недоступное оборудование и сохраняет ручное расписание', () => {
    const manual: Plan = { date: '2026-12-07', status: 'skipped', items: [prescription(catalog.get('curl')!, defaultProgram)] }
    const result = changes({ selected: ['curl', 'pullup', 'squat'], equipment: ['Без оборудования'], weights: [], days: [0, 2] },
      '2026-12-07', '2027-02-28', { [manual.date]: manual })
    expect(result.plans.get(manual.date)).toEqual(manual)
    expect(planned(result).every(plan => plan.items.every(item => item.exerciseId === 'squat'))).toBe(true)
    expect(result.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/оборудования/)]))
  })
})
