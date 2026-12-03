import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { exerciseMap } from '../../supabase/functions/_shared/rhythm/catalog.ts'
import { addDays, todayAt, type History, type WorkoutItem } from '../../supabase/functions/_shared/rhythm/model.ts'
import { buildSchedule } from '../../supabase/functions/_shared/rhythm/planner.ts'
import { unpack, type Entry, type Mutation } from '../../supabase/functions/_shared/rhythm/records.ts'
import { reconcile, supabase } from './cloud'
import { editLocalRun, mergeLocal, mergeRemote, mutate, readLocal, rememberForecast, type RunEntry, type RunStamp } from './local'
import { STARTUP_WAIT_MS, SYNC_WAIT_MS, startupView, withRequestDeadline, type StartupPhase } from './startup'
import { useAccountAccess } from './access'

const GUEST = 'guest'
const offlineAccountKey = 'my-rhythm-offline-account'
const originalProgramKey = (id: string) => 'my-rhythm-original-program:' + id
function cachedOriginalProgram(id: string) {
  try { return localStorage.getItem(originalProgramKey(id)) === '1' } catch { return false }
}
type Snapshot = Awaited<ReturnType<typeof readLocal>>
const message = (error: unknown) => error instanceof Error ? error.message :
  typeof error === 'object' && error && 'message' in error ? String(error.message) : String(error)

function cachedOfflineAccount() {
  if (!supabase) return null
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
  const [storedAccount] = useState(cachedOfflineAccount)
  const [account, setAccount] = useState<{ id: string; email?: string } | null>(() => navigator.onLine ? null : storedAccount)
  const [authReady, setAuthReady] = useState(!supabase || !navigator.onLine)
  const [authUnavailable, setAuthUnavailable] = useState(false)
  const [loaded, setLoaded] = useState<Snapshot>()
  const [issue, setIssue] = useState('')
  const [online, setOnline] = useState(navigator.onLine)
  const [today, setToday] = useState(todayAt)
  const [syncStatus, setSyncStatus] = useState('На устройстве')
  const [revision, setRevision] = useState(0)
  const [cloudState, setCloudState] = useState<{ id: string; phase: 'connect' | 'sync' | 'training' | 'current' | 'unavailable' }>()
  const [launchResult, setLaunchResult] = useState<StartupPhase>()
  const [launchAttempt, setLaunchAttempt] = useState(0)
  const [expired, setExpired] = useState(false)
  const [storageError, setStorageError] = useState(false)
  const authConfirmed = useRef(!supabase)
  const refreshAuth = useRef<() => void>(undefined)
  const syncing = useRef(new Map<string, { pending: boolean }>())
  const id = account?.id ?? GUEST
  const access = useAccountAccess(account?.id, online)
  const legacyStarter = !!account && (access.value?.owner ?? cachedOriginalProgram(id))
  const accessRef = useRef(access)
  accessRef.current = access
  const accessChecked = !access.configured || !!access.value
  const active = useRef(id)
  active.current = id
  const snapshot = loaded?.id === id ? loaded : undefined
  const entries = snapshot?.entries
  const data = useMemo(() => unpack(entries ?? [], legacyStarter), [entries, legacyStarter])
  const apply = useCallback((next: Snapshot) => {
    if (active.current === next.id) setLoaded(next)
  }, [])
  const notify = useCallback((value: string) => setIssue(value), [])

  useEffect(() => {
    if (!account || !access.value) return
    try {
      if (access.value.owner) localStorage.setItem(originalProgramKey(id), '1')
      else localStorage.removeItem(originalProgramKey(id))
    } catch { /* The server verdict remains in effect. */ }
  }, [account, id, access.value])

  useEffect(() => {
    const client = supabase
    if (!client) return
    let disposed = false, checking = false, generation = 0
    const resolve = (user: { id: string; email?: string } | null, unavailable = false) => {
      if (disposed) return
      authConfirmed.current = !unavailable
      try {
        if (user) localStorage.setItem(offlineAccountKey, user.id)
        else if (!unavailable) localStorage.removeItem(offlineAccountKey)
      } catch { /* IndexedDB remains available when localStorage is restricted. */ }
      setAccount(user ?? (unavailable ? cachedOfflineAccount() : null))
      setAuthUnavailable(unavailable)
      setAuthReady(true)
    }
    const refresh = () => {
      if (!navigator.onLine || checking) return
      checking = true
      const request = generation
      // INITIAL_SESSION omits the reason for a missing session. Read it through the SDK.
      void client.auth.getSession().then(({ data, error }) => {
        if (request !== generation) return
        const status = error?.status ?? 0
        const unavailable = (!navigator.onLine && !data.session) || (!!error && (status < 400 || status >= 500 || status === 429))
        resolve(data.session?.user ?? null, unavailable)
      }).catch(() => { if (request === generation) resolve(null, true) }).finally(() => { checking = false })
    }
    const { data } = client.auth.onAuthStateChange((event, session) => {
      if (event === 'INITIAL_SESSION') return
      generation++
      resolve(session?.user ?? null)
    })
    refreshAuth.current = refresh
    refresh()
    const reconnect = () => { if (!authConfirmed.current) refresh() }
    const poll = window.setInterval(reconnect, 30_000)
    window.addEventListener('online', reconnect)
    return () => {
      disposed = true
      refreshAuth.current = undefined
      data.subscription.unsubscribe()
      clearInterval(poll)
      window.removeEventListener('online', reconnect)
    }
  }, [])

  useEffect(() => {
    if (!authReady) return
    let disposed = false
    setIssue('')
    setSyncStatus(id === GUEST ? 'На устройстве' : 'Ожидает синхронизации')
    setStorageError(false)
    readLocal(id).then(next => { if (!disposed) apply(next) }).catch(error => {
      if (!disposed) { setStorageError(true); notify(message(error)) }
    })
    let channel: BroadcastChannel | undefined
    if ('BroadcastChannel' in window) {
      channel = new BroadcastChannel('my-rhythm-local')
      channel.onmessage = ({ data }) => {
        if (data === id) readLocal(id).then(apply).catch(error => notify(message(error)))
      }
    }
    return () => { disposed = true; channel?.close() }
  }, [id, authReady, launchAttempt, apply, notify])

  useEffect(() => {
    if (launchResult) return
    const timer = window.setTimeout(() => {
      setExpired(true)
      if (!authConfirmed.current && navigator.onLine) {
        setAccount(cachedOfflineAccount())
        setAuthUnavailable(true)
        setAuthReady(true)
      }
    }, STARTUP_WAIT_MS)
    return () => clearTimeout(timer)
  }, [launchResult, launchAttempt])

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

  const sync = useCallback(async (): Promise<void> => {
    if (id === GUEST || active.current !== id || !navigator.onLine) return
    if (authUnavailable) { refreshAuth.current?.(); return }
    if (accessRef.current.configured && !accessRef.current.value) { void accessRef.current.update(); return }
    const inFlight = syncing.current.get(id)
    if (inFlight) { inFlight.pending = true; return }
    const state = { pending: false }
    syncing.current.set(id, state)
    try {
      do {
        state.pending = false
        setCloudState({ id, phase: 'connect' })
        setSyncStatus('Синхронизация…')
        const current = await readLocal(id)
        if (active.current !== id) return
        const remote = await withRequestDeadline(SYNC_WAIT_MS, signal => reconcile(id, current.entries, supabase, {
          signal, readOnly: !accessRef.current.writeNow(), onConnected: () => { if (active.current === id && !signal.aborted) setCloudState({ id, phase: 'sync' }) },
        }))
        if (active.current === id) setCloudState({ id, phase: 'training' })
        const result = await mergeRemote(id, remote)
        apply(result)
        const previous = new Map(current.entries.map(entry => [entry.key, entry]))
        if (result.entries.some(entry => {
          const old = previous.get(entry.key)
          return !old || old.version !== entry.version || old.writer !== entry.writer
        })) broadcast(id)
        if (active.current === id) {
          setCloudState({ id, phase: 'current' })
          setSyncStatus('Синхронизировано')
          setExpired(false)
        }
      } while (state.pending && active.current === id && navigator.onLine)
    } catch (error) {
      if (active.current === id) {
        setCloudState({ id, phase: 'unavailable' })
        setSyncStatus('Синхронизация прервана · ' + message(error))
      }
    } finally {
      syncing.current.delete(id)
      if (state.pending && active.current === id && navigator.onLine) queueMicrotask(() => { void sync() })
    }
  }, [id, authUnavailable, apply])

  useEffect(() => {
    if (!account || !online || authUnavailable || !accessChecked) return
    void sync()
    const poll = window.setInterval(sync, 30_000)
    return () => clearInterval(poll)
  }, [sync, account?.id, online, authUnavailable, launchAttempt, accessChecked, access.canWrite])

  useEffect(() => {
    if (!account || !online || !revision || authUnavailable) return
    const timer = window.setTimeout(sync, 450)
    return () => clearTimeout(timer)
  }, [sync, account?.id, online, revision, authUnavailable])

  const commit = async (write: () => Promise<Snapshot>) => {
    try {
      if (active.current !== id) return false
      const next = await write()
      apply(next)
      broadcast(id)
      setRevision(value => value + 1)
      return true
    } catch (error) { notify(message(error)); return false }
  }
  const restricted = 'Для изменения тренировок нужен действующий доступ. Проверьте раздел «Мой доступ».'
  const assertWrite = () => { if (active.current !== id || !accessRef.current.writeNow()) throw Error(restricted) }
  const save = (changes: Mutation[]) => commit(() => {
    if (changes.some(change => change.kind !== 'preferences')) assertWrite()
    return mutate(id, changes)
  })
  const editRun = (original: History, items: WorkoutItem[], expected?: RunStamp) => commit(() => {
    assertWrite()
    return editLocalRun(id, original, items, expected, legacyStarter)
  })
  const importEntries = async (list: Entry[], archives?: RunEntry[]) => {
    assertWrite()
    const result = await mergeLocal(id, list, archives)
    apply(result)
    broadcast(id)
    setRevision(value => value + 1)
  }
  const exercises = useMemo(() => exerciseMap(data.exercises), [data])
  const schedule = useMemo(() => buildSchedule(data.program, exercises, data.plans, data.history, data.drafts, today, addDays(today, 75), legacyStarter), [data, exercises, today, legacyStarter])
  const fingerprint = JSON.stringify([...schedule.plans.values()].filter(plan => plan.status === 'planned' && plan.date >= today))
  const ready = !!entries && authReady
  const cloud = cloudState?.id === id ? cloudState.phase : undefined
  const launch = startupView({ online, account: !!account || (!authReady && !!storedAccount), authReady, authUnavailable, hasSnapshot: !!snapshot,
    hasSavedData: !!snapshot && !!(snapshot.cloudLoaded || snapshot.entries.length || snapshot.forecast.length || snapshot.archivedRuns?.length),
    cloud, expired, storageError, configured: !!supabase })
  const retryStartup = useCallback(() => {
    setExpired(false)
    setStorageError(false)
    setCloudState(undefined)
    if (navigator.onLine) { setAuthUnavailable(false); refreshAuth.current?.() }
    setLaunchAttempt(attempt => attempt + 1)
  }, [])
  useEffect(() => {
    if (!launchResult && launch.complete) setLaunchResult(launch.phase)
  }, [launchResult, launch.complete, launch.phase])
  const startup = launchResult ? { phase: launchResult, complete: true, retry: false } : launch
  const connectionNotice = !online ? 'Автономный режим' : authUnavailable || cloud === 'unavailable' ||
    (expired && cloud !== 'current' && !!account) ? 'Нет соединения с сервером' : undefined

  useEffect(() => {
    if (!ready || !startup.complete || data.program.setupPending || !accessRef.current.writeNow()) return
    rememberForecast(id, today, JSON.parse(fingerprint)).then(result => {
      if (result.entries.length !== entries?.length) {
        apply(result)
        setRevision(current => current + 1)
      }
    }).catch(error => notify(message(error)))
  }, [ready, startup.complete, today, id, fingerprint, apply, notify, access.canWrite, data.program.setupPending])
  return { ...data, profileId: id, exercises, entries: entries ?? [], archivedRuns: snapshot?.archivedRuns ?? [], schedule, ready, today, account, online, syncStatus,
    startup, retryStartup, connectionNotice, issue, notify, save, editRun, importEntries, sync, access }
}
export type Rhythm = ReturnType<typeof useRhythm>
