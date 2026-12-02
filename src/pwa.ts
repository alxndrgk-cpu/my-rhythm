export function enablePwaUpdates(entry: string) {
  const workers = navigator.serviceWorker
  const url = new URL(location.href)
  if (url.searchParams.has('pwa-update')) {
    url.searchParams.delete('pwa-update')
    history.replaceState(history.state, '', url.href)
  }

  let controller = workers.controller
  let checkingVersion = false
  let registration: ServiceWorkerRegistration | undefined
  let queuedVersion: string | undefined
  let lastCheck = 0
  let reloadTimer: number | undefined

  const applyUpdate = () => {
    if (reloadTimer !== undefined) window.clearTimeout(reloadTimer)
    reloadTimer = undefined
    if (!queuedVersion || document.visibilityState !== 'visible') return
    if (document.querySelector('dialog[open], [role="dialog"]') || document.activeElement?.matches('input, textarea, select, [contenteditable="true"]')) {
      reloadTimer = window.setTimeout(applyUpdate, 1000)
      return
    }
    const destination = new URL(location.href)
    destination.searchParams.set('pwa-update', queuedVersion)
    queuedVersion = undefined
    location.replace(destination.href)
  }

  const checkController = () => {
    if (controller && workers.controller && controller !== workers.controller) checkingVersion = true
    controller = workers.controller
    controller?.postMessage({ type: 'rhythm-pwa-check', entry })
  }
  const checkForUpdate = () => {
    if (document.visibilityState !== 'visible') return
    checkController()
    applyUpdate()
    if (!registration || !navigator.onLine || Date.now() - lastCheck < 10_000) return
    lastCheck = Date.now()
    void registration.update().catch(() => {})
  }

  workers.addEventListener('message', event => {
    if (event.source !== workers.controller || event.data?.type !== 'rhythm-pwa-version' || !checkingVersion) return
    checkingVersion = false
    if (!event.data.matches && /^[a-f0-9]{12}$/.test(event.data.version)) {
      queuedVersion = event.data.version
      applyUpdate()
    }
  })
  workers.addEventListener('controllerchange', checkController)
  document.addEventListener('visibilitychange', checkForUpdate)
  window.addEventListener('pageshow', checkForUpdate)
  window.addEventListener('online', () => { lastCheck = 0; checkForUpdate() })
  workers.register(import.meta.env.BASE_URL + 'sw.js', { updateViaCache: 'none' }).then(registered => {
    registration = registered
    checkForUpdate()
  }).catch(error => console.warn('Service Worker:', error))
}
