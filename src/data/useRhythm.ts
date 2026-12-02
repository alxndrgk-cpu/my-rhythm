import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { exerciseMap } from '../../supabase/functions/_shared/rhythm/catalog.ts'
import { addDays, todayAt, type History, type WorkoutItem } from '../../supabase/functions/_shared/rhythm/model.ts'
import { buildSchedule } from '../../supabase/functions/_shared/rhythm/planner.ts'
import { unpack, type Entry, type Mutation } from '../../supabase/functions/_shared/rhythm/records.ts'
import { reconcile, supabase } from './cloud'
import { editLocalRun, mergeLocal, mergeRemote, mutate, readLocal, rememberForecast, type RunEntry, type RunStamp } from './local'

const GUEST = 'guest'
const offlineAccountKey = 'my-rhythm-offline-account'
type Snapshot = Awaited<ReturnType<typeof readLocal>>
const message = (error: unknown) => error instanceof Error ? error.message :
  typeof error === 'object' && error && 'message' in error ? String(error.message) : String(error)

function cachedOfflineAccount() {
  if (!supabase || navigator.onLine) return null
  try {
    const id = localStorage.getItem(offlineAccountKey)
    return id && /^[a-f0-9-]{36}$/i.test(id) ? { id } : null
  } catch { return null }
}
function broadcast(id: string) {
  if (!('BroadcastChannel' in window)) return
  const channel = new BroadcastChannel('my-rhythm-local')
  channel.postMessage(id)
  channel.close()
}

export function useRhythm() {
  const [account, setAccount] = useState<{ id: string; email?: string } | null>(cachedOfflineAccount)
  const [authReady, setAuthReady] = useState(!supabase || !navigator.onLine)
  const [loaded, setLoaded] = useState<Snapshot>()
  const [issue, setIssue] = useState('')
  const [online, setOnline] = useState(navigator.onLine)
  const [today, setToday] = useState(todayAt)
  const [syncStatus, setSyncStatus] = useState('На устройстве')
  const [revision, setRevision] = useState(0)
  const syncing = useRef(new Map<string, { pending: boolean }>())
  const id = account?.id ?? GUEST
  const active = useRef(id)
  active.current = id
  const snapshot = loaded?.id === id ? loaded : undefined
  const entries = snapshot?.entries
  const apply = useCallback((next: Snapshot) => {
    if (active.current === next.id) setLoaded(next)
  }, [])
  const notify = useCallback((value: string) => setIssue(value), [])

  useEffect(() => {
    if (!supabase) return
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      const fallback = event === 'SIGNED_OUT' ? null : cachedOfflineAccount()
      try {
        if (session?.user) localStorage.setItem(offlineAccountKey, session.user.id)
        else if (event === 'SIGNED_OUT' || navigator.onLine) localStorage.removeItem(offlineAccountKey)
      } catch { /* IndexedDB remains available when localStorage is restricted. */ }
      setAccount(session?.user ?? fallback)
      setAuthReady(true)
    })
    return () => data.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    if (!authReady) return
    setSyncStatus(id === GUEST ? 'На устройстве' : 'Ожидает синхронизации')
    readLocal(id).then(apply).catch(error => notify(message(error)))
    let channel: BroadcastChannel | undefined
    if ('BroadcastChannel' in window) {
      channel = new BroadcastChannel('my-rhythm-local')
      channel.onmessage = ({ data }) => {
        if (data === id) readLocal(id).then(apply).catch(error => notify(message(error)))
      }
    }
    return () => channel?.close()
  }, [id, authReady, apply, notify])

  useEffect(() => {
    const update = () => { setOnline(navigator.onLine); setToday(todayAt()) }
    const timer = window.setInterval(update, 20_000)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    document.addEventListener('visibilitychange', update)
    return () => {
      clearInterval(timer)
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
      document.removeEventListener('visibilitychange', update)
    }
  }, [])

  const sync = useCallback(async () => {
    if (id === GUEST || active.current !== id || !navigator.onLine) return
    const inFlight = syncing.current.get(id)
    if (inFlight) { inFlight.pending = true; return }
    const state = { pending: false }
    syncing.current.set(id, state)
    try {
      do {
        state.pending = false
        setSyncStatus('Синхронизация…')
        const current = await readLocal(id)
        const remote = await reconcile(id, current.entries)
        const result = await mergeRemote(id, remote)
        apply(result)
        const previous = new Map(current.entries.map(entry => [entry.key, entry]))
        if (result.entries.some(entry => {
          const old = previous.get(entry.key)
          return !old || old.version !== entry.version || old.writer !== entry.writer
        })) broadcast(id)
        if (active.current === id) setSyncStatus('Синхронизировано')
      } while (state.pending && active.current === id && navigator.onLine)
    } catch (error) {
      if (active.current === id) setSyncStatus('Синхронизация прервана · ' + message(error))
    } finally {
      syncing.current.delete(id)
    }
  }, [id, apply])

  useEffect(() => {
    if (!account || !online) return
    const timer = window.setTimeout(sync, 450)
    const poll = window.setInterval(sync, 30_000)
    return () => { clearTimeout(timer); clearInterval(poll) }
  }, [sync, account?.id, online, revision])

  const commit = async (write: () => Promise<Snapshot>) => {
    try {
      const next = await write()
      apply(next)
      broadcast(id)
      setRevision(value => value + 1)
      return true
    } catch (error) { notify(message(error)); return false }
  }
  const save = (changes: Mutation[]) => commit(() => mutate(id, changes))
  const editRun = (original: History, items: WorkoutItem[], expected?: RunStamp) => commit(() => editLocalRun(id, original, items, expected))
  const importEntries = async (list: Entry[], archives?: RunEntry[]) => {
    const result = await mergeLocal(id, list, archives)
    apply(result)
    broadcast(id)
    setRevision(value => value + 1)
  }
  const data = useMemo(() => unpack(entries ?? []), [entries])
  const exercises = useMemo(() => exerciseMap(data.exercises), [data])
  const schedule = useMemo(() => buildSchedule(data.program, exercises, data.plans, data.history, data.drafts, today, addDays(today, 75)), [data, exercises, today])
  const fingerprint = JSON.stringify([...schedule.plans.values()].filter(plan => plan.status === 'planned' && plan.date >= today))
  const ready = !!entries && authReady
  useEffect(() => {
    if (!ready) return
    rememberForecast(id, today, JSON.parse(fingerprint)).then(result => {
      if (result.entries.length !== entries?.length) {
        apply(result)
        setRevision(current => current + 1)
      }
    }).catch(error => notify(message(error)))
  }, [ready, today, id, fingerprint, apply, notify])
  return { ...data, exercises, entries: entries ?? [], archivedRuns: snapshot?.archivedRuns ?? [], schedule, ready, today, account, online, syncStatus, issue, notify, save, editRun, importEntries, sync }
}
export type Rhythm = ReturnType<typeof useRhythm>
