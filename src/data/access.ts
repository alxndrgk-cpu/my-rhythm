import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from './cloud'
import { withRequestDeadline } from './startup'

export const closedAccess = !!supabase && import.meta.env.VITE_CLOSED_ACCESS === '1'
export type AccessKind = 'month' | 'year' | 'permanent'
export type AccessStatus = 'active' | 'expired' | 'blocked' | 'none'
export interface ConnectionAccess {
  enabled: boolean; owner: boolean; write: boolean; status: AccessStatus; kind: AccessKind | null
  activated_at: string | null; expires_at: string | null; server_at: string
  terms_accepted: boolean; privacy_accepted: boolean
}
export interface LegalVersion { kind: 'terms' | 'privacy'; version: string; body: string; requires_consent: boolean; published_at: string
  operator_name?: string | null; contact_email?: string | null; effective_on?: string | null }
export interface LegalDocuments { open: boolean; terms: LegalVersion | null; privacy: LegalVersion | null }
export const offlineTrust = 15 * 60_000

export function accessDeadline(access: Pick<ConnectionAccess, 'write' | 'server_at' | 'expires_at'>, started: number) {
  const server = Date.parse(access.server_at)
  if (!access.write || !Number.isFinite(server)) return started
  const remaining = access.expires_at ? Date.parse(access.expires_at) - server : Infinity
  return started + (Number.isNaN(remaining) ? 0 : Math.max(0, Math.min(offlineTrust, remaining)))
}

export async function accessRequest<T>(body: object): Promise<T> {
  if (!supabase) throw Error('Сервис доступа недоступен.')
  const { data, error } = await supabase.functions.invoke<T>('rhythm-access', { body })
  if (error) {
    const response: unknown = error.context
    if (response instanceof Response) {
      const payload = await response.json().catch(() => null)
      if (typeof payload?.error === 'string') throw Error(payload.error)
    }
    throw Error('Сервис доступа временно недоступен.')
  }
  if (data === null) throw Error('Сервис доступа не вернул ответ.')
  return data
}

export async function readDocuments() {
  if (!supabase || !closedAccess) return { open: false, terms: null, privacy: null } as LegalDocuments
  return withRequestDeadline(8000, async signal => {
    const { data, error } = await supabase!.rpc('rhythm_access_documents').abortSignal(signal)
    if (error || !data) throw Error('Не удалось загрузить документы.')
    return data as LegalDocuments
  })
}

type Verified = { id: string; value: ConnectionAccess; started: number; server: number; until: number }

export function useAccountAccess(id: string | undefined, online: boolean) {
  const [checked, setChecked] = useState<Verified>()
  const [clock, setClock] = useState(performance.now())
  const lease = useRef<Verified>(undefined)
  const revision = useRef(0)
  const profile = useRef(id)
  profile.current = id
  const update = useCallback(async () => {
    if (!id || !navigator.onLine || !closedAccess || !supabase) return
    const request = ++revision.current
    const started = performance.now()
    try {
      const value = await withRequestDeadline(8000, async signal => {
        const { data, error } = await supabase!.rpc('rhythm_access_status').abortSignal(signal)
        if (error || !data) throw Error('Не удалось проверить доступ.')
        return data as ConnectionAccess
      })
      if (profile.current !== id || revision.current !== request) return
      const verified = { id, value, started, server: Date.parse(value.server_at), until: value.enabled ? accessDeadline(value, started) : started }
      lease.current = verified
      setChecked(verified)
      setClock(performance.now())
    } catch { /* A verified short lease can still be used during an outage. */ }
  }, [id])

  useEffect(() => {
    if (!closedAccess || !id) return
    const timer = window.setInterval(() => setClock(performance.now()), 1000)
    const poll = window.setInterval(update, 30_000)
    const foreground = () => {
      revision.current++
      lease.current = undefined
      setClock(performance.now())
      if (document.visibilityState === 'visible') void update()
    }
    document.addEventListener('visibilitychange', foreground)
    return () => {
      revision.current++
      lease.current = undefined
      clearInterval(timer)
      clearInterval(poll)
      document.removeEventListener('visibilitychange', foreground)
    }
  }, [id, update])
  useEffect(() => { if (online) void update() }, [online, update])

  const writeNow = () => !closedAccess || (!!id && lease.current?.id === id && lease.current.until > performance.now())
  const current = checked?.id === id ? checked : undefined
  const server = current && Number.isFinite(current.server) ? current.server + Math.max(0, clock - current.started) : undefined
  const expiry = current?.value.expires_at ? Date.parse(current.value.expires_at) : undefined
  const days = expiry !== undefined && server !== undefined ? Math.max(0, Math.ceil((expiry - server) / 86_400_000)) : undefined
  const status = current?.value.status === 'active' && expiry !== undefined && server !== undefined && expiry <= server
    ? 'expired' : current?.value.status
  return { configured: closedAccess, value: current?.value, status, days, canWrite: writeNow(), writeNow, update }
}
