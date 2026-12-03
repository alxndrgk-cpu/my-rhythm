import { defaultPreferences, defaultProgram, emptyProgram, privatePreferences, type Exercise, type History, type Plan, type Preferences, type Program, type Session } from './model.ts'
import { catalog } from './catalog.ts'

export interface RecordValue { program: Program; preferences: Preferences; exercise: Exercise; plan: Plan; draft: Session; run: History }
export type Kind = keyof RecordValue
export type Entry = { [K in Kind]: { key: string; kind: K; version: number; writer: string; value: RecordValue[K] | null } }[Kind]
export type Mutation<K extends Kind = Kind> = { kind: K; id: string; value: RecordValue[K] | null }
export const entryKey = (kind: Kind, id: string) => kind + ':' + id
export const initialHistory: History = {
  id: 'initial-2026-12-01', date: '2026-12-01', startedAt: 0, endedAt: 0, pausedMs: 0, status: 'complete',
  unconfirmed: true, pain: false, effort: '', reserve: null, comment: '',
  items: [{ exercise: catalog[0], sets: Array.from({ length: 3 }, (_, index) => ({
    id: 'initial-' + index, planned: { weight: 8, reps: 12, seconds: 0, rest: 75 },
    actual: { weight: 0, reps: 0, seconds: 0 }, done: false, restActual: null, effort: '', quality: true, comment: '',
  })) }],
}

export function isNewer(a: Entry, b?: Entry) {
  if (!b) return true
  if (b.kind === 'run') {
    if (a.kind !== 'run' || !a.value || !b.value || !a.value.editRevision || !sameWorkout(a.value, b.value)) return false
    if (a.value.editRevision !== b.value.editRevision) return a.value.editRevision > (b.value.editRevision ?? 0)
  }
  if (a.kind === 'draft' && b.kind === 'draft' && (a.value === null) !== (b.value === null)) return a.value === null
  return a.version > b.version || (a.version === b.version && a.writer > b.writer)
}
export function sameWorkout(a: History, b: History) {
  return a.id === b.id && a.date === b.date && (a.startedAt || 0) === (b.startedAt || 0) &&
    (a.endedAt || 0) === (b.endedAt || 0) && a.pausedMs === b.pausedMs
}
export function mergeEntries(base: Entry[], incoming: Entry[]) {
  const result = new Map(base.map(entry => [entry.key, entry]))
  for (const entry of incoming) if (isNewer(entry, result.get(entry.key))) result.set(entry.key, entry)
  return [...result.values()]
}
export function unpack(entries: Entry[], legacyStarter = false) {
  let program = legacyStarter ? defaultProgram : emptyProgram
  let preferences = legacyStarter ? defaultPreferences : privatePreferences
  const exercises: Exercise[] = []
  const history = new Map<string, History>(legacyStarter ? [[initialHistory.id, initialHistory]] : [])
  const plans: Record<string, Plan> = {}
  const drafts: Session[] = []
  for (const entry of entries) {
    if (!entry.value) continue
    switch (entry.kind) {
      case 'program': program = entry.value; break
      case 'preferences': preferences = entry.value; break
      case 'exercise': exercises.push(entry.value); break
      case 'run':
        if (legacyStarter || entry.value.id !== initialHistory.id || !entry.value.unconfirmed) history.set(entry.value.id, entry.value)
        break
      case 'plan': plans[entry.value.date] = entry.value; break
      case 'draft': drafts.push(entry.value); break
    }
  }
  const runs = [...history.values()]
  const confirmedInitial = runs.some(run => run.date === initialHistory.date && !run.unconfirmed)
  return { program, preferences, exercises, plans, legacyStarter, drafts: drafts.filter(draft => !history.has(draft.id)), history: runs.filter(run => !confirmedInitial || !run.unconfirmed)
    .sort((a,b) => b.date.localeCompare(a.date) || b.endedAt - a.endedAt) }
}
