import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './ui/App'
import { enablePwaUpdates } from './pwa'
import { captureRecoveryLink, incomingRecovery } from './data/recovery'
import { PasswordRecoveryScreen } from './ui/PasswordRecovery'
import './styles.css'

function Start() {
  const [recovery, setRecovery] = useState(incomingRecovery)
  useEffect(() => {
    const openLink = () => {
      const next = captureRecoveryLink()
      if (next) setRecovery(next)
    }
    window.addEventListener('hashchange', openLink)
    return () => window.removeEventListener('hashchange', openLink)
  }, [])
  return recovery ? <PasswordRecoveryScreen key={recovery.sequence} link={recovery.link} onExit={() => setRecovery(null)} /> : <App />
}

createRoot(document.getElementById('root')!).render(<StrictMode><Start /></StrictMode>)
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  enablePwaUpdates(import.meta.url)
}
