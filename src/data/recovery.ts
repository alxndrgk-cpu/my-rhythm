import { cleanRecoveryUrl, readRecoveryLink, type RecoveryLink } from '../domain/recovery'

let sequence = 0

export function captureRecoveryLink(): { link: RecoveryLink; sequence: number } | null {
  if (typeof window === 'undefined' || !window.location?.href || !window.history?.replaceState) return null
  const url = new URL(window.location.href)
  const recovery = readRecoveryLink(url)
  if (!recovery) return null
  window.history.replaceState(window.history.state, '', cleanRecoveryUrl(url))
  return { link: recovery, sequence: ++sequence }
}

export const incomingRecovery = captureRecoveryLink()
