import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { exerciseMap } from '../supabase/functions/_shared/rhythm/catalog.ts'
import { defaultPreferences, defaultProgram, newId, type Plan } from '../supabase/functions/_shared/rhythm/model.ts'
import { prescription } from '../supabase/functions/_shared/rhythm/planner.ts'
import { initialHistory, unpack } from '../supabase/functions/_shared/rhythm/records.ts'
import { exportBackup, importBackup } from '../src/data/backup'
import { editLocalRun, mergeLocal, mergeRemote, mutate, readLocal, rememberForecast } from '../src/data/local'
import { completeSession, startSession } from '../src/domain/training'

const catalog = exerciseMap([])
const plan: Plan = { date: '2026-12-02', status: 'planned', items: [prescription(catalog.get('curl')!, defaultProgram)] }

describe('IndexedDB, история и резервная копия', () => {
  it('правит одну строку истории, сохраняет времена и не теряет локальную правку при запоздалой синхронизации', async () => {
    const id = newId()
    const run = completeSession(startSession(plan, catalog, 1000), 2300)
    const { entries } = await mutate(id, [{ kind: 'run', id: run.id, value: run }])
    const stamp = entries[0]
    const items = structuredClone(run.items)
    items[0].sets.forEach(set => { set.done = true })
    await editLocalRun(id, run, items, stamp)
    await mergeRemote(id, entries)
    await mergeLocal(id, importBackup(exportBackup(entries)).entries)
    const result = (await readLocal(id)).entries
    expect(result).toHaveLength(1)
    expect(result[0].value).toMatchObject({ status: 'complete', startedAt: 1000, endedAt: 2300, editRevision: 1 })
    await expect(editLocalRun(id, run, run.items, stamp)).rejects.toThrow('тренировка уже изменилась')
    expect(unpack(importBackup(exportBackup(result)).entries).history.filter(item => item.id === run.id)).toHaveLength(1)
  })

  it('подтверждает начальную запись под прежним идентификатором и без вымышленного времени', async () => {
    const id = newId()
    const items = structuredClone(initialHistory.items)
    items[0].sets[0].done = true
    items[0].sets[0].actual = { weight: 8, reps: 12, seconds: 0 }
    await expect(editLocalRun(id, initialHistory, items)).rejects.toThrow('тренировка уже изменилась')
    await editLocalRun(id, initialHistory, items, undefined, true)
    expect(unpack((await readLocal(id)).entries).history).toEqual([expect.objectContaining({ id: initialHistory.id,
      startedAt: 0, endedAt: 0, status: 'partial', editRevision: 1 })])
  })
  it('сохраняет запись и закрывает черновик атомарно, изолируя профили', async () => {
    const id = newId()
    const draft = startSession(plan, catalog)
    const started = await mutate(id, [{ kind: 'draft', id: draft.id, value: draft }])
    draft.items[0].sets[0].done = true
    draft.items[0].sets[0].actual.weight = 7
    const run = completeSession(draft)
    await mutate(id, [{ kind: 'run', id: run.id, value: run }, { kind: 'draft', id: draft.id, value: null }])
    await mergeLocal(id, started.entries)
    const snapshot = unpack((await readLocal(id)).entries)
    expect(snapshot.drafts).toHaveLength(0)
    expect(snapshot.history.find(item => item.id === run.id)?.items[0].sets[0].actual.weight).toBe(7)
    expect(unpack((await readLocal(newId())).entries).history).toEqual([])
  })
  it('объединяет параллельные изменения, отдельно сохраняя две тренировки', async () => {
    const id = newId()
    const first = completeSession(startSession(plan, catalog))
    const second = completeSession(startSession(plan, catalog))
    await Promise.all([
      mutate(id, [{ kind: 'run', id: first.id, value: first }]),
      mutate(id, [{ kind: 'run', id: second.id, value: second }]),
      mutate(id, [{ kind: 'preferences', id: 'main', value: { ...defaultPreferences, theme: 'light' } }]),
    ])
    const before = (await readLocal(id)).entries
    const saved = before.find(entry => entry.kind === 'run')!
    if (saved.kind !== 'run' || !saved.value) throw new Error('Запись не найдена')
    await mergeLocal(id, [{ ...saved, version: saved.version + 10, value: { ...saved.value, comment: 'Перезапись' } }])
    expect((await readLocal(id)).entries).toEqual(before)
    expect(importBackup(exportBackup(before)).entries).toEqual(JSON.parse(JSON.stringify(before)))
    expect(unpack(before).history).toHaveLength(2)
  })
  it('сохраняет один результат при завершении одного черновика из двух вкладок', async () => {
    const id = newId()
    const draft = startSession(plan, catalog, 1000)
    await mutate(id, [{ kind: 'draft', id: draft.id, value: draft }])
    const first = completeSession({ ...draft, comment: 'Первая запись' }, 2000)
    const repeated = completeSession({ ...draft, comment: 'Повторная запись' }, 2100)
    expect(first.id).toBe(draft.id)
    expect(repeated.id).toBe(first.id)
    await Promise.all([first, repeated].map(run => mutate(id, [{ kind: 'run', id: run.id, value: run }, { kind: 'draft', id: draft.id, value: null }])))
    const snapshot = unpack((await readLocal(id)).entries)
    expect(snapshot.history.filter(run => run.date === draft.date)).toEqual([first])
    expect(snapshot.drafts).toHaveLength(0)
  })
  it('не восстанавливает удалённый черновик из запоздалого автосохранения или импорта', async () => {
    const id = newId()
    const draft = startSession(plan, catalog)
    const saved = await mutate(id, [{ kind: 'draft', id: draft.id, value: draft }])
    await mutate(id, [{ kind: 'draft', id: draft.id, value: null }])
    await mutate(id, [{ kind: 'draft', id: draft.id, value: { ...draft, comment: 'Запоздалое изменение' } }])
    await mergeLocal(id, saved.entries.map(entry => ({ ...entry, version: entry.version + 10_000 })))
    const snapshot = await readLocal(id)
    expect(snapshot.entries.find(entry => entry.kind === 'draft')?.value).toBeNull()
    expect(unpack(snapshot.entries).drafts).toHaveLength(0)
  })
  it('архивирует пропущенный прогноз и исключает исходную запись после ввода факта', async () => {
    const id = newId()
    await rememberForecast(id, '2026-12-02', [plan])
    await rememberForecast(id, '2026-12-03', [])
    let snapshot = unpack((await readLocal(id)).entries)
    expect(snapshot.plans['2026-12-02']?.status).toBe('skipped')
    const confirmed = completeSession(startSession({ ...plan, date: initialHistory.date }, catalog))
    await mutate(id, [{ kind: 'run', id: confirmed.id, value: confirmed }])
    snapshot = unpack((await readLocal(id)).entries)
    expect(snapshot.history.find(run => run.date === initialHistory.date)?.id).toBe(confirmed.id)
    expect(snapshot.history).toHaveLength(1)
  })
  it('выбирает новую версию настройки при импорте старой копии', async () => {
    const id = newId()
    const old = await mutate(id, [{ kind: 'preferences', id: 'main', value: { ...defaultPreferences, theme: 'light' } }])
    await mutate(id, [{ kind: 'preferences', id: 'main', value: { ...defaultPreferences, theme: 'system' } }])
    await mergeLocal(id, importBackup(exportBackup(old.entries)).entries)
    expect(unpack((await readLocal(id)).entries).preferences.theme).toBe('system')
  })
  it('хранит пустой облачный профиль отдельно от чужой истории и настроек', async () => {
    const owner = newId(), newcomer = newId()
    await mutate(owner, [{ kind: 'program', id: 'main', value: defaultProgram },
      { kind: 'preferences', id: 'main', value: { ...defaultPreferences, theme: 'light' } }])
    await mergeRemote(newcomer, [])
    const fresh = await readLocal(newcomer)
    expect(fresh).toMatchObject({ id: newcomer, entries: [], cloudLoaded: true })
    expect(unpack(fresh.entries)).toMatchObject({ history: [], plans: {}, drafts: [],
      program: { setupPending: true, selected: [], targets: {}, weights: [] }, preferences: { theme: 'dark', morning: { enabled: false } } })
    expect(unpack((await readLocal(owner)).entries, true)).toMatchObject({ program: defaultProgram,
      preferences: { theme: 'light' }, history: [initialHistory] })
    const draftPlan = await mutate(newcomer, [{ kind: 'program', id: 'main', value: { ...unpack([]).program, selected: ['squat'] } }])
    expect(unpack(importBackup(exportBackup(draftPlan.entries)).entries).program.setupPending).toBe(true)
    await rememberForecast(newcomer, '2026-12-02', [plan])
    await mutate(newcomer, [{ kind: 'program', id: 'main', value: { ...unpack(draftPlan.entries).program, setupPending: false } }])
    const afterSetup = await rememberForecast(newcomer, '2026-12-03', [])
    expect(afterSetup.entries.some(entry => entry.kind === 'plan')).toBe(false)
  })
})
