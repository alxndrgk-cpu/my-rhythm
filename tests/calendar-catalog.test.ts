import { describe, expect, it } from 'vitest'
import { catalog, matchesCatalogGroup } from '../supabase/functions/_shared/rhythm/catalog.ts'
import { workoutDayStatus } from '../supabase/functions/_shared/rhythm/model.ts'

describe('Статусы календаря и группы каталога', () => {
  it('различает черновик автоматической тренировки, восстановление и закрытый результат', () => {
    expect(workoutDayStatus([], undefined, true)).toBe('planned')
    expect(workoutDayStatus([])).toBe('recovery')
    expect(workoutDayStatus([], { status: 'skipped' })).toBe('skipped')
    expect(workoutDayStatus([{ status: 'partial' }], undefined, true)).toBe('partial')
    expect(workoutDayStatus([{ status: 'partial' }, { status: 'complete' }], { status: 'planned' })).toBe('complete')
  })
  it('показывает упражнения на трицепс вместе с грудью и не смешивает другие группы', () => {
    const results = catalog.filter(item => matchesCatalogGroup(item, 'Грудь'))
    expect(results).toHaveLength(7)
    expect(results.map(item => item.id)).toContain('triceps')
    expect(results.map(item => item.id)).not.toContain('curl')
    expect(matchesCatalogGroup({ ...catalog.find(item => item.id === 'triceps')!, custom: true }, 'Грудь')).toBe(true)
  })
})
