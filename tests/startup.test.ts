import { describe, expect, it, vi } from 'vitest'
import { startupView, withRequestDeadline } from '../src/data/startup'

const common = { online: true, account: true, authReady: true, authUnavailable: false, hasSnapshot: true,
  hasSavedData: true, expired: false, storageError: false, configured: true }

describe('Честные состояния заставки запуска', () => {
  it.each(['connect', 'sync', 'training'] as const)('оставляет заставку пока выполняется этап %s', cloud => {
    expect(startupView({ ...common, cloud })).toEqual({ phase: cloud, complete: false, retry: false })
  })
  it('подтверждает актуальность только после успешного обмена и доступного дневника', () => {
    expect(startupView({ ...common, cloud: 'current' })).toEqual({ phase: 'current', complete: true, retry: false })
    expect(startupView({ ...common, cloud: 'current', online: false })).toEqual({ phase: 'offline', complete: true, retry: false })
  })
  it('открывает локальный дневник при проблеме с сетью или по истечении установленного срока', () => {
    expect(startupView({ ...common, cloud: 'unavailable' })).toEqual({ phase: 'unavailable', complete: true, retry: false })
    expect(startupView({ ...common, cloud: 'sync', expired: true })).toEqual({ phase: 'unavailable', complete: true, retry: false })
    expect(startupView({ ...common, authUnavailable: true })).toEqual({ phase: 'unavailable', complete: true, retry: false })
  })
  it('предлагает повтор после проверки, что локальных данных нет', () => {
    const empty = { ...common, hasSavedData: false, online: false }
    expect(startupView({ ...empty, hasSnapshot: false }).retry).toBe(false)
    expect(startupView(empty)).toEqual({ phase: 'offline', complete: false, retry: true })
    expect(startupView({ ...empty, online: true, cloud: 'unavailable' })).toEqual({ phase: 'unavailable', complete: false, retry: true })
    expect(startupView({ ...empty, online: true, hasSnapshot: false, storageError: true })).toEqual({ phase: 'storage', complete: false, retry: true })
  })
  it('открывает новый локальный профиль без ложного подтверждения синхронизации', () => {
    expect(startupView({ ...common, account: false, hasSavedData: false })).toEqual({ phase: 'training', complete: true, retry: false })
    expect(startupView({ ...common, account: false, authReady: false, hasSnapshot: false }).phase).toBe('training')
  })
  it('снимает ожидание и отменяет зависший запрос', async () => {
    vi.useFakeTimers()
    try {
      let signal: AbortSignal | undefined
      const pending = withRequestDeadline(4000, current => { signal = current; return new Promise(() => {}) })
      const assertion = expect(pending).rejects.toThrow('Превышено время ожидания')
      await vi.advanceTimersByTimeAsync(4000)
      await assertion
      expect(signal?.aborted).toBe(true)
      await expect(withRequestDeadline(4000, async () => 'готово')).resolves.toBe('готово')
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })
})
