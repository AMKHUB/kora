import { Component, ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import './studio.css'
import StudioApp from './StudioApp'

class StudioErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false }
  static getDerivedStateFromError() { return { hasError: true } }
  render() {
    if (this.state.hasError) {
      return (
        <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24, background: '#0F0F13', color: '#F5F5F7', textAlign: 'center' }}>
          <div style={{ maxWidth: 400, display: 'grid', gap: 12, justifyItems: 'center' }}>
            <h1 style={{ margin: 0, fontSize: '1.4rem' }}>Mise à jour de Kora Studio</h1>
            <p style={{ margin: 0, opacity: 0.75 }}>Actualisez la page pour charger la dernière version.</p>
            <button type="button" onClick={() => window.location.reload()} style={{ padding: '11px 20px', borderRadius: 999, border: 0, background: '#F2C334', color: '#16140F', fontWeight: 700, cursor: 'pointer' }}>
              Actualiser Kora Studio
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
  <StudioErrorBoundary>
    <StudioApp />
  </StudioErrorBoundary>
)
