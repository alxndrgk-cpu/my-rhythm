import { daysBetween, todayAt, ZONE } from './model.ts'

export interface PushAccess { enabled: boolean; status: string; expires_at: string | null }
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export function dueAccessNotices(access: PushAccess, now: Date) {
  if (!access.enabled || access.status !== 'active' || !access.expires_at) return []
  const expires = new Date(access.expires_at)
  if (!Number.isFinite(expires.valueOf()) || expires <= now || !/^09:0[0-4]$/.test(clock.format(now))) return []
  const date = todayAt(expires)
  const days = daysBetween(todayAt(now), date)
  if (days !== 7 && days !== 1) return []
  return [{ kind: days === 7 ? 'access-7' : 'access-1', date,
    body: 'Срок вашего доступа к приложению «Мой ритм» скоро заканчивается. Для продления обратитесь к администратору.' }]
}
