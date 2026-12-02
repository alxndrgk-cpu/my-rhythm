import { describe, expect, it } from 'vitest'
import { exerciseMap } from '../supabase/functions/_shared/rhythm/catalog.ts'
import { defaultProgram, type History, type Plan } from '../supabase/functions/_shared/rhythm/model.ts'
import { prescription } from '../supabase/functions/_shared/rhythm/planner.ts'
import { initialHistory } from '../supabase/functions/_shared/rhythm/records.ts'
import { exportBackup, importBackup } from '../src/data/backup'
import { beginRest, completeSession, elapsed, historyCsv, recommend, reportActual, reviseHistory, settleRest, startSession, timeLeft, togglePause, volume, workoutTiming } from '../src/domain/training'

const catalog = exerciseMap([])
const curl = catalog.get('curl')!
const program = { ...defaultProgram, weights: [7, 8, 9, 11] }
const plan: Plan = { date: '2026-12-02', status: 'planned', items: [prescription(curl, program)] }
function successful(): History {
  const draft = startSession(plan, catalog, 1_000)
  draft.effort = 'easy'
  draft.items[0].sets = draft.items[0].sets.map(set => ({ ...set, done: true }))
  return completeSession(draft, 60_000)
}

describe('Прогрессия и учёт нагрузки', () => {
  it('считает явно введённые 3×12 для узких отжиманий, включая восстановление черновика', () => {
    const pushup = catalog.get('pushup-narrow')!
    const target = prescription(pushup, defaultProgram)
    expect(target).toMatchObject({ reps: 12, sets: 3 })
    expect(prescription(pushup, { ...defaultProgram, targets: { [pushup.id]: { ...target, reps: 8 } } }).reps).toBe(8)
    const draft = startSession({ ...plan, items: [target] }, catalog)
    expect(completeSession(draft).status).toBe('partial')
    draft.items[0].sets = draft.items[0].sets.map(set => reportActual(pushup, set, { ...set.actual, reps: 12 }))
    const [entry] = importBackup(exportBackup([{ kind: 'draft', key: 'draft:' + draft.id, writer: crypto.randomUUID(), version: 1, value: draft }])).entries
    if (entry.kind !== 'draft' || !entry.value) throw Error('Черновик не восстановлен')
    const completed = completeSession(entry.value)
    expect(completed.status).toBe('complete')
    expect(completed.items[0].sets.every(set => set.done && set.actual.reps === 12)).toBe(true)
    expect(completed.restSetId).toBeUndefined()
  })

  it('не считает полностью выполненными серию с недобором повторов или упражнение без подходов', () => {
    const original = successful()
    const [item] = original.items
    const sets = item.sets.map((set, index) => index ? set : { ...set, actual: { ...set.actual, reps: 11 } })
    const short = reviseHistory(original, [{ ...item, sets }])
    expect(short.status).toBe('partial')
    expect(short.items[0].sets[0].done).toBe(true)
    expect(reviseHistory(original, [item, { exercise: catalog.get('pushup-narrow')!, sets: [] }]).status).toBe('partial')
    expect(reviseHistory(original, [{ ...item, sets: item.sets.slice(0, 2) }]).status).toBe('partial')
    expect(reviseHistory(original, [{ ...item, sets: [...item.sets, { ...item.sets[0], done: false }] }]).status).toBe('complete')
  })

  it('показывает реальные отметки Иркутска и сохраняет их при правке', () => {
    const start = Date.parse('2026-12-02T08:33:12.123Z')
    const end = Date.parse('2026-12-02T08:50:12.123Z')
    const original = completeSession(startSession(plan, catalog, start), end)
    const revised = reviseHistory(original, original.items)
    expect(revised).toMatchObject({ id: original.id, startedAt: start, endedAt: end, editRevision: 1 })
    expect(workoutTiming(revised)).toEqual({ start: '16:33', end: '16:50', durationMs: 17 * 60_000 })
    const atMidnight = workoutTiming({ ...revised, endedAt: Date.parse('2026-12-02T16:01:00Z') })
    expect(atMidnight.end).toContain('3 дек.')
    expect(atMidnight.end).toContain('00:01')
    expect(workoutTiming(initialHistory)).toEqual({ start: undefined, end: undefined, durationMs: undefined })
  })

  it('сохраняет корректную паузу при переводе часов назад и читает старую копию', () => {
    const draft = startSession(plan, catalog, 1_000)
    const resting = beginRest(draft, draft.items[0].sets[0], 2_000)
    expect(timeLeft(resting, 1_000)).toBe(75_000)
    const paused = togglePause(resting, 5_000)
    expect(togglePause(paused, 4_500).pausedMs).toBe(0)
    const result = completeSession(paused, 4_500)
    expect(result.pausedMs).toBe(0)
    const restored = importBackup(exportBackup([{ kind: 'run', key: 'run:' + result.id,
      writer: crypto.randomUUID(), version: 1, value: { ...result, pausedMs: -500 } }]))
    expect(restored.entries[0].value).toMatchObject({ pausedMs: 0 })
  })
  it('требует нескольких подтверждённых тренировок и предлагает только доступный вес', () => {
    expect(recommend(curl, [initialHistory, successful()], program).type).toBe('hold')
    const sample = [successful(), successful()]
    expect(recommend(curl, sample, program).next?.weight).toBe(9)
    expect(recommend(curl, sample, { ...program, weights: [8, 11] }).next).toEqual({ reps: 13 })
    expect(program.weights).toEqual([7, 8, 9, 11])
  })
  it('учитывает боль, сложность и технику', () => {
    const sample = [successful(), { ...successful(), pain: true }]
    expect(recommend(curl, sample, program).type).toBe('rest')
    const noisy = [successful(), successful()]
    noisy.forEach(entry => { entry.items[0].sets[0].quality = false; entry.effort = 'hard' })
    expect(recommend(curl, noisy, program).next).toEqual({ weight: 7 })
  })
  it('не объединяет разные разновидности и учитывает множитель одной гантели', () => {
    const run = successful()
    const set = run.items[0].sets[0]
    expect(volume(curl, set)).toBe(192)
    expect(volume(catalog.get('triceps')!, set)).toBe(96)
    expect(recommend(catalog.get('hammer')!, [run, successful()], program).type).toBe('hold')
  })
  it('восстанавливает оставшееся время из срока, учитывает паузу и фиксирует отдых', () => {
    let draft = startSession(plan, catalog, 1_000)
    draft = beginRest(draft, draft.items[0].sets[0], 2_000)
    expect(timeLeft(structuredClone(draft), 32_000)).toBe(45_000)
    draft = togglePause(draft, 32_000)
    expect(timeLeft(structuredClone(draft), 100_000)).toBe(45_000)
    draft = togglePause(draft, 110_000)
    const result = settleRest(draft, 120_000)
    expect(result.items[0].sets[0].restActual).toBe(40)
    expect(timeLeft(result, 130_000)).toBe(0)
    expect(elapsed(result, 120_000)).toBe(41_000)
  })
  it('сохраняет план, дробный факт и пустые фактические поля исходной записи', () => {
    const draft = startSession(plan, catalog)
    draft.items[0].sets[0].actual.weight = 7.5
    draft.items[0].sets[0].done = true
    const run = completeSession(draft)
    expect(run.status).toBe('partial')
    expect(run.items[0].sets[0]).toMatchObject({ planned: { weight: 8 }, actual: { weight: 7.5, reps: 12 } })
    const csv = historyCsv([initialHistory, run])
    expect(csv).toContain('"Факт не подтверждён"')
    expect(csv).toContain('"7,5"')
    expect(csv).toContain('"180"')
  })
})
