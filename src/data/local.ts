import { entryKey, initialHistory, isNewer, mergeEntries, type Entry, type Mutation } from '../../supabase/functions/_shared/rhythm/records.ts'
import { newId, type History, type Plan, type WorkoutItem } from '../../supabase/functions/_shared/rhythm/model.ts'
import { reviseHistory } from '../domain/training'

export type RunEntry = Extract<Entry, { kind: 'run' }>
interface Snapshot { id: string; entries: Entry[]; writer: string; forecast: Plan[]; archivedRuns?: RunEntry[]; cloudLoaded?: true }
let opening: Promise<IDBDatabase> | undefined
function database() {
  if (!opening) opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('my-rhythm', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('profiles', { keyPath: 'id' })
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); opening = undefined }
      resolve(request.result)
    }
    request.onerror = () => { opening = undefined; reject(request.error) }
  })
  return opening
}
export async function profile(id: string, update?: (old: Snapshot) => Snapshot): Promise<Snapshot> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('profiles', update ? 'readwrite' : 'readonly')
    const store = tx.objectStore('profiles')
    const read = store.get(id)
    let result: Snapshot
    read.onsuccess = () => {
      const existing = (read.result ?? { id, entries: [], writer: newId(), forecast: [] }) as Snapshot
      try {
        result = update ? update(existing) : existing
        if (update) store.put(result)
      } catch (error) {
        reject(error)
        tx.abort()
      }
    }
    tx.oncomplete = () => resolve(result)
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Не удалось сохранить изменения в IndexedDB.'))
  })
}
export type RunStamp = Pick<RunEntry, 'version' | 'writer'>
export function editLocalRun(id: string, original: History, items: WorkoutItem[], expected?: RunStamp, legacyStarter = false) {
  return profile(id, old => {
    const key = entryKey('run', original.id)
    const saved = old.entries.find((entry): entry is RunEntry => entry.kind === 'run' && entry.key === key)
    const current = saved?.value ?? (legacyStarter && !expected && original.id === initialHistory.id ? initialHistory : undefined)
    if (!current || saved?.version !== expected?.version || saved?.writer !== expected?.writer ||
      (current.unconfirmed && old.entries.some(entry => entry.kind === 'run' && entry.value?.date === current.date))) {
      throw new Error('Эта тренировка уже изменилась. Закройте редактор и откройте её заново.')
    }
    const entry: RunEntry = { key, kind: 'run', version: Math.max(Date.now(), ...old.entries.map(item => item.version)) + 1,
      writer: old.writer, value: reviseHistory(current, items) }
    return { ...old, entries: mergeEntries(old.entries, [entry]) }
  })
}
export const readLocal = (id: string) => profile(id)
function withEntries(old: Snapshot, entries: Entry[]): Snapshot {
  const previous = old.entries.find(entry => entry.kind === 'program' && entry.value)
  const current = entries.find(entry => entry.kind === 'program' && entry.value)
  const firstSetup = current?.kind === 'program' && current.value?.setupPending === false &&
    (!previous || (previous.kind === 'program' && previous.value?.setupPending === true))
  return { ...old, entries, forecast: firstSetup ? [] : old.forecast }
}
export function mutate(id: string, changes: Mutation[]) {
  return profile(id, old => {
    let version = Math.max(Date.now(), ...old.entries.map(x => x.version)) + 1
    const entries = changes.map(change => ({
      kind: change.kind, key: entryKey(change.kind, change.id), version: version++, writer: old.writer, value: change.value,
    } as Entry))
    return withEntries(old, mergeEntries(old.entries, entries))
  })
}
const runIdentity = (entry: RunEntry) => JSON.stringify([entry.key, entry.writer, entry.version])
const mergeArchives = (base: RunEntry[], incoming: RunEntry[]) => [...new Map([...base, ...incoming].map(entry => [runIdentity(entry), entry])).values()]

export const mergeLocal = (id: string, incoming: Entry[], archives: RunEntry[] = []) => profile(id, old => ({
  ...withEntries(old, mergeEntries(old.entries, incoming)), archivedRuns: mergeArchives(old.archivedRuns ?? [], archives),
}))

export function mergeRemote(id: string, incoming: Entry[]) {
  return profile(id, old => {
    const runs = new Map(incoming.flatMap(entry => entry.kind === 'run' ? [[entry.key, entry] as const] : []))
    const displaced: RunEntry[] = []
    const keep = old.entries.filter(entry => {
      const winner = runs.get(entry.key)
      if (entry.kind !== 'run' || !winner || runIdentity(entry) === runIdentity(winner) || isNewer(entry, winner)) return true
      displaced.push(entry)
      return false
    })
    return { ...withEntries(old, mergeEntries(keep, incoming)), cloudLoaded: true, archivedRuns: mergeArchives(old.archivedRuns ?? [], displaced) }
  })
}
export function rememberForecast(id: string, today: string, plans: Plan[]) {
  return profile(id, old => {
    const keys = new Set(old.entries.filter(entry => entry.value && (entry.kind === 'run' || entry.kind === 'draft')).map(entry => (entry.value as {date: string}).date))
    // Preserve a past plan only when this device previously displayed it.
    const archive = old.forecast.filter(plan => plan.date < today && !keys.has(plan.date) &&
      !old.entries.some(entry => entry.key === entryKey('plan', plan.date) && entry.value))
    const version = Math.max(Date.now(), ...old.entries.map(entry => entry.version)) + 1
    const entries: Entry[] = archive.map((plan, index) => ({ key: entryKey('plan', plan.date), kind: 'plan',
      version: version + index, writer: old.writer, value: { ...plan, status: 'skipped', note: 'Запланированная тренировка осталась без записи.' } }))
    return { ...old, forecast: plans.filter(plan => plan.status === 'planned' && plan.date >= today), entries: mergeEntries(old.entries, entries) }
  })
}
