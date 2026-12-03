import { z } from 'zod'
import { EQUIPMENT, MUSCLES, dateMs } from '../../supabase/functions/_shared/rhythm/model.ts'
import { entryKey, type Entry, type Kind } from '../../supabase/functions/_shared/rhythm/records.ts'
import type { RunEntry } from './local'

const num = (max: number) => z.number().min(0).max(max)
const int = (max: number) => num(max).int()
const str = z.string().max(4000)
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/)
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => Number.isFinite(dateMs(value)) && new Date(dateMs(value)).toISOString().slice(0, 10) === value)
const effort = z.enum(['easy', 'normal', 'hard', 'too-hard', ''])
const metric = z.enum(['weight','reps','time'])
const muscle = z.enum(MUSCLES)
const gear = z.enum(EQUIPMENT)
const targets = z.object({ weight: num(1000), reps: int(999), seconds: int(7200), rest: int(3600) })
const presc = targets.extend({ exerciseId: id, sets: z.number().int().min(1).max(40) })
const exercise = z.object({ id, name: z.string().trim().min(1).max(150), group: muscle, primary: z.array(muscle).min(1).max(7),
  secondary: z.array(muscle).max(7), equipment: z.array(gear).min(1).max(4), difficulty: z.enum(['Начальный', 'Средний', 'Высокий']),
  metric, multiplier: z.number().int().min(1).max(2), family: id, technique: str, recovery: str, custom: z.boolean().optional() })
const set = z.object({ id, planned: targets, actual: targets.omit({rest:true}), restActual: int(3600).nullable(),
  done: z.boolean(), reported: z.boolean().optional(), effort, quality: z.boolean(), comment: str })
const epoch = int(8_640_000_000_000_000)
const session = z.object({ id, date, startedAt: epoch, endedAt: epoch.optional(), pausedAt: epoch.optional(),
  pausedMs: z.number().int().min(-8_640_000_000_000_000).max(8_640_000_000_000_000).transform(value => Math.max(0, value)),
  restUntil: epoch.optional(), restRemaining: epoch.optional(), restStartedAt: epoch.optional(), restDuration: epoch.optional(), restSetId: id.optional(),
  items: z.array(z.object({ exercise, sets: z.array(set).max(40), plannedSets: int(40).optional() })).max(100), effort, reserve: int(99).nullable(), pain: z.boolean(), comment: str })
const reminder = z.object({ enabled: z.boolean(), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) })
const valueSchemas = {
  program: z.object({ selected: z.array(id).max(300), days: z.array(int(6)).max(7), perWeek: z.number().int().min(1).max(7),
    minutes: z.number().int().min(5).max(180), recoveryHours: z.number().min(0).max(168), weights: z.array(num(1000)).max(200),
    equipment: z.array(gear).max(4), targets: z.record(id, presc), manualChoices: z.boolean(), setupPending: z.boolean().optional() }),
  preferences: z.object({ theme: z.enum(['dark','light','system']), morning: reminder, evening: reminder }),
  exercise,
  plan: z.object({ date, status: z.enum(['planned','skipped','recovery']), items: z.array(presc).max(100), note: str.optional() }),
  draft: session,
  run: session.extend({ startedAt: epoch.default(0), endedAt: epoch.default(0), status: z.enum(['complete','partial']),
    unconfirmed: z.boolean().optional(), editRevision: z.number().int().min(1).max(999_999_999).optional() }),
}
const keys = Object.keys(valueSchemas) as [Kind, ...Kind[]]
const envelope = z.object({ key: z.string().max(125), version: epoch.max(Number.MAX_SAFE_INTEGER - 100_000), writer: z.uuid(), kind: z.enum(keys), value: z.unknown() })
export const parseEntry = (data: unknown): Entry => {
  const entry = envelope.parse(data)
  const parsed = valueSchemas[entry.kind].nullable().parse(entry.value)
  if (entry.kind === 'run' && (!parsed || ('unconfirmed' in parsed && parsed.unconfirmed))) throw new Error('Импортируются только подтверждённые записи истории.')
  const keyId = !parsed ? entry.key.slice(entry.kind.length + 1) : 'id' in parsed ? parsed.id : 'date' in parsed ? parsed.date : 'main'
  if (!id.safeParse(keyId).success || entryKey(entry.kind, keyId) !== entry.key) throw new Error('Ключ записи не совпадает с её содержимым.')
  return { ...entry, value: parsed } as Entry
}
export function importBackup(raw: string) {
  const data = z.object({ app: z.literal('my-rhythm'), format: z.literal(1), entries: z.array(z.unknown()).max(20_000),
    archivedRuns: z.array(z.unknown()).max(20_000).optional() }).parse(JSON.parse(raw))
  const archivedRuns: RunEntry[] = (data.archivedRuns ?? []).map(item => {
    const entry = parseEntry(item)
    if (entry.kind !== 'run') throw new Error('Архив может содержать только завершённые тренировки.')
    return entry
  })
  return { entries: data.entries.map(parseEntry), archivedRuns }
}
export function exportBackup(entries: Entry[], archivedRuns: RunEntry[] = []) {
  return JSON.stringify({ app: 'my-rhythm', format: 1, exportedAt: new Date().toISOString(), entries,
    archivedRuns: archivedRuns.length ? archivedRuns : undefined }, null, 2)
}
export function download(contents: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([contents], { type }))
  const link = Object.assign(document.createElement('a'), { href: url, download: name })
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1500)
}
