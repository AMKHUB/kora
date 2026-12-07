import { Component, ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import App from './App'

class RootErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false }

  static getDerivedStateFromError() {
    return { hasError: true }
  }

  private hardRefresh = async () => {
    try {
      if ('caches' in window) {
        const keys = await caches.keys()
        await Promise.all(keys.filter(k => k.startsWith('kora-shell-')).map(k => caches.delete(k)))
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations()
        await Promise.all(regs.map(r => r.update()))
      }
    } catch { /* ignoré */ }
    window.location.reload()
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{
          minHeight: '100vh',
          display: 'grid',
          placeItems: 'center',
          padding: 24,
          background: '#16140F',
          color: '#EDEBE4',
          textAlign: 'center',
          fontFamily: 'system-ui, sans-serif'
        }}>
          <div style={{ maxWidth: 420, display: 'grid', gap: 14, justifyItems: 'center' }}>
            <h1 style={{ margin: 0, fontSize: '1.5rem' }}>Mise à jour de Kora disponible</h1>
            <p style={{ margin: 0, opacity: 0.78, lineHeight: 1.5 }}>
              Une nouvelle version de l’application vient d’être installée. Actualisez pour reprendre votre séance.
            </p>
            <button
              type="button"
              onClick={this.hardRefresh}
              style={{
                padding: '12px 22px',
                borderRadius: 999,
                border: 0,
                background: '#F2C334',
                color: '#16140F',
                fontWeight: 700,
                cursor: 'pointer'
              }}
            >
              Actualiser Kora
            </button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

window.addEventListener('vite:preloadError', event => {
  event.preventDefault()
  window.location.reload()
})

createRoot(document.getElementById('root')!).render(
  <RootErrorBoundary>
    <App />
  </RootErrorBoundary>
)

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js')
      .then(reg => { reg.update().catch(() => {}) })
      .catch(() => {})
  })
}
