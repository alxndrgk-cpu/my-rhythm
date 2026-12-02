export const STARTUP_WAIT_MS = 4500
export const SYNC_WAIT_MS = 12_000

export type StartupPhase = 'connect' | 'sync' | 'training' | 'current' | 'offline' | 'unavailable' | 'storage'
type CloudPhase = Extract<StartupPhase, 'connect' | 'sync' | 'training' | 'current' | 'unavailable'>

export function startupView({ online, account, authReady, authUnavailable, hasSnapshot, hasSavedData, cloud, expired, storageError, configured }: {
  online: boolean; account: boolean; authReady: boolean; authUnavailable: boolean; hasSnapshot: boolean; hasSavedData: boolean;
  cloud?: CloudPhase; expired: boolean; storageError: boolean; configured: boolean
}) {
  if (online && authReady && hasSnapshot && cloud === 'current') return { phase: 'current' as const, complete: true, retry: false }
  const phase: StartupPhase = storageError ? 'storage' : !online ? 'offline' :
    authUnavailable || cloud === 'unavailable' ? 'unavailable' :
    !account ? 'training' : cloud ?? 'connect'
  if (hasSnapshot && authReady && !account && !authUnavailable && (online || !configured || hasSavedData)) {
    return { phase, complete: true, retry: false }
  }
  if (phase === 'offline' || phase === 'unavailable' || phase === 'storage' || expired) {
    const complete = hasSnapshot && authReady && hasSavedData
    return { phase: phase === 'training' && !hasSnapshot ? 'storage' as const :
      expired && !['offline', 'storage'].includes(phase) ? 'unavailable' as const : phase,
    complete, retry: !complete && (hasSnapshot || storageError || expired) }
  }
  return { phase, complete: false, retry: false }
}

export async function withRequestDeadline<T>(wait: number, request: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([request(controller.signal), new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(new Error('Превышено время ожидания ответа сервера.'))
      }, wait)
    })])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
