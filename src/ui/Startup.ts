import { useLayoutEffect } from 'react'
import type { StartupPhase } from '../data/startup'

const text: Record<StartupPhase, string> = {
  connect: 'Подключение к серверу…', sync: 'Синхронизация данных…', training: 'Загрузка тренировок…',
  current: 'Данные актуальны', offline: 'Автономный режим', unavailable: 'Нет соединения с сервером', storage: 'Не удалось открыть данные на устройстве',
}

export function useStartupScreen({ phase, complete, retry }: { phase: StartupPhase; complete: boolean; retry: boolean }, retryStartup: () => void) {
  useLayoutEffect(() => {
    const screen = document.getElementById('startup-screen')
    const status = document.getElementById('startup-status')
    const help = document.getElementById('startup-help')
    const info = document.getElementById('startup-help-text')
    if (!screen || !status || !help || !info) return
    screen.dataset.managed = 'true'
    screen.dataset.phase = phase
    status.textContent = text[phase]
    document.getElementById('startup-check')?.toggleAttribute('hidden', phase !== 'current')
    help.hidden = !retry
    if (retry) info.textContent = phase === 'storage' ? 'Попробуйте открыть дневник ещё раз.' :
      'На этом устройстве пока нет сохранённых данных. Восстановите соединение и попробуйте снова.'
    if (complete) screen.dataset.complete = 'true'
  }, [phase, complete, retry])

  useLayoutEffect(() => {
    const button = document.getElementById('startup-retry')
    button?.addEventListener('click', retryStartup)
    return () => button?.removeEventListener('click', retryStartup)
  }, [retryStartup])
}
