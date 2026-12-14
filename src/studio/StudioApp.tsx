import { useEffect, useState } from 'react'
import { apiGet, apiPost, authErrorMessage, AuthUser, consumeAuthRedirectTokens, uploadFileToSignedUrl } from '../api'
import { GoogleAuthButton } from '../auth'
import { createIntentIdempotencyKey, SASPAY_COUNTRIES } from '../billing'
import { isVideoFile, matchFilesToEpisodes, probeVideoDurationMin } from '../episodeMatcher'
import { StudioTorrentApplyPayload, TorrentAndMetadataImporter } from '../TorrentImporter'
import { Icon, MaintenancePage, Select } from '../ui'
import { transferYoutubeVideoToKora, YoutubeRightsBasis } from '../youtubeTransferClient'

function KoraStudioIcon({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" role="img" aria-label="Kora Studio">
      <defs>
        <linearGradient id="ks-nav-bg" x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1E1E26" />
          <stop offset="100%" stopColor="#0D0D11" />
        </linearGradient>
        <linearGradient id="ks-nav-ring" x1="6" y1="6" x2="58" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#F2C334" />
          <stop offset="55%" stopColor="#FE2C55" />
          <stop offset="100%" stopColor="#2F9E3C" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="16" fill="url(#ks-nav-bg)" stroke="url(#ks-nav-ring)" strokeWidth="2.5" />
      <path d="M16 19.5C16 17.567 17.567 16 19.5 16H44.5C46.433 16 48 17.567 48 19.5V23H16V19.5Z" fill="#2A2A35" />
      <path d="M20 16L25 23H20.5L16 16.8V16H20Z" fill="#2F9E3C" />
      <path d="M31 16L36 23H31.5L26.5 16H31Z" fill="#F2C334" />
      <path d="M42 16L47 23H42.5L37.5 16H42Z" fill="#FE2C55" />
      <rect x="16" y="24" width="32" height="24" rx="5" fill="#17171D" stroke="rgba(255,255,255,0.14)" strokeWidth="1.5" />
      <path d="M27.5 30.2C27.5 29.05 28.75 28.34 29.74 28.92L39.4 34.72C40.36 35.3 40.36 36.7 39.4 37.28L29.74 43.08C28.75 43.66 27.5 42.95 27.5 41.8V30.2Z" fill="#F2C334" />
      <circle cx="48" cy="48" r="5" fill="#0D0D11" />
      <circle cx="48" cy="48" r="3" fill="#FE2C55" />
    </svg>
  )
}

type StudioTab = 'browse' | 'dashboard' | 'content' | 'upload' | 'channel' | 'analytics'

type EpisodeDraft = {
  localId: string
  dbId?: number
  season: number
  number: number
  title: string
  synopsis: string
  duration_min: number
  intro_end_sec: number
  file?: File
  videoPreviewUrl?: string
  hasUploadedVideo?: boolean
  youtubeId?: string
  webSeedUrl?: string
  sizeBytes?: number
  uploadedStoragePath?: string
  mime?: string
  subFile?: File | null
  subLang?: string
  aiSubBusy?: boolean
  aiSubMsg?: string
}

type StudioTitle = {
  id: number
  title: string
  type: 'series' | 'film' | 'doc' | 'short'
  year: number
  country: string
  original_language: string
  age_rating: string
  duration_min: number
  synopsis_short: string
  synopsis_long: string
  director: string
  cast: string
  genres: string[]
  status: 'draft' | 'published' | 'unpublished'
  poster_url: string
  backdrop_url: string
  episodes: EpisodeDraft[]
  rights_scope: 'world' | 'mali' | 'west_africa'
  access_tier: 'free' | 'premium' | 'rent'
  rental_price_xof?: number | null
  premiere_at?: string | null
  created_at: string
  channelName?: string
}

type CreatorTitleStat = {
  id: number
  title: string
  type: string
  status: string
  views: number
  minutes_watched: number
  likes: number
  rentals_count: number
  rental_revenue_xof: number
  stream_revenue_xof: number
  total_revenue_xof: number
}

type CreatorDashboard = {
  titles: CreatorTitleStat[]
  total_views: number
  total_minutes: number
  rental_revenue_xof: number
  stream_revenue_xof: number
  gross_earnings_xof: number
  paid_out_xof: number
  pending_payout_xof: number
  available_balance_xof: number
}

type PublicCatalogItem = {
  id: number
  title: string
  type: string
  year: number
  country: string
  age: string
  synopsis: string
  poster: string
  genres: string[]
}

type ChannelInfo = {
  channel_name: string
  bio: string
  country: string
}

const DEFAULT_CHANNEL: ChannelInfo = {
  channel_name: 'Mon Studio Kora',
  bio: 'Créations originales maliennes et africaines.',
  country: 'Mali'
}

const COUNTRIES = ['Mali', 'Sénégal', 'Côte d’Ivoire', 'Burkina Faso', 'Guinée', 'Niger', 'Ghana', 'Nigeria', 'Cameroun', 'Afrique du Sud', 'Diaspora', 'France']
const GENRES = ['Drame', 'Comédie', 'Romance', 'Action', 'Documentaire', 'Animation', 'Histoire', 'Musique', 'Jeunesse']
const LANGS: [string, string][] = [['fr', 'Français'], ['bm', 'Bambara'], ['wo', 'Wolof'], ['ff', 'Peul'], ['en', 'Anglais'], ['ar', 'Arabe']]
const AGES = ['Tous', '7+', '12+', '16+', '18+']
const TYPE_LABELS: Record<string, string> = { series: 'Série', serie: 'Série', film: 'Film', doc: 'Documentaire', short: 'Court-métrage', court: 'Court-métrage' }

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result || ''))
    r.onerror = reject
    r.readAsDataURL(file)
  })
}

export default function StudioApp() {
  const [user, setUser] = useState<AuthUser | null>(null)
  const [role, setRole] = useState('user')
  const [maintenanceMode, setMaintenanceMode] = useState(false)
  const [maintenanceMessage, setMaintenanceMessage] = useState('')
  const [authReady, setAuthReady] = useState(false)
  const [recoveryMode, setRecoveryMode] = useState(() => new URLSearchParams(location.search).has('recovery'))
  const [authNotice, setAuthNotice] = useState(() => authErrorMessage(new URLSearchParams(location.search).get('err')))
  const [tab, setTab] = useState<StudioTab>('browse')
  const [channel, setChannel] = useState<ChannelInfo>(DEFAULT_CHANNEL)
  const [titles, setTitles] = useState<StudioTitle[]>([])
  const [earnings, setEarnings] = useState<CreatorDashboard | null>(null)
  const [publicItems, setPublicItems] = useState<PublicCatalogItem[]>([])
  const [publicLoading, setPublicLoading] = useState(true)
  const [publicSearch, setPublicSearch] = useState('')
  const [editing, setEditing] = useState<StudioTitle | null>(null)
  const [toast, setToast] = useState<{ msg: string; kind: 'ok' | 'err' | 'info' } | null>(null)
  const [authModal, setAuthModal] = useState(false)

  const notify = (msg: string, kind: 'ok' | 'err' | 'info' = 'ok') => {
    setToast({ msg, kind })
    window.setTimeout(() => setToast(null), 4000)
  }

  const loadPublicCatalog = async () => {
    setPublicLoading(true)
    const r = await apiGet<{ items: PublicCatalogItem[] }>('/api/catalog')
    if (r.ok && Array.isArray(r.data?.items)) {
      setPublicItems(r.data.items.filter(it => typeof it.poster === 'string' && it.poster.trim().length > 0))
    } else {
      setPublicItems([])
    }
    setPublicLoading(false)
  }

  const loadCloudCreatorData = async () => {
    const r = await apiGet<{ channel: ChannelInfo | null; titles: StudioTitle[]; earnings?: CreatorDashboard | null }>('/api/studio?action=data')
    if (r.ok) {
      if (r.data.channel) setChannel(r.data.channel)
      setTitles(r.data.titles || [])
      if (r.data.earnings) setEarnings(r.data.earnings)
    }
  }

  const refreshSession = async () => {
    const r = await apiGet<{ user: AuthUser | null; role?: string; maintenanceMode?: boolean; maintenanceMessage?: string }>('/api/auth?action=session')
    const u = r.ok ? r.data.user : null
    setUser(u)
    setRole(r.ok ? (r.data.role || 'user') : 'user')
    setMaintenanceMode(Boolean(r.ok && r.data.maintenanceMode))
    if (r.ok && r.data.maintenanceMessage) setMaintenanceMessage(r.data.maintenanceMessage)
    setAuthReady(true)
    if (u) {
      setTab(t => t === 'browse' ? 'dashboard' : t)
      await loadCloudCreatorData()
    } else {
      setTitles([])
      setChannel(DEFAULT_CHANNEL)
    }
  }

  useEffect(() => {
    let active = true
    loadPublicCatalog()
    ;(async () => {
      const qs = new URLSearchParams(location.search)
      const confirmedFlag = qs.has('confirmed')
      const recoveryFlag = qs.has('recovery')
      const errCode = qs.get('err')
      const consumed = await consumeAuthRedirectTokens()
      if (!active) return
      await refreshSession()
      if (!active) return

      if (consumed.handled) {
        if (consumed.errCode) {
          setAuthNotice(authErrorMessage(consumed.errCode))
          setAuthModal(true)
        } else if (consumed.flow === 'recovery') {
          setRecoveryMode(true)
          setAuthModal(true)
        } else if (consumed.flow === 'confirm') {
          notify('Votre adresse e-mail est confirmée ! Bienvenue sur Kora Studio.', 'ok')
        }
      } else if (confirmedFlag) {
        history.replaceState(null, '', location.pathname)
        notify('Votre adresse e-mail est confirmée ! Bienvenue sur Kora Studio.', 'ok')
      } else if (recoveryFlag) {
        history.replaceState(null, '', location.pathname)
        setRecoveryMode(true)
        setAuthModal(true)
      } else if (errCode) {
        history.replaceState(null, '', location.pathname)
        setAuthNotice(authErrorMessage(errCode))
        setAuthModal(true)
      }
    })()
    return () => { active = false }
  }, [])

  const signOut = async () => {
    await apiPost('/api/auth?action=logout')
    setUser(null)
    setTitles([])
    setChannel(DEFAULT_CHANNEL)
    setEditing(null)
    setTab('browse')
    notify('Vous êtes déconnecté.', 'info')
  }

  const requireStudioAuth = (actionLabel?: string): boolean => {
    if (user) return true
    notify(actionLabel ? `Connectez-vous pour ${actionLabel}.` : 'Connectez-vous pour accéder à Kora Studio.', 'info')
    setAuthModal(true)
    return false
  }

  const startNewUpload = () => {
    if (!requireStudioAuth('mettre en ligne une série ou vidéo')) return
    setEditing(null)
    setTab('upload')
  }

  const openEditor = (t: StudioTitle) => {
    if (!requireStudioAuth('modifier une œuvre')) return
    setEditing(t)
    setTab('upload')
  }

  const togglePublish = async (t: StudioTitle) => {
    if (!requireStudioAuth('modifier la visibilité')) return
    const next: StudioTitle['status'] = t.status === 'published' ? 'draft' : 'published'
    if (next === 'published' && !t.poster_url.trim()) {
      notify('Ajoutez d’abord une page de couverture (affiche 2:3) avant de publier sur Kora.', 'err')
      return
    }
    const r = await apiPost('/api/studio?action=toggle-publish', { id: t.id, status: next })
    if (!r.ok) { notify(r.data.error || 'Erreur de publication.', 'err'); return }
    await Promise.all([loadCloudCreatorData(), loadPublicCatalog()])
    notify(next === 'published' ? `« ${t.title} » est publié sur Kora !` : `« ${t.title} » repassé en brouillon.`)
  }

  const deleteTitle = async (t: StudioTitle) => {
    if (!requireStudioAuth('supprimer une œuvre')) return
    if (!confirm(`Supprimer définitivement « ${t.title} » ?`)) return
    const r = await apiPost('/api/studio?action=delete-title', { id: t.id })
    if (!r.ok) { notify(r.data.error || 'Erreur de suppression.', 'err'); return }
    await Promise.all([loadCloudCreatorData(), loadPublicCatalog()])
    notify('Contenu supprimé.', 'info')
  }

  const saveChannel = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!requireStudioAuth('enregistrer votre chaîne')) return
    const r = await apiPost('/api/studio?action=channel', channel)
    if (!r.ok) { notify(r.data.error || 'Erreur de sauvegarde.', 'err'); return }
    notify('Chaîne créateur enregistrée.')
  }

  const publishedCount = titles.filter(t => t.status === 'published').length
  const totalEpisodes = titles.reduce((a, t) => a + (t.episodes?.length || 0), 0)

  const navItems: [StudioTab, string, string, boolean][] = [
    ['dashboard', 'Accueil', 'home', true],
    ['content', 'Publications', 'film', true],
    ['analytics', 'Analytique & Revenus', 'sparkles', true],
    ['channel', 'Ma chaîne', 'user', true],
    ['browse', 'Inspiration', 'grid', false]
  ]

  const filteredPublic = publicItems.filter(it => {
    const q = publicSearch.trim().toLowerCase()
    if (!q) return true
    return `${it.title} ${it.country} ${(it.genres || []).join(' ')} ${it.synopsis}`.toLowerCase().includes(q)
  })

  const needsAuthOnCurrentTab = tab !== 'browse' && !user

  return (
    <div className="tt-shell">
      <header className="tt-topbar">
        <a className="tt-brand" href="/studio/" onClick={e => { e.preventDefault(); setTab(user ? 'dashboard' : 'browse') }}>
          <KoraStudioIcon size={34} />
          <span className="tt-brand-name">
            Kora Studio
            <span className="tt-brand-pill">Créateurs</span>
          </span>
        </a>

        <div className="tt-top-right">
          {user && (
            <button type="button" className="btn accent" onClick={startNewUpload} aria-label="Téléverser">
              <Icon n="upload" s={17} />
              <span className="tt-btn-text">Téléverser</span>
            </button>
          )}
          <a className="btn" href="/" target="_blank" rel="noopener noreferrer" aria-label="Ouvrir Kora Spectateurs">
            <Icon n="tv" s={17} />
            <span className="tt-btn-text">Kora Spectateurs</span>
          </a>
          {user
            ? <button type="button" className="btn" onClick={signOut}>Déconnexion</button>
            : <button type="button" className="btn p" onClick={() => setAuthModal(true)}><Icon n="user" s={17} /><span>Connexion</span></button>}
        </div>
      </header>

      <div className="tt-mobile-tabs" role="tablist">
        <button type="button" className={'chip' + (tab === 'upload' ? ' on' : '')} onClick={startNewUpload}>+ Téléverser</button>
        {navItems.map(([k, label, _icon, locked]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={'chip' + (tab === k ? ' on' : '')} onClick={() => setTab(k)}>
            {locked && !user ? '🔒 ' : ''}{label}
          </button>
        ))}
      </div>

      <div className="tt-layout">
        <aside className="tt-sidebar" aria-label="Navigation Kora Studio">
          <button type="button" className="tt-upload-cta" onClick={startNewUpload}>
            <Icon n="plus" s={20} />
            <span>Téléverser</span>
          </button>

          <div className="tt-nav-group">
            <span className="tt-nav-label">Gestion</span>
            {navItems.slice(0, 3).map(([k, label, icon, locked]) => (
              <button key={k} type="button" className={'tt-nav-item' + (tab === k ? ' on' : '')} onClick={() => setTab(k)}>
                <Icon n={locked && !user ? 'lock' : icon} s={19} />
                <span>{label}</span>
              </button>
            ))}
          </div>

          <div className="tt-nav-group">
            <span className="tt-nav-label">Création</span>
            {navItems.slice(3).map(([k, label, icon, locked]) => (
              <button key={k} type="button" className={'tt-nav-item' + (tab === k ? ' on' : '')} onClick={() => setTab(k)}>
                <Icon n={locked && !user ? 'lock' : icon} s={19} />
                <span>{label}</span>
              </button>
            ))}
          </div>

          <div className="tt-side-foot">
            <div className="tt-creator-chip">
              <span className="tt-avatar">{user ? (channel.channel_name || 'KS').slice(0, 2).toUpperCase() : 'KS'}</span>
              <div style={{ minWidth: 0 }}>
                <strong style={{ display: 'block', fontSize: '0.86rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {user ? channel.channel_name : 'Mode découverte'}
                </strong>
                <small className="mu" style={{ display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {user ? (user.email || 'Créateur actif') : 'Connectez-vous'}
                </small>
              </div>
            </div>
            <a className="tt-nav-item" href="/" target="_blank" rel="noopener noreferrer">
              <Icon n="tv" s={18} />
              <span>Ouvrir Kora Spectateurs</span>
            </a>
          </div>
        </aside>

        <main className="tt-main">
          {!authReady ? (
            <p className="mu">Vérification de votre session…</p>
          ) : maintenanceMode && role !== 'admin' ? (
            <MaintenancePage
              message={maintenanceMessage}
              studio
              onLoginClick={() => setAuthModal(true)}
            />
          ) : tab === 'browse' ? (
            <section>
              {!user && (
                <div className="auth-banner">
                  <div>
                    <strong>Navigation en lecture seule</strong> — Vous pouvez uniquement parcourir le catalogue publié. Connectez-vous pour accéder à votre espace créateur, créer une chaîne et mettre en ligne vos séries.
                  </div>
                  <button type="button" className="btn p" onClick={() => setAuthModal(true)}>
                    <Icon n="user" s={18} />Se connecter / Créer un compte
                  </button>
                </div>
              )}

              <div className="page-head">
                <div>
                  <h1>Catalogue publié sur Kora ({publicItems.length})</h1>
                  <p className="mu">Seules les séries et œuvres ajoutées avec une page de couverture officielle apparaissent ici.</p>
                </div>
                {user && (
                  <button type="button" className="btn p" onClick={startNewUpload}>
                    <Icon n="upload" s={18} />Publier une série
                  </button>
                )}
              </div>

              {publicItems.length > 0 && (
                <div className="search-box">
                  <Icon n="search" s={18} />
                  <input
                    className="field"
                    value={publicSearch}
                    onChange={e => setPublicSearch(e.target.value)}
                    placeholder="Rechercher une œuvre publiée…"
                    aria-label="Rechercher dans le catalogue public"
                  />
                </div>
              )}

              {publicLoading ? (
                <p className="mu">Chargement du catalogue…</p>
              ) : !filteredPublic.length ? (
                <div className="empty-box">
                  <div className="drop-icon"><Icon n="film" s={26} /></div>
                  <h3>{publicItems.length ? 'Aucun résultat pour cette recherche' : 'Aucune série publiée pour le moment'}</h3>
                  <p className="mu">
                    {publicItems.length
                      ? 'Essayez un autre mot-clé.'
                      : 'Les œuvres d’exemple sans couverture ont été retirées. Connectez-vous pour publier la première série avec sa page de couverture et son synopsis.'}
                  </p>
                  {!user ? (
                    <button type="button" className="btn p" onClick={() => setAuthModal(true)}>
                      <Icon n="user" s={18} />Se connecter pour publier
                    </button>
                  ) : (
                    <button type="button" className="btn p" onClick={startNewUpload}>
                      <Icon n="upload" s={18} />Mettre en ligne la première série
                    </button>
                  )}
                </div>
              ) : (
                <div className="grid">
                  {filteredPublic.map(it => (
                    <a key={it.id} className="card" href={`/#/titre/${it.id}`} target="_blank" rel="noopener noreferrer">
                      <div className="card-media">
                        <div className="poster">
                          <img src={it.poster} alt={it.title} loading="lazy" />
                        </div>
                      </div>
                      <div className="card-info">
                        <b>{it.title}</b>
                        <small>{it.country} · {it.year} · {TYPE_LABELS[it.type] || it.type}</small>
                      </div>
                    </a>
                  ))}
                </div>
              )}
            </section>
          ) : needsAuthOnCurrentTab ? (
            <section className="panel" style={{ maxWidth: 480, margin: '24px auto' }}>
              <div style={{ textAlign: 'center', display: 'grid', justifyItems: 'center', gap: 10, marginBottom: 16 }}>
                <div className="drop-icon"><Icon n="lock" s={24} /></div>
                <h1>Connexion requise pour Kora Studio</h1>
                <p className="mu">
                  Tant que vous n’êtes pas connecté, vous pouvez uniquement parcourir le catalogue public. Connectez-vous pour gérer votre chaîne et mettre en ligne vos séries.
                </p>
              </div>
              <StudioAuthForm
                recovery={recoveryMode}
                initialMsg={authNotice}
                onSuccess={async (msg) => {
                  setRecoveryMode(false)
                  setAuthNotice('')
                  await refreshSession()
                  notify(msg)
                }}
                onBrowse={() => setTab('browse')}
              />
            </section>
          ) : (
            <>
              {tab === 'dashboard' && (
                <>
                  <div className="page-head">
                    <div>
                      <h1>Bonjour, {channel.channel_name}</h1>
                      <p className="mu">Gérez vos publications, mettez en ligne vos films et séries et suivez vos performances.</p>
                    </div>
                    <div className="btns flush">
                      {user?.id && (
                        <a className="btn" href={`/#/chaine/${encodeURIComponent(user.id)}`} target="_blank" rel="noopener noreferrer">
                          <Icon n="tv" s={17} />Ma chaîne publique ↗
                        </a>
                      )}
                      <button type="button" className="btn accent" onClick={startNewUpload}>
                        <Icon n="upload" s={18} />Téléverser une œuvre
                      </button>
                    </div>
                  </div>

                  <div className="tt-kpi-grid">
                    <div className="tt-kpi">
                      <span className="tt-kpi-label">Œuvres créées</span>
                      <strong className="tt-kpi-val">{titles.length}</strong>
                      <span className="tt-kpi-sub">Catalogue studio</span>
                    </div>
                    <div className="tt-kpi">
                      <span className="tt-kpi-label">En ligne sur Kora</span>
                      <strong className="tt-kpi-val">{publishedCount}</strong>
                      <span className="tt-kpi-sub">Visibles par les spectateurs</span>
                    </div>
                    <div className="tt-kpi">
                      <span className="tt-kpi-label">Épisodes publiés</span>
                      <strong className="tt-kpi-val">{totalEpisodes}</strong>
                      <span className="tt-kpi-sub">Séries & Saisons</span>
                    </div>
                    <div className="tt-kpi">
                      <span className="tt-kpi-label">Brouillons</span>
                      <strong className="tt-kpi-val">{Math.max(0, titles.length - publishedCount)}</strong>
                      <span className="tt-kpi-sub">En attente de publication</span>
                    </div>
                  </div>

                  <section className="panel">
                    <div className="panel-head">
                      <h2>Vos créations récentes</h2>
                      {titles.length > 0 && <button type="button" className="lnk" onClick={() => setTab('content')}>Tout gérer</button>}
                    </div>
                    {!titles.length ? (
                      <div className="empty-box">
                        <div className="drop-icon"><Icon n="upload" s={26} /></div>
                        <h3>Publiez votre première série sur Kora</h3>
                        <p className="mu">Glissez vos fichiers vidéo, ajoutez votre page de couverture, votre synopsis et organisez vos saisons et épisodes en quelques minutes.</p>
                        <button type="button" className="btn p" onClick={startNewUpload}>
                          <Icon n="upload" s={18} />Commencer la mise en ligne
                        </button>
                      </div>
                    ) : (
                      <div className="studio-content-grid">
                        {titles.slice(0, 5).map(t => (
                          <div key={t.id} className="studio-row-card">
                            <div className="studio-row-thumb">
                              {t.poster_url ? <img src={t.poster_url} alt="" /> : <span>2:3</span>}
                            </div>
                            <div className="studio-row-info">
                              <strong>{t.title}</strong>
                              <div className="studio-row-meta">
                                <span className={t.status === 'published' ? 'pill-ok' : 'pill-spec'}>{t.status === 'published' ? 'Publié sur Kora' : 'Brouillon'}</span>
                                <span>{TYPE_LABELS[t.type]}</span>
                                <span>{t.country} · {t.year}</span>
                                {t.type === 'series' && <span>{t.episodes.length} épisode{t.episodes.length > 1 ? 's' : ''}</span>}
                              </div>
                              <p className="mu" style={{ fontSize: '0.86rem' }}>{t.synopsis_short || t.synopsis_long.slice(0, 140)}</p>
                            </div>
                            <div className="btns flush">
                              <button type="button" className="btn" onClick={() => openEditor(t)}><Icon n="edit" s={16} />Modifier</button>
                              {t.status === 'published' && <a className="btn" href={`/#/titre/${t.id}`}>Voir sur Kora</a>}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </>
              )}

              {tab === 'content' && (
                <section>
                  <div className="page-head">
                    <div>
                      <h1>Contenus de la chaîne ({titles.length})</h1>
                      <p className="mu">Gérez vos séries, couvertures, synopsis, épisodes et leur visibilité sur Kora.</p>
                    </div>
                    <button type="button" className="btn p" onClick={startNewUpload}><Icon n="plus" s={18} />Nouvelle mise en ligne</button>
                  </div>
                  {!titles.length ? (
                    <div className="empty-box">
                      <p className="mu">Aucune série ou vidéo mise en ligne pour le moment.</p>
                      <button type="button" className="btn p" onClick={startNewUpload}>Mettre en ligne maintenant</button>
                    </div>
                  ) : (
                    <div className="studio-content-grid">
                      {titles.map(t => (
                        <div key={t.id} className="studio-row-card">
                          <div className="studio-row-thumb">
                            {t.poster_url ? <img src={t.poster_url} alt="" /> : <span>2:3</span>}
                          </div>
                          <div className="studio-row-info">
                            <strong>{t.title}</strong>
                            <div className="studio-row-meta">
                              <span className={t.status === 'published' ? 'pill-ok' : 'pill-spec'}>{t.status === 'published' ? 'Publié' : 'Brouillon'}</span>
                              <span>{TYPE_LABELS[t.type]}</span>
                              <span>{t.age_rating}</span>
                              {t.type === 'series' && <span>{t.episodes.length} épisode{t.episodes.length > 1 ? 's' : ''}</span>}
                            </div>
                          </div>
                          <div className="btns flush">
                            <button type="button" className="btn" onClick={() => openEditor(t)}>Éditer & Épisodes</button>
                            <button type="button" className="btn" onClick={() => togglePublish(t)}>{t.status === 'published' ? 'Passer en brouillon' : 'Publier'}</button>
                            <button type="button" className="btn danger" onClick={() => deleteTitle(t)}><Icon n="trash" s={16} /></button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}

              {tab === 'upload' && user && (
                <UploadWizard
                  key={editing ? `edit-${editing.id}` : 'new'}
                  initial={editing}
                  channel={channel}
                  onSaved={async (saved) => {
                    await Promise.all([loadCloudCreatorData(), loadPublicCatalog()])
                    notify(saved.status === 'published' ? `« ${saved.title} » est publié sur Kora !` : `« ${saved.title} » enregistré en brouillon.`)
                    setEditing(null)
                    setTab('content')
                  }}
                  onCancel={() => { setEditing(null); setTab('content') }}
                />
              )}

              {tab === 'channel' && (
                <section className="panel form">
                  <h1>Personnalisation de votre chaîne</h1>
                  <p className="mu">Ces informations identifient votre studio auprès des spectateurs sur Kora.</p>
                  <form className="form" onSubmit={saveChannel}>
                    <label>Nom de la chaîne / du studio
                      <input className="field" required value={channel.channel_name} onChange={e => setChannel(c => ({ ...c, channel_name: e.target.value }))} placeholder="Ex. Bamako Ciné Prod" />
                    </label>
                    <label>Pays d’origine
                      <Select value={channel.country} onChange={e => setChannel(c => ({ ...c, country: e.target.value }))}>
                        {COUNTRIES.map(c => <option key={c}>{c}</option>)}
                      </Select>
                    </label>
                    <label>Présentation / Biographie
                      <textarea className="field" rows={4} value={channel.bio} onChange={e => setChannel(c => ({ ...c, bio: e.target.value }))} placeholder="Présentez votre maison de production, vos réalisations et votre univers…" />
                    </label>
                    <div className="btns">
                      <button type="submit" className="btn p">Enregistrer la chaîne</button>
                      {user?.id && (
                        <a className="btn" href={`/#/chaine/${encodeURIComponent(user.id)}`} target="_blank" rel="noopener noreferrer">
                          Voir ma chaîne publique sur Kora ↗
                        </a>
                      )}
                    </div>
                  </form>
                </section>
              )}

              {tab === 'analytics' && (
                <>
                  <div className="page-head">
                    <div>
                      <h1>Audience & Revenus Créateurs</h1>
                      <p className="mu">Suivez vos vues certifiées, vos locations Avant-première (70 % reversés) et demandez vos virements Mobile Money.</p>
                    </div>
                    <button type="button" className="btn" onClick={loadCloudCreatorData}>Actualiser</button>
                  </div>

                  <div className="tt-kpi-grid">
                    <div className="tt-kpi">
                      <span className="tt-kpi-label">Vues certifiées</span>
                      <strong className="tt-kpi-val">{(earnings?.total_views ?? 0).toLocaleString('fr-FR')}</strong>
                      <span className="tt-kpi-sub">{(earnings?.total_minutes ?? 0).toLocaleString('fr-FR')} min regardées</span>
                    </div>
                    <div className="tt-kpi">
                      <span className="tt-kpi-label">Revenus générés</span>
                      <strong className="tt-kpi-val">{(earnings?.gross_earnings_xof ?? 0).toLocaleString('fr-FR')} FCFA</strong>
                      <span className="tt-kpi-sub">
                        Streaming : {(earnings?.stream_revenue_xof ?? 0).toLocaleString('fr-FR')} · Locations : {(earnings?.rental_revenue_xof ?? 0).toLocaleString('fr-FR')} FCFA
                      </span>
                    </div>
                    <div className="tt-kpi">
                      <span className="tt-kpi-label">Déjà reversé</span>
                      <strong className="tt-kpi-val">{(earnings?.paid_out_xof ?? 0).toLocaleString('fr-FR')} FCFA</strong>
                      <span className="tt-kpi-sub">
                        {earnings?.pending_payout_xof ? `${earnings.pending_payout_xof.toLocaleString('fr-FR')} FCFA en cours` : 'Mobile Money & Wallet'}
                      </span>
                    </div>
                    <div className="tt-kpi">
                      <span className="tt-kpi-label">Solde retirable</span>
                      <strong className="tt-kpi-val" style={{ color: '#53C462' }}>{(earnings?.available_balance_xof ?? 0).toLocaleString('fr-FR')} FCFA</strong>
                      <span className="tt-kpi-sub">Part créateur 70 % sur TVOD</span>
                    </div>
                  </div>

                  <section className="panel" style={{ marginTop: 18 }}>
                    <div className="panel-head">
                      <h2>Performance détaillée par œuvre</h2>
                    </div>
                    {!earnings?.titles?.length ? (
                      <p className="mu">Publiez votre première œuvre pour suivre ses vues et ses revenus en temps réel.</p>
                    ) : (
                      <div className="tw">
                        <table>
                          <thead>
                            <tr>
                              <th>Œuvre</th>
                              <th>Statut</th>
                              <th>Vues</th>
                              <th>Temps regardé</th>
                              <th>Appréciations</th>
                              <th>Locations 48h</th>
                              <th>Revenus générés</th>
                            </tr>
                          </thead>
                          <tbody>
                            {earnings.titles.map(row => (
                              <tr key={row.id}>
                                <td><strong>{row.title}</strong></td>
                                <td>
                                  <span className={row.status === 'published' ? 'pill-ok' : 'pill-spec'}>
                                    {row.status === 'published' ? 'En ligne' : 'Brouillon'}
                                  </span>
                                </td>
                                <td>{row.views.toLocaleString('fr-FR')}</td>
                                <td>{row.minutes_watched.toLocaleString('fr-FR')} min</td>
                                <td>{row.likes.toLocaleString('fr-FR')}</td>
                                <td>{row.rentals_count.toLocaleString('fr-FR')}</td>
                                <td><strong>{row.total_revenue_xof.toLocaleString('fr-FR')} FCFA</strong></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </section>

                  <CreatorPayoutSection notify={notify} onPayoutChange={loadCloudCreatorData} />
                </>
              )}
            </>
          )}
        </main>
      </div>

      <nav className="tt-bottom-dock" aria-label="Navigation mobile Kora Studio">
        <button type="button" className={tab === 'browse' ? 'on' : ''} onClick={() => setTab('browse')}>
          <Icon n="grid" s={19} />
          <span>Catalogue</span>
        </button>
        <button type="button" className={tab === 'dashboard' ? 'on' : ''} onClick={() => setTab('dashboard')}>
          <Icon n="home" s={19} />
          <span>Studio</span>
        </button>
        <button type="button" className="tt-dock-plus" onClick={startNewUpload} aria-label="Téléverser une œuvre">
          <Icon n="plus" s={22} />
        </button>
        <button type="button" className={tab === 'content' ? 'on' : ''} onClick={() => setTab('content')}>
          <Icon n="film" s={19} />
          <span>Contenu</span>
        </button>
        <button type="button" className={tab === 'analytics' ? 'on' : ''} onClick={() => setTab('analytics')}>
          <Icon n="sparkles" s={19} />
          <span>Revenus</span>
        </button>
      </nav>

      {authModal && (
        <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget) setAuthModal(false) }}>
          <div className="modal" role="dialog" aria-modal="true" aria-label="Connexion Kora Studio" style={{ maxWidth: 440 }}>
            <div className="modal-head">
              <h2>{recoveryMode ? 'Nouveau mot de passe' : 'Connexion Kora Studio'}</h2>
              <button type="button" className="icon-btn" onClick={() => setAuthModal(false)} aria-label="Fermer"><Icon n="close" s={18} /></button>
            </div>
            <StudioAuthForm
              recovery={recoveryMode}
              initialMsg={authNotice}
              onSuccess={async (msg) => {
                setRecoveryMode(false)
                setAuthNotice('')
                setAuthModal(false)
                await refreshSession()
                notify(msg)
              }}
            />
          </div>
        </div>
      )}

      {toast && (
        <div className="toast-host" role="status">
          <div className={'toast ' + toast.kind}><span>{toast.msg}</span></div>
        </div>
      )}
    </div>
  )
}

/* ============================================================================
   FORMULAIRE AUTHENTIFICATION KORA STUDIO (Google Auth + E-mail + Confirmation)
   ============================================================================ */
function StudioAuthForm({ recovery, initialMsg = '', onSuccess, onBrowse }: {
  recovery?: boolean
  initialMsg?: string
  onSuccess: (msg: string) => Promise<void> | void
  onBrowse?: () => void
}) {
  const [signup, setSignup] = useState(false)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(initialMsg)
  const [awaitingConfirm, setAwaitingConfirm] = useState(false)

  if (recovery) {
    const saveNewPw = async (e: React.FormEvent) => {
      e.preventDefault()
      if (pw.length < 6) { setMsg('Le mot de passe doit contenir au moins 6 caractères.'); return }
      if (pw !== pw2) { setMsg('Les deux mots de passe ne correspondent pas.'); return }
      setBusy(true); setMsg('')
      const r = await apiPost('/api/auth?action=update-password', { password: pw })
      setBusy(false)
      if (!r.ok) setMsg(r.data.error || 'Impossible de modifier le mot de passe.')
      else await onSuccess('Nouveau mot de passe enregistré !')
    }
    return (
      <form className="auth" onSubmit={saveNewPw}>
        <p className="mu">Définissez un nouveau mot de passe pour votre compte Kora Studio.</p>
        <label>Nouveau mot de passe
          <input className="field" type="password" required minLength={6} value={pw} onChange={e => setPw(e.target.value)} autoComplete="new-password" placeholder="6 caractères minimum" />
        </label>
        <label>Confirmer le mot de passe
          <input className="field" type="password" required minLength={6} value={pw2} onChange={e => setPw2(e.target.value)} autoComplete="new-password" placeholder="Retapez le mot de passe" />
        </label>
        <button type="submit" className="btn p wide-btn" disabled={busy}>{busy ? 'Enregistrement…' : 'Valider le mot de passe'}</button>
        {msg && <p className="status-box" role="status">{msg}</p>}
      </form>
    )
  }

  const resendConfirmation = async () => {
    if (!email.trim()) { setMsg('Saisissez votre adresse e-mail.'); return }
    setBusy(true); setMsg('')
    const r = await apiPost('/api/auth?action=resend', { email: email.trim(), app: 'studio' })
    setBusy(false)
    setMsg(r.ok ? (r.data.message || 'E-mail de confirmation renvoyé !') : (r.data.error || 'Impossible de renvoyer.'))
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const cleanEmail = email.trim()
    setBusy(true); setMsg(''); setAwaitingConfirm(false)
    if (signup) {
      const r = await apiPost('/api/auth?action=signup', {
        email: cleanEmail,
        password: pw,
        name: name.trim() || 'Mon Studio Kora',
        app: 'studio'
      })
      setBusy(false)
      if (!r.ok) {
        setMsg(r.data.error || 'Inscription impossible.')
      } else if (r.data.alreadyExists) {
        setSignup(false)
        setMsg(r.data.message || 'Un compte existe déjà avec cette adresse e-mail.')
      } else if (r.data.user) {
        await onSuccess('Compte créateur prêt ! Bienvenue sur Kora Studio.')
      } else {
        setAwaitingConfirm(true)
        setMsg(r.data.message || 'Un e-mail de confirmation vient d’être envoyé. Vérifiez aussi vos spams.')
      }
    } else {
      const r = await apiPost('/api/auth?action=login', { email: cleanEmail, password: pw })
      setBusy(false)
      if (!r.ok) {
        setMsg(r.data.error || 'Connexion impossible.')
        if (r.data.needsConfirm) setAwaitingConfirm(true)
      } else {
        await onSuccess('Connecté à Kora Studio !')
      }
    }
  }

  return (
    <form className="auth" onSubmit={submit}>
      <GoogleAuthButton app="studio" />

      <div className="auth-sep" aria-hidden="true"><span>ou par e-mail</span></div>

      {signup && (
        <label>Nom de votre chaîne / studio
          <input className="field" value={name} onChange={e => setName(e.target.value)} placeholder="Ex. Bamako Ciné Prod" />
        </label>
      )}
      <label>Adresse e-mail
        <input className="field" type="email" required value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" placeholder="vous@exemple.com" />
      </label>
      <label>Mot de passe
        <input className="field" type="password" required minLength={6} value={pw} onChange={e => setPw(e.target.value)} autoComplete={signup ? 'new-password' : 'current-password'} placeholder="6 caractères minimum" />
      </label>
      <button type="submit" className="btn p wide-btn" disabled={busy}>
        {busy ? 'Patientez…' : signup ? 'Créer mon compte créateur' : 'Se connecter'}
      </button>

      {msg && <p className="status-box" role="status">{msg}</p>}

      {awaitingConfirm && (
        <button type="button" className="btn wide-btn" disabled={busy} onClick={resendConfirmation}>
          Renvoyer l’e-mail de confirmation
        </button>
      )}

      <p className="mu auth-links">
        <button type="button" className="lnk" onClick={() => { setSignup(s => !s); setMsg(''); setAwaitingConfirm(false) }}>
          {signup ? 'J’ai déjà un compte Kora' : 'Nouveau ? Créer un compte créateur'}
        </button>
        {!signup && (
          <>
            {' · '}
            <a className="lnk" href={`/#/reinitialisation${email.trim() ? `?email=${encodeURIComponent(email.trim())}` : ''}`}>
              Mot de passe oublié ?
            </a>
          </>
        )}
      </p>

      {onBrowse && (
        <p className="mu auth-links">
          <button type="button" className="lnk" onClick={onBrowse}>Retourner parcourir le catalogue</button>
        </p>
      )}
    </form>
  )
}

/* ============================================================================
   ASSISTANT DE MISE EN LIGNE (4 ÉTAPES FAÇON YOUTUBE STUDIO)
   ============================================================================ */
function UploadWizard({ initial, channel, onSaved, onCancel }: {
  initial: StudioTitle | null
  channel: ChannelInfo
  onSaved: (t: { title: string; status: string }) => Promise<void>
  onCancel: () => void
}) {
  const [step, setStep] = useState(1)
  const [title, setTitle] = useState(initial?.title || '')
  const [type, setType] = useState<StudioTitle['type']>(initial?.type || 'series')
  const [year, setYear] = useState(String(initial?.year || new Date().getFullYear()))
  const [country, setCountry] = useState(initial?.country || channel.country || 'Mali')
  const [origLang, setOrigLang] = useState(initial?.original_language || 'fr')
  const [age, setAge] = useState(initial?.age_rating || 'Tous')
  const [dur, setDur] = useState(String(initial?.duration_min || 45))
  const [synShort, setSynShort] = useState(initial?.synopsis_short || '')
  const [synLong, setSynLong] = useState(initial?.synopsis_long || '')
  const [director, setDirector] = useState(initial?.director || channel.channel_name || '')
  const [cast, setCast] = useState(initial?.cast || '')
  const [genres, setGenres] = useState<string[]>(initial?.genres || ['Drame'])
  const [status, setStatus] = useState<StudioTitle['status']>(initial?.status || 'published')
  const [rightsScope, setRightsScope] = useState<StudioTitle['rights_scope']>(initial?.rights_scope || 'world')
  const [accessTier, setAccessTier] = useState<StudioTitle['access_tier']>(initial?.access_tier || 'free')
  const [rentalPriceXof, setRentalPriceXof] = useState(initial?.rental_price_xof ? String(initial.rental_price_xof) : '')
  const [premiereAt, setPremiereAt] = useState(() => {
    if (!initial?.premiere_at) return ''
    try { return new Date(initial.premiere_at).toISOString().slice(0, 16) } catch { return '' }
  })

  const [posterUrl, setPosterUrl] = useState(initial?.poster_url || '')
  const [posterFile, setPosterFile] = useState<File | null>(null)
  const [backdropUrl, setBackdropUrl] = useState(initial?.backdrop_url || '')
  const [backdropFile, setBackdropFile] = useState<File | null>(null)
  const [mainVideoFile, setMainVideoFile] = useState<File | null>(null)
  const [mainVideoPreview, setMainVideoPreview] = useState('')
  const [mainWebSeedUrl, setMainWebSeedUrl] = useState('')
  const [mainYoutubeId, setMainYoutubeId] = useState('')
  const [mainUploadedAsset, setMainUploadedAsset] = useState<{ storage_path: string; size_bytes: number; mime: string } | null>(null)
  const [torrentOpen, setTorrentOpen] = useState(false)
  const [subFile, setSubFile] = useState<File | null>(null)
  const [subLang, setSubLang] = useState('fr')
  const [aiSubBusy, setAiSubBusy] = useState(false)
  const [aiSubMsg, setAiSubMsg] = useState('')
  const [dragOver, setDragOver] = useState<string | null>(null)

  const [episodes, setEpisodes] = useState<EpisodeDraft[]>(
    initial?.episodes?.length
      ? initial.episodes
      : [{ localId: 'ep-1', season: 1, number: 1, title: 'Épisode 1', synopsis: '', duration_min: 45, intro_end_sec: 75 }]
  )

  const [busy, setBusy] = useState(false)
  const [progressPct, setProgressPct] = useState(0)
  const [statusMsg, setStatusMsg] = useState('')
  const [ytImportUrl, setYtImportUrl] = useState('')
  const [ytImportBusy, setYtImportBusy] = useState(false)
  const [ytImportMsg, setYtImportMsg] = useState('')
  const [ytImportErr, setYtImportErr] = useState('')
  const [ytDeliveryMode, setYtDeliveryMode] = useState<'embed' | 'download_r2'>('embed')
  const [ytRightsBasis, setYtRightsBasis] = useState<YoutubeRightsBasis>('own_channel')
  const [ytRightsConfirmed, setYtRightsConfirmed] = useState(false)
  const [ytTransferBusy, setYtTransferBusy] = useState(false)
  const [ytTransferStatus, setYtTransferStatus] = useState('')
  const [batchSummary, setBatchSummary] = useState('')

  const handleBatchEpisodeFiles = (fileList: FileList | File[] | null | undefined) => {
    const incoming = Array.from(fileList || []).filter(isVideoFile)
    if (!incoming.length) return

    const unassigned = episodes.filter(e => !e.file && !e.hasUploadedVideo)
    const pool = unassigned.length > 0 ? unassigned : episodes
    const assignments = matchFilesToEpisodes(
      incoming,
      pool.map(e => ({ idKey: e.localId, season: e.season, number: e.number, title: e.title })),
      { allowCreateExtra: true }
    )

    const assignedMap = new Map<string, File>()
    const extraDrafts: EpisodeDraft[] = []
    const durationTargets: { idKey: string; file: File }[] = []

    assignments.forEach((a, idx) => {
      if (a.targetIdKey) {
        assignedMap.set(a.targetIdKey, a.file)
        durationTargets.push({ idKey: a.targetIdKey, file: a.file })
      } else {
        const newId = `ep-batch-${Date.now()}-${idx}`
        extraDrafts.push({
          localId: newId,
          season: a.inferredSeason,
          number: a.inferredNumber,
          title: a.inferredTitle,
          synopsis: '',
          duration_min: +dur || 20,
          intro_end_sec: 0,
          file: a.file,
          videoPreviewUrl: URL.createObjectURL(a.file)
        })
        durationTargets.push({ idKey: newId, file: a.file })
      }
    })

    setType('series')
    setEpisodes(prev => {
      const updated = prev.map(ep => {
        const f = assignedMap.get(ep.localId)
        return f ? { ...ep, file: f, videoPreviewUrl: URL.createObjectURL(f) } : ep
      })
      return [...updated, ...extraDrafts].sort((a, b) => (a.season - b.season) || (a.number - b.number))
    })

    const count = assignments.length
    setBatchSummary(`✓ ${count} vidéo${count > 1 ? 's' : ''} triée${count > 1 ? 's' : ''} et associée${count > 1 ? 's' : ''} automatiquement aux épisodes.`)

    // Détection automatique de la durée réelle de chaque fichier vidéo
    durationTargets.forEach(({ idKey, file }) => {
      probeVideoDurationMin(file).then(mins => {
        if (!mins) return
        setEpisodes(list => list.map(ep => ep.localId === idKey ? { ...ep, duration_min: mins } : ep))
      })
    })
  }

  const runYoutubePrefill = async () => {
    if (!ytImportUrl.trim()) return
    setYtImportBusy(true); setYtImportErr(''); setYtImportMsg(''); setBatchSummary(''); setYtTransferStatus('')
    const r = await apiPost<{ preview: any; error?: string }>('/api/studio?action=import-youtube-preview', { url: ytImportUrl.trim() })
    setYtImportBusy(false)
    if (!r.ok || !r.data.preview) {
      setYtImportErr(r.data.error || 'Impossible d’analyser ce lien YouTube.')
      return
    }
    const p = r.data.preview
    const nextType: StudioTitle['type'] = ['series', 'film', 'doc', 'short'].includes(p.type) ? p.type : 'short'
    setType(nextType)
    if (p.title) setTitle(p.title)
    if (p.synopsis_short) setSynShort(p.synopsis_short)
    if (p.synopsis_long) setSynLong(p.synopsis_long)
    if (p.year) setYear(String(p.year))
    if (p.duration_min) setDur(String(p.duration_min))
    if (p.director) setDirector(p.director)
    if (p.poster_url) { setPosterFile(null); setPosterUrl(p.poster_url) }
    if (p.backdrop_url) { setBackdropFile(null); setBackdropUrl(p.backdrop_url) }
    setYtDeliveryMode('embed')
    setYtRightsBasis(p.isCreativeCommons ? 'cc_by' : 'own_channel')
    setYtRightsConfirmed(Boolean(p.isCreativeCommons))

    const epsCount = Array.isArray(p.episodes) ? p.episodes.length : 0
    if (epsCount > 0) {
      setMainYoutubeId('')
      setEpisodes(p.episodes.map((ep: any, idx: number) => ({
        localId: `ep-imp-${Date.now()}-${idx}`,
        season: Number(ep.season) || 1,
        number: Number(ep.number) || (idx + 1),
        title: ep.title || `Épisode ${idx + 1}`,
        synopsis: ep.synopsis || '',
        duration_min: Number(ep.duration_min) || 20,
        intro_end_sec: 0,
        youtubeId: ep.videoId || undefined
      })))
      setYtImportMsg(`Fiche, affiche et ${epsCount} épisode${epsCount > 1 ? 's' : ''} prêts ! La lecture intégrée est active par défaut, ou choisissez l’hébergement direct sur Kora ci-dessous.`)
    } else {
      setMainYoutubeId(p.videoId || '')
      setYtImportMsg('Fiche, affiche et lecture intégrée YouTube prêtes ! Vous pouvez publier immédiatement ou transférer la vidéo sur Kora ci-dessous.')
    }
  }

  const runStudioYoutubeHostingTransfer = async () => {
    if (!ytRightsConfirmed) {
      setYtImportErr('Confirmez que la vidéo appartient à votre chaîne ou est sous licence CC-BY avant de lancer l’hébergement sur Kora.')
      return
    }
    setYtImportErr('')
    setYtTransferBusy(true)

    if (type !== 'series' && mainYoutubeId) {
      setYtTransferStatus(`Téléchargement & envoi sur Kora de « ${title} »…`)
      const tr = await transferYoutubeVideoToKora(
        '/api/studio',
        { videoId: mainYoutubeId, title, rightsBasis: ytRightsBasis, rightsConfirmed: true },
        (pct, _spd, q) => setYtTransferStatus(`Téléchargement & hébergement sur Kora (${q}) : ${pct}%…`)
      )
      setYtTransferBusy(false)
      if (!tr.ok) {
        setYtTransferStatus('')
        setYtImportErr(tr.error)
        return
      }
      setMainUploadedAsset({ storage_path: tr.storagePath, size_bytes: tr.sizeBytes, mime: 'video/mp4' })
      setYtTransferStatus(`✓ Vidéo hébergée directement sur Kora (${tr.qualityLabel}). Vous pouvez publier !`)
      return
    }

    const targets = episodes.filter(e => e.youtubeId && !e.uploadedStoragePath && !e.file)
    if (!targets.length) {
      setYtTransferBusy(false)
      setYtTransferStatus('Tous les épisodes disposent déjà d’une vidéo hébergée sur Kora.')
      return
    }

    let okCount = 0
    for (let i = 0; i < targets.length; i++) {
      const ep = targets[i]
      setYtTransferStatus(`Épisode ${i + 1} / ${targets.length} (S${ep.season}E${ep.number} — ${ep.title}) : préparation…`)
      const tr = await transferYoutubeVideoToKora(
        '/api/studio',
        {
          videoId: ep.youtubeId!,
          title: `S${ep.season}E${ep.number}-${ep.title}`,
          rightsBasis: ytRightsBasis,
          rightsConfirmed: true
        },
        (pct, _spd, q) => setYtTransferStatus(`Épisode ${i + 1} / ${targets.length} (${q}) : ${pct}% transféré sur Kora…`)
      )
      if (tr.ok) {
        okCount++
        setEpisodes(list =>
          list.map(x =>
            x.localId === ep.localId
              ? {
                  ...x,
                  hasUploadedVideo: true,
                  uploadedStoragePath: tr.storagePath,
                  sizeBytes: tr.sizeBytes,
                  mime: 'video/mp4'
                }
              : x
          )
        )
      }
    }
    setYtTransferBusy(false)
    setYtTransferStatus(
      okCount > 0
        ? `✓ ${okCount} / ${targets.length} épisode(s) téléchargé(s) et hébergé(s) directement sur Kora !`
        : 'YouTube bloque l’extraction directe depuis les serveurs cloud Vercel sur cette vidéo : la lecture intégrée YouTube reste active, ou glissez vos fichiers MP4 ci-dessous.'
    )
  }

  const handleCoverFile = async (file: File | undefined, kind: 'poster' | 'backdrop') => {
    if (!file || !file.type.startsWith('image/')) return
    const dataUrl = await readFileAsDataUrl(file)
    if (kind === 'poster') { setPosterFile(file); setPosterUrl(dataUrl) }
    else { setBackdropFile(file); setBackdropUrl(dataUrl) }
  }

  const handleMainVideo = (file: File | undefined) => {
    if (!file || !isVideoFile(file)) return
    setMainVideoFile(file)
    setMainVideoPreview(URL.createObjectURL(file))
  }

  const applyTorrentPayload = (p: StudioTorrentApplyPayload) => {
    setTitle(p.title)
    setType(p.type)
    setYear(String(p.year || new Date().getFullYear()))
    setDur(String(p.duration_min || 45))
    if (p.country) setCountry(p.country)
    if (p.director) setDirector(p.director)
    if (p.genres?.length) setGenres(p.genres)
    setSynShort(p.synopsis_short || '')
    setSynLong(p.synopsis_long || '')
    if (p.poster_url) {
      setPosterFile(null)
      setPosterUrl(p.poster_url)
      if (!backdropUrl) {
        setBackdropFile(null)
        setBackdropUrl(p.poster_url)
      }
    }
    setMainWebSeedUrl(p.mainWebSeedUrl || '')
    if (p.mainUploadedStoragePath) {
      setMainUploadedAsset({
        storage_path: p.mainUploadedStoragePath,
        size_bytes: p.mainUploadedSizeBytes || 0,
        mime: p.mainUploadedMime || 'video/mp4'
      })
    }
    if (p.mainVideoFile) {
      setMainVideoFile(p.mainVideoFile)
      setMainVideoPreview(URL.createObjectURL(p.mainVideoFile))
    }
    if (p.type === 'series' && p.episodes.length > 0) {
      setEpisodes(p.episodes.map((ep, idx) => ({
        localId: `ep-tor-${Date.now()}-${idx}`,
        season: ep.season,
        number: ep.number,
        title: ep.title,
        synopsis: ep.synopsis || '',
        duration_min: ep.duration_min || 42,
        intro_end_sec: 75,
        file: ep.videoFile || undefined,
        videoPreviewUrl: ep.videoFile ? URL.createObjectURL(ep.videoFile) : undefined,
        hasUploadedVideo: Boolean(ep.uploadedStoragePath),
        uploadedStoragePath: ep.uploadedStoragePath || undefined,
        mime: ep.mime || 'video/mp4',
        webSeedUrl: ep.webSeedUrl || undefined,
        sizeBytes: ep.sizeBytes || 0
      })))
    }
    setTorrentOpen(false)
    setYtImportMsg('Fiche, page de couverture et vidéos téléchargées via les seeds prêtes dans l’assistant Studio !')
  }

  const addEpisodeRow = (seasonNum?: number) => {
    const targetSeason = seasonNum ?? (episodes.length ? episodes[episodes.length - 1].season : 1)
    const countInSeason = episodes.filter(e => e.season === targetSeason).length
    setEpisodes(list => [...list, {
      localId: 'ep-' + Date.now() + '-' + list.length,
      season: targetSeason,
      number: countInSeason + 1,
      title: `Épisode ${countInSeason + 1}`,
      synopsis: '',
      duration_min: +dur || 45,
      intro_end_sec: 75
    }])
  }

  const addNewSeason = () => {
    const nextSeason = episodes.length ? Math.max(...episodes.map(e => e.season)) + 1 : 1
    addEpisodeRow(nextSeason)
  }

  const updateEpisode = (localId: string, patch: Partial<EpisodeDraft>) => {
    setEpisodes(list => list.map(e => e.localId === localId ? { ...e, ...patch } : e))
  }

  const removeEpisode = (localId: string) => {
    setEpisodes(list => list.filter(e => e.localId !== localId))
  }

  const uploadSignedAsset = async (
    bucket: 'posters' | 'videos',
    prefix: string,
    file: File,
    onPct?: (pct: number) => void
  ) => {
    const sign = await apiPost<{ signedUrl: string; path: string; publicUrl?: string }>('/api/studio?action=sign-upload', {
      bucket, prefix, fileName: file.name, mime: file.type || (bucket === 'videos' ? 'video/mp4' : 'image/jpeg'), sizeBytes: file.size
    })
    if (!sign.ok || !sign.data.signedUrl) throw new Error(sign.data.error || 'Impossible de préparer le téléversement.')
    const up = await uploadFileToSignedUrl(sign.data.signedUrl, file, onPct)
    if (!up.ok) throw new Error(up.error || 'Échec du téléversement.')
    return { path: sign.data.path, publicUrl: sign.data.publicUrl || '' }
  }

  const publish = async () => {
    if (!title.trim()) { setStatusMsg('Donnez un titre à votre série ou film.'); setStep(2); return }
    const hasCover = !!posterFile || (posterUrl.trim().length > 0 && posterUrl.startsWith('http'))
    if (status === 'published' && !hasCover) {
      setStatusMsg('Une page de couverture (affiche 2:3) est obligatoire pour publier sur Kora.')
      setStep(1)
      return
    }

    setBusy(true); setProgressPct(15); setStatusMsg('Préparation de la mise en ligne…')

    try {
      let finalPoster = posterUrl.startsWith('http') ? posterUrl : ''
      let finalBackdrop = backdropUrl.startsWith('http') ? backdropUrl : ''

      if (posterFile) {
        setStatusMsg('Envoi de la page de couverture…'); setProgressPct(28)
        const res = await uploadSignedAsset('posters', 'poster', posterFile)
        finalPoster = res.publicUrl
      }
      if (backdropFile) {
        setStatusMsg('Envoi de la bannière…'); setProgressPct(42)
        const res = await uploadSignedAsset('posters', 'backdrop', backdropFile)
        finalBackdrop = res.publicUrl
      }

      if (status === 'published' && !finalPoster) {
        throw new Error('La page de couverture est obligatoire pour publier.')
      }

      // Upload des vidéos (film ou épisodes) avant enregistrement final côté serveur
      let mainVideoAsset: { storage_path: string; size_bytes: number; mime: string } | undefined
      const epPayloads = []

      if (type === 'series') {
        for (let i = 0; i < episodes.length; i++) {
          const ep = episodes[i]
          let videoAsset: { storage_path: string; size_bytes: number; mime: string } | undefined
          if (ep.file) {
            const sizeMo = Math.max(1, Math.round(ep.file.size / 1048576))
            setStatusMsg(`Envoi vidéo S${ep.season}E${ep.number} (0% · ${sizeMo} Mo)…`)
            const up = await uploadSignedAsset('videos', `ep-s${ep.season}e${ep.number}`, ep.file, pct => {
              setStatusMsg(`Envoi vidéo S${ep.season}E${ep.number} (${pct}% · ${sizeMo} Mo)…`)
              setProgressPct(45 + Math.round(((i + pct / 100) / Math.max(1, episodes.length)) * 40))
            })
            videoAsset = { storage_path: up.path, size_bytes: ep.file.size, mime: ep.file.type || 'video/mp4' }
          } else if (ep.uploadedStoragePath) {
            videoAsset = {
              storage_path: ep.uploadedStoragePath,
              size_bytes: ep.sizeBytes || 0,
              mime: ep.mime || 'video/mp4'
            }
          }
          epPayloads.push({
            localId: ep.localId,
            dbId: ep.dbId,
            season: ep.season,
            number: ep.number,
            title: ep.title,
            synopsis: ep.synopsis,
            duration_min: ep.duration_min,
            intro_end_sec: ep.intro_end_sec,
            youtubeId: ep.youtubeId,
            webSeedUrl: ep.webSeedUrl,
            sizeBytes: ep.sizeBytes,
            videoAsset
          })
          setProgressPct(45 + Math.round(((i + 1) / Math.max(1, episodes.length)) * 35))
        }
      } else if (mainVideoFile) {
        const sizeMo = Math.max(1, Math.round(mainVideoFile.size / 1048576))
        setStatusMsg(`Envoi de la vidéo (0% · ${sizeMo} Mo)…`); setProgressPct(45)
        const up = await uploadSignedAsset('videos', 'film', mainVideoFile, pct => {
          setStatusMsg(`Envoi de la vidéo (${pct}% · ${sizeMo} Mo)…`)
          setProgressPct(45 + Math.round((pct / 100) * 40))
        })
        mainVideoAsset = { storage_path: up.path, size_bytes: mainVideoFile.size, mime: mainVideoFile.type || 'video/mp4' }
      } else if (mainUploadedAsset) {
        mainVideoAsset = mainUploadedAsset
      }

      setStatusMsg('Enregistrement de la fiche et du synopsis…'); setProgressPct(88)
      const saveRes = await apiPost('/api/studio?action=save-title', {
        id: initial?.id,
        title: title.trim(),
        type,
        year: +year || new Date().getFullYear(),
        duration_min: +dur || 45,
        country: country.trim() || 'Mali',
        original_language: origLang || 'fr',
        age_rating: age,
        synopsis_short: synShort,
        synopsis_long: synLong,
        director,
        cast,
        genres,
        status,
        rights_scope: rightsScope,
        access_tier: accessTier,
        rental_price_xof: rentalPriceXof.trim() ? (+rentalPriceXof || null) : (accessTier === 'rent' ? 1000 : null),
        premiere_at: premiereAt.trim() || null,
        poster_url: finalPoster,
        backdrop_url: finalBackdrop,
        episodes: epPayloads,
        mainVideoAsset,
        mainYoutubeId: mainYoutubeId || undefined,
        mainWebSeedUrl: mainWebSeedUrl || undefined
      })
      if (!saveRes.ok) throw new Error(saveRes.data.error || 'Erreur lors de la sauvegarde.')

      // Sous-titres par épisode (.vtt/.srt) pour les séries
      if (type === 'series' && saveRes.data?.id && Array.isArray(saveRes.data.episodes)) {
        const epSubTasks = episodes.filter(e => e.subFile)
        for (const ep of epSubTasks) {
          const mapped = saveRes.data.episodes.find((m: any) => m.localId === ep.localId)
          const epDbId = mapped?.dbId || ep.dbId
          if (!epDbId || !ep.subFile) continue
          setStatusMsg(`Synchronisation sous-titres S${ep.season}E${ep.number}…`)
          const vttText = await ep.subFile.text()
          const langCode = ep.subLang || 'fr'
          const label = LANGS.find(([c]) => c === langCode)?.[1] || 'Français'
          await apiPost('/api/subtitles?action=save', {
            titleId: saveRes.data.id,
            episodeId: epDbId,
            languageCode: langCode,
            languageLabel: label,
            content: vttText,
            offsetMs: 0,
            source: 'upload'
          })
        }
      }

      // Si un fichier de sous-titres .vtt/.srt a été joint, on l'enregistre et le synchronise automatiquement
      if (subFile && saveRes.data?.id) {
        setStatusMsg('Synchronisation des sous-titres…'); setProgressPct(95)
        const vttText = await subFile.text()
        const label = LANGS.find(([c]) => c === subLang)?.[1] || 'Français'
        const firstEpId = type === 'series' ? saveRes.data.episodes?.[0]?.dbId : undefined
        await apiPost('/api/subtitles?action=save', {
          titleId: saveRes.data.id,
          episodeId: firstEpId,
          languageCode: subLang,
          languageLabel: label,
          content: vttText,
          offsetMs: 0,
          source: 'upload'
        })
      }

      setProgressPct(100)
      setBusy(false)
      await onSaved({ title: title.trim(), status })
    } catch (err: any) {
      setBusy(false)
      setStatusMsg(err?.message || 'Erreur lors de la mise en ligne.')
    }
  }

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>{initial ? `Modifier « ${initial.title} »` : 'Mettre en ligne sur Kora Studio'}</h1>
          <p className="mu">Importez vos vidéos, votre page de couverture (obligatoire pour publier), votre synopsis et vos épisodes étape par étape.</p>
        </div>
        <button type="button" className="btn" onClick={onCancel}>Annuler</button>
      </div>

      <div className="stepper" role="tablist" aria-label="Étapes de mise en ligne">
        {([
          [1, 'Couverture & Fichiers'],
          [2, 'Détails & Synopsis'],
          [3, type === 'series' ? 'Saisons & Épisodes' : 'Vidéo principale'],
          [4, 'Visibilité & Publier']
        ] as [number, string][]).map(([n, label]) => (
          <button
            key={n}
            type="button"
            role="tab"
            aria-selected={step === n}
            className={'step-btn' + (step === n ? ' on' : step > n ? ' done' : '')}
            onClick={() => setStep(n)}
          >
            <span className="step-n">{step > n ? '✓' : n}</span>
            <span>{label}</span>
          </button>
        ))}
      </div>

      <div className="wizard-grid">
        <div className="panel form" style={{ maxWidth: 'none' }}>
          {step === 1 && (
            <>
              {!initial && (
                <div className="ep-studio-item" style={{ marginBottom: 8 }}>
                  <div className="ep-studio-head">
                    <strong><Icon n="magnet" s={16} /> Importer depuis un fichier .torrent (+ affiche & synopsis auto)</strong>
                    <button type="button" className="btn" onClick={() => setTorrentOpen(o => !o)}>
                      {torrentOpen ? 'Refermer' : 'Ouvrir l’import .torrent'}
                    </button>
                  </div>
                  <p className="mu" style={{ fontSize: '0.84rem' }}>
                    Chargez un fichier <code>.torrent</code> : Kora télécharge directement les épisodes contenus dans le torrent via les seeds, les téléverse sur la plateforme et récupère automatiquement la couverture et le synopsis.
                  </p>
                  {torrentOpen && (
                    <TorrentAndMetadataImporter
                      mode="studio"
                      onStudioApply={applyTorrentPayload}
                      onStudioPublished={onSaved}
                    />
                  )}
                </div>
              )}

              {!initial && (
                <div className="ep-studio-item" style={{ marginBottom: 4 }}>
                  <div className="ep-studio-head">
                    <strong>Import Express depuis YouTube (vidéo ou playlist)</strong>
                  </div>
                  <p className="mu" style={{ fontSize: '0.84rem' }}>
                    Collez le lien d’une de vos vidéos ou playlists YouTube pour pré-remplir la couverture, le titre, le synopsis et les épisodes.
                  </p>
                  <div className="inline" style={{ margin: 0 }}>
                    <input
                      className="field"
                      value={ytImportUrl}
                      onChange={e => setYtImportUrl(e.target.value)}
                      placeholder="https://www.youtube.com/watch?v=... ou playlist"
                      aria-label="Lien YouTube à pré-remplir"
                    />
                    <button type="button" className="btn p" disabled={ytImportBusy || !ytImportUrl.trim()} onClick={runYoutubePrefill}>
                      <Icon n="sparkles" s={16} />
                      {ytImportBusy ? 'Analyse…' : 'Importer'}
                    </button>
                  </div>
                  {ytImportMsg && <p className="status-box" role="status">{ytImportMsg}</p>}
                  {ytImportErr && <p className="err-msg" role="alert">{ytImportErr}</p>}

                  {(mainYoutubeId || episodes.some(e => e.youtubeId)) && (
                    <div className="form" style={{ maxWidth: 'none', marginTop: 8 }}>
                      <div className="chips" role="radiogroup" aria-label="Mode YouTube Studio" style={{ flexWrap: 'wrap', overflowX: 'visible' }}>
                        <button
                          type="button"
                          className={'chip' + (ytDeliveryMode === 'embed' ? ' on' : '')}
                          onClick={() => setYtDeliveryMode('embed')}
                        >
                          Lecture intégrée dans Kora (par défaut)
                        </button>
                        <button
                          type="button"
                          className={'chip' + (ytDeliveryMode === 'download_r2' ? ' on' : '')}
                          onClick={() => setYtDeliveryMode('download_r2')}
                        >
                          Télécharger & héberger sur Kora (ma chaîne / CC-BY)
                        </button>
                      </div>

                      {ytDeliveryMode === 'download_r2' && (
                        <div className="form" style={{ maxWidth: 'none' }}>
                          <label>Cadre d’autorisation
                            <Select value={ytRightsBasis} onChange={e => setYtRightsBasis(e.target.value === 'cc_by' ? 'cc_by' : 'own_channel')}>
                              <option value="own_channel">Cette vidéo ou playlist provient de ma propre chaîne YouTube</option>
                              <option value="cc_by">Œuvre sous licence Creative Commons (CC-BY)</option>
                            </Select>
                          </label>
                          <label className="chk" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <input type="checkbox" checked={ytRightsConfirmed} onChange={e => setYtRightsConfirmed(e.target.checked)} />
                            <span>Je certifie détenir les droits de diffusion ou utiliser une œuvre CC-BY autorisant l’hébergement sur Kora.</span>
                          </label>
                          <div className="btns flush">
                            <button type="button" className="btn p" disabled={ytTransferBusy} onClick={runStudioYoutubeHostingTransfer}>
                              <Icon n="upload" s={16} />
                              {ytTransferBusy ? 'Transfert vers Kora en cours…' : 'Télécharger depuis YouTube & héberger sur Kora'}
                            </button>
                          </div>
                        </div>
                      )}
                      {ytTransferStatus && <p className="status-box" role="status">{ytTransferStatus}</p>}
                    </div>
                  )}

                  {(ytImportMsg || (type === 'series' && episodes.length > 1)) && (
                    type === 'series' ? (
                      <div className="form" style={{ marginTop: 6 }}>
                        <div
                          className={'dropzone compact' + (dragOver === 'batch-step1' ? ' drag' : '')}
                          onDragOver={e => { e.preventDefault(); setDragOver('batch-step1') }}
                          onDragLeave={() => setDragOver(null)}
                          onDrop={e => { e.preventDefault(); setDragOver(null); handleBatchEpisodeFiles(e.dataTransfer.files) }}
                        >
                          <input
                            type="file"
                            multiple
                            accept="video/mp4,video/webm,video/quicktime"
                            onChange={e => { handleBatchEpisodeFiles(e.target.files); e.target.value = '' }}
                            aria-label="Téléverser tous les épisodes d’un coup"
                          />
                          <div className="drop-icon"><Icon n="upload" s={22} /></div>
                          <strong>Téléversement groupé de tous les épisodes (tri automatique)</strong>
                          <span className="mu">Sélectionnez ou glissez tous vos fichiers MP4/WebM/MOV d’un coup : Kora les trie et les relie à chaque épisode.</span>
                        </div>

                        {batchSummary && <p className="status-box" role="status">{batchSummary}</p>}

                        {episodes.some(e => e.file) && (
                          <>
                            <div className="batch-match-list">
                              {episodes.map(ep => (
                                <div key={ep.localId} className="batch-match-row">
                                  <div className="batch-match-title">
                                    <span className="pill-accent">S{ep.season}·E{ep.number}</span>
                                    <span>{ep.title}</span>
                                  </div>
                                  {ep.file ? (
                                    <span className="pill-ok">✓ {ep.file.name} ({Math.max(1, Math.round(ep.file.size / 1048576))} Mo)</span>
                                  ) : (
                                    <span className="mu">En attente</span>
                                  )}
                                </div>
                              ))}
                            </div>
                            <div className="btns flush">
                              <button type="button" className="btn p" onClick={() => { setStatusMsg(''); setStep(4) }}>
                                Aller directement publier (Étape 4) →
                              </button>
                              <button type="button" className="btn" onClick={() => { setStatusMsg(''); setStep(3) }}>
                                Ajuster les épisodes (Étape 3)
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    ) : (
                      <div className="form" style={{ marginTop: 6 }}>
                        <div
                          className={'dropzone compact' + (dragOver === 'main-step1' ? ' drag' : '')}
                          onDragOver={e => { e.preventDefault(); setDragOver('main-step1') }}
                          onDragLeave={() => setDragOver(null)}
                          onDrop={e => { e.preventDefault(); setDragOver(null); handleMainVideo(e.dataTransfer.files?.[0]) }}
                        >
                          <input type="file" accept="video/mp4,video/webm,video/quicktime" onChange={e => handleMainVideo(e.target.files?.[0])} aria-label="Téléverser la vidéo principale" />
                          <strong>{mainVideoFile ? `✓ ${mainVideoFile.name}` : 'Joindre directement le fichier vidéo (facultatif ici)'}</strong>
                          <span className="mu">MP4, WebM ou MOV</span>
                        </div>
                        {mainVideoFile && (
                          <div className="btns flush">
                            <button type="button" className="btn p" onClick={() => { setStatusMsg(''); setStep(4) }}>
                              Aller directement publier (Étape 4) →
                            </button>
                          </div>
                        )}
                      </div>
                    )
                  )}
                </div>
              )}

              <h2>1. Page de couverture & bannière</h2>
              <div className="inline">
                <label>Format de l’œuvre
                  <Select value={type} onChange={e => setType(e.target.value as StudioTitle['type'])}>
                    <option value="series">Série (avec saisons & épisodes)</option>
                    <option value="film">Film</option>
                    <option value="doc">Documentaire</option>
                    <option value="short">Court-métrage</option>
                  </Select>
                </label>
              </div>

              <div
                className={'dropzone' + (dragOver === 'poster' ? ' drag' : '')}
                onDragOver={e => { e.preventDefault(); setDragOver('poster') }}
                onDragLeave={() => setDragOver(null)}
                onDrop={e => { e.preventDefault(); setDragOver(null); handleCoverFile(e.dataTransfer.files?.[0], 'poster') }}
              >
                <input type="file" accept="image/jpeg,image/png,image/webp" onChange={e => handleCoverFile(e.target.files?.[0], 'poster')} aria-label="Téléverser la page de couverture" />
                <div className="drop-icon"><Icon n="image" s={24} /></div>
                <strong>Glissez-déposez votre page de couverture (Affiche 2:3 · obligatoire)</strong>
                <span className="mu">JPG, PNG ou WebP · 5 Mo max · cliquez ou déposez ici</span>
                {posterFile && <span className="pill-ok">{posterFile.name}</span>}
              </div>

              <div
                className={'dropzone compact' + (dragOver === 'backdrop' ? ' drag' : '')}
                onDragOver={e => { e.preventDefault(); setDragOver('backdrop') }}
                onDragLeave={() => setDragOver(null)}
                onDrop={e => { e.preventDefault(); setDragOver(null); handleCoverFile(e.dataTransfer.files?.[0], 'backdrop') }}
              >
                <input type="file" accept="image/jpeg,image/png,image/webp" onChange={e => handleCoverFile(e.target.files?.[0], 'backdrop')} aria-label="Téléverser la bannière 16:9" />
                <strong>Bannière grand écran 16:9 (facultatif)</strong>
                <span className="mu">Affichée en haut de la fiche et en carrousel d’accueil</span>
                {backdropFile && <span className="pill-ok">{backdropFile.name}</span>}
              </div>

              {!busy && statusMsg && <p className="err-msg" role="alert">{statusMsg}</p>}

              <div className="btns">
                <button type="button" className="btn p" onClick={() => { setStatusMsg(''); setStep(2) }}>Continuer vers Détails & Synopsis →</button>
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <h2>2. Titre, synopsis & métadonnées</h2>
              <label>Titre de votre {TYPE_LABELS[type].toLowerCase()} *
                <input className="field" required value={title} onChange={e => setTitle(e.target.value)} placeholder="Ex. Les Étoiles du Niger" />
              </label>
              <label>Accroche courte ({synShort.length}/180)
                <input className="field" maxLength={180} value={synShort} onChange={e => setSynShort(e.target.value)} placeholder="Une phrase forte qui donne envie de regarder…" />
              </label>
              <label>Synopsis complet
                <textarea className="field" rows={5} value={synLong} onChange={e => setSynLong(e.target.value)} placeholder="Décrivez l’univers, les personnages et les enjeux de votre œuvre…" />
              </label>
              <div className="inline">
                <label>Pays<Select value={country} onChange={e => setCountry(e.target.value)}>{COUNTRIES.map(c => <option key={c}>{c}</option>)}</Select></label>
                <label>Langue originale<Select value={origLang} onChange={e => setOrigLang(e.target.value)}>{LANGS.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</Select></label>
                <label>Année<input className="field narrow" inputMode="numeric" value={year} onChange={e => setYear(e.target.value)} /></label>
                <label>Âge<Select value={age} onChange={e => setAge(e.target.value)}>{AGES.map(a => <option key={a}>{a}</option>)}</Select></label>
                <label>Durée (min)<input className="field narrow" inputMode="numeric" value={dur} onChange={e => setDur(e.target.value)} /></label>
              </div>
              <label>Réalisation<input className="field" value={director} onChange={e => setDirector(e.target.value)} placeholder="Nom du réalisateur ou de la réalisatrice" /></label>
              <label>Distribution (séparée par des virgules)<input className="field" value={cast} onChange={e => setCast(e.target.value)} placeholder="Ex. Awa Diakité, Moussa Keïta" /></label>
              <div>
                <small className="mu" style={{ display: 'block', marginBottom: 6 }}>Genres</small>
                <div className="chips">
                  {GENRES.map(g => (
                    <button key={g} type="button" className={'chip' + (genres.includes(g) ? ' on' : '')} onClick={() => setGenres(gs => gs.includes(g) ? gs.filter(x => x !== g) : [...gs, g])}>
                      {g}
                    </button>
                  ))}
                </div>
              </div>
              {!busy && statusMsg && <p className="err-msg" role="alert">{statusMsg}</p>}
              <div className="btns">
                <button type="button" className="btn" onClick={() => setStep(1)}>← Retour</button>
                <button type="button" className="btn p" onClick={() => { setStatusMsg(''); setStep(3) }}>
                  Continuer vers {type === 'series' ? 'Saisons & Épisodes' : 'la vidéo'} →
                </button>
              </div>
            </>
          )}

          {step === 3 && (
            type === 'series' ? (
              <>
                <div className="panel-head">
                  <h2>3. Saisons & Épisodes ({episodes.length})</h2>
                  <div className="btns flush">
                    <button type="button" className="btn" onClick={() => addEpisodeRow()}><Icon n="plus" s={16} />+ Épisode</button>
                    <button type="button" className="btn" onClick={addNewSeason}><Icon n="plus" s={16} />+ Nouvelle saison</button>
                  </div>
                </div>
                <p className="mu">Déposez tous vos épisodes d’un coup ci-dessous pour les trier automatiquement, ou ajustez chaque épisode un par un.</p>
                <div
                  className={'dropzone compact' + (dragOver === 'batch-step3' ? ' drag' : '')}
                  onDragOver={e => { e.preventDefault(); setDragOver('batch-step3') }}
                  onDragLeave={() => setDragOver(null)}
                  onDrop={e => { e.preventDefault(); setDragOver(null); handleBatchEpisodeFiles(e.dataTransfer.files) }}
                >
                  <input
                    type="file"
                    multiple
                    accept="video/mp4,video/webm,video/quicktime"
                    onChange={e => { handleBatchEpisodeFiles(e.target.files); e.target.value = '' }}
                    aria-label="Déposer tous les épisodes d’un coup"
                  />
                  <div className="drop-icon"><Icon n="upload" s={22} /></div>
                  <strong>Déposer tous les épisodes d’un coup (tri automatique)</strong>
                  <span className="mu">Sélectionnez tous vos fichiers MP4/WebM/MOV en une seule fois — triés automatiquement par numéro, titre ou ordre naturel</span>
                </div>
                {batchSummary && <p className="status-box" role="status">{batchSummary}</p>}
                {episodes.map(ep => (
                  <div key={ep.localId} className="ep-studio-item">
                    <div className="ep-studio-head">
                      <span className="pill-accent">Saison {ep.season} · Épisode {ep.number}</span>
                      {episodes.length > 1 && <button type="button" className="lnk small-lnk" onClick={() => removeEpisode(ep.localId)}>Supprimer</button>}
                    </div>
                    <div className="inline" style={{ margin: 0 }}>
                      <label>Titre de l’épisode
                        <input className="field" value={ep.title} onChange={e => updateEpisode(ep.localId, { title: e.target.value })} />
                      </label>
                      <label>Durée (min)
                        <input className="field narrow" inputMode="numeric" value={ep.duration_min} onChange={e => updateEpisode(ep.localId, { duration_min: +e.target.value || 45 })} />
                      </label>
                      <label>Fin d’intro (sec)
                        <input className="field narrow" inputMode="numeric" value={ep.intro_end_sec} onChange={e => updateEpisode(ep.localId, { intro_end_sec: +e.target.value || 0 })} />
                      </label>
                    </div>
                    <label>Synopsis de l’épisode
                      <textarea className="field" rows={2} value={ep.synopsis} onChange={e => updateEpisode(ep.localId, { synopsis: e.target.value })} placeholder="Résumé de cet épisode…" />
                    </label>
                    <div className="dropzone compact">
                      <input
                        type="file"
                        accept="video/*,.mkv,.m4v"
                        onChange={e => {
                          const f = e.target.files?.[0]
                          if (f) updateEpisode(ep.localId, { file: f, videoPreviewUrl: URL.createObjectURL(f) })
                        }}
                        aria-label={`Fichier vidéo S${ep.season} E${ep.number}`}
                      />
                      {ep.file ? (
                        <span className="pill-ok">Vidéo sélectionnée : {ep.file.name} ({Math.max(1, Math.round(ep.file.size / 1048576))} Mo)</span>
                      ) : ep.hasUploadedVideo || ep.webSeedUrl ? (
                        <span className="pill-ok">{ep.webSeedUrl ? 'Flux vidéo direct issu du .torrent prêt' : 'Vidéo déjà en ligne'} · cliquez pour remplacer</span>
                      ) : (
                        <>
                          <strong>Déposez ou choisissez la vidéo de l’épisode</strong>
                          <span className="mu">Formats acceptés : MP4, MKV, WebM ou MOV</span>
                        </>
                      )}
                    </div>

                    <div className="btns flush" style={{ marginTop: 8, alignItems: 'center' }}>
                      <Select
                        value={ep.subLang || 'fr'}
                        onChange={e => updateEpisode(ep.localId, { subLang: e.target.value })}
                        aria-label={`Langue sous-titres S${ep.season}E${ep.number}`}
                        style={{ minHeight: 34, minWidth: 130 }}
                      >
                        {LANGS.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
                      </Select>
                      <label className="btn" style={{ cursor: 'pointer', minHeight: 34, padding: '5px 10px', fontSize: '0.82rem' }}>
                        <Icon n="captions" s={15} />
                        <span>{ep.subFile ? `Sous-titres : ${ep.subFile.name}` : 'Sous-titres (.vtt/.srt)'}</span>
                        <input
                          type="file"
                          accept=".vtt,.srt,text/vtt,text/plain"
                          style={{ display: 'none' }}
                          onChange={e => updateEpisode(ep.localId, { subFile: e.target.files?.[0] || null })}
                        />
                      </label>
                      {initial?.id && ep.dbId && (
                        <button
                          type="button"
                          className="btn"
                          style={{ minHeight: 34, padding: '5px 10px', fontSize: '0.82rem' }}
                          disabled={Boolean(ep.aiSubBusy)}
                          onClick={async () => {
                            const langCode = ep.subLang || 'fr'
                            const label = LANGS.find(([c]) => c === langCode)?.[1] || 'Français'
                            updateEpisode(ep.localId, { aiSubBusy: true, aiSubMsg: 'Synchronisation IA en cours…' })
                            const r = await apiPost<{ cues?: number; error?: string }>('/api/subtitles?action=generate', {
                              titleId: initial.id,
                              episodeId: ep.dbId,
                              languageCode: langCode,
                              languageLabel: label
                            })
                            updateEpisode(ep.localId, {
                              aiSubBusy: false,
                              aiSubMsg: r.ok ? `Sous-titres ${label} synchronisés (${r.data.cues || 0} répliques) !` : (r.data.error || 'Synchronisation indisponible.')
                            })
                          }}
                        >
                          <Icon n="sparkles" s={15} />
                          {ep.aiSubBusy ? 'Synchro…' : 'Synchro IA voix'}
                        </button>
                      )}
                    </div>
                    {ep.aiSubMsg && <small className="mu">{ep.aiSubMsg}</small>}
                  </div>
                ))}
                <div className="btns">
                  <button type="button" className="btn" onClick={() => setStep(2)}>← Retour</button>
                  <button type="button" className="btn p" onClick={() => setStep(4)}>Continuer vers Visibilité →</button>
                </div>
              </>
            ) : (
              <>
                <h2>3. Fichier vidéo principal</h2>
                <div
                  className={'dropzone' + (dragOver === 'video' ? ' drag' : '')}
                  onDragOver={e => { e.preventDefault(); setDragOver('video') }}
                  onDragLeave={() => setDragOver(null)}
                  onDrop={e => { e.preventDefault(); setDragOver(null); handleMainVideo(e.dataTransfer.files?.[0]) }}
                >
                  <input type="file" accept="video/mp4,video/webm,video/quicktime" onChange={e => handleMainVideo(e.target.files?.[0])} aria-label="Téléverser le fichier vidéo" />
                  <div className="drop-icon"><Icon n="upload" s={26} /></div>
                  <strong>Glissez-déposez votre fichier vidéo ici</strong>
                  <span className="mu">Formats acceptés : MP4, WebM ou MOV</span>
                  {mainVideoFile && <span className="pill-ok">{mainVideoFile.name} ({Math.max(1, Math.round(mainVideoFile.size / 1048576))} Mo)</span>}
                </div>
                {mainVideoPreview && (
                  <div className="preview-banner">
                    <video src={mainVideoPreview} controls playsInline />
                  </div>
                )}

                <div className="ep-studio-item">
                  <div className="ep-studio-head">
                    <strong>Sous-titres synchronisés</strong>
                    <Select value={subLang} onChange={e => setSubLang(e.target.value)} aria-label="Langue des sous-titres" style={{ minHeight: 36 }}>
                      {LANGS.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
                    </Select>
                  </div>
                  <div className="btns flush">
                    <label className="btn" style={{ cursor: 'pointer' }}>
                      <Icon n="upload" s={16} />
                      <span>{subFile ? `Fichier : ${subFile.name}` : 'Importer des sous-titres'}</span>
                      <input type="file" accept=".vtt,.srt,text/vtt,text/plain" style={{ display: 'none' }} onChange={e => setSubFile(e.target.files?.[0] || null)} />
                    </label>
                    {initial?.id && (
                      <button
                        type="button"
                        className="btn p"
                        disabled={aiSubBusy}
                        onClick={async () => {
                          setAiSubBusy(true); setAiSubMsg('Analyse de la voix et génération des sous-titres…')
                          const label = LANGS.find(([c]) => c === subLang)?.[1] || 'Français'
                          const r = await apiPost<{ cues: number }>('/api/subtitles?action=generate', {
                            titleId: initial.id,
                            languageCode: subLang,
                            languageLabel: label
                          })
                          setAiSubBusy(false)
                          setAiSubMsg(r.ok ? `Sous-titres ${label} synchronisés (${r.data.cues} répliques) !` : (r.data.error || 'Erreur IA.'))
                        }}
                      >
                        <Icon n="sparkles" s={16} />
                        {aiSubBusy ? 'Synchronisation…' : 'Synchroniser depuis la voix (IA)'}
                      </button>
                    )}
                  </div>
                  {aiSubMsg && <p className="status-box" role="status">{aiSubMsg}</p>}
                </div>

                <div className="btns">
                  <button type="button" className="btn" onClick={() => setStep(2)}>← Retour</button>
                  <button type="button" className="btn p" onClick={() => setStep(4)}>Continuer vers Visibilité →</button>
                </div>
              </>
            )
          )}

          {step === 4 && (
            <>
              <h2>4. Visibilité, droits & publication</h2>
              <div className="vis-cards" role="radiogroup" aria-label="Visibilité de publication">
                <button type="button" role="radio" aria-checked={status === 'published'} className={'vis-card' + (status === 'published' ? ' on' : '')} onClick={() => setStatus('published')}>
                  <strong>Publique (En ligne sur Kora)</strong>
                  <small className="mu">Visible immédiatement dans le catalogue Kora avec couverture et synopsis.</small>
                </button>
                <button type="button" role="radio" aria-checked={status === 'draft'} className={'vis-card' + (status === 'draft' ? ' on' : '')} onClick={() => setStatus('draft')}>
                  <strong>Brouillon (Privé)</strong>
                  <small className="mu">Visible uniquement dans votre espace Kora Studio jusqu’à publication.</small>
                </button>
              </div>

              <div className="inline">
                <label>Territoires de diffusion
                  <Select value={rightsScope} onChange={e => setRightsScope(e.target.value as any)}>
                    <option value="world">Monde entier & Diaspora</option>
                    <option value="west_africa">Afrique de l’Ouest uniquement</option>
                    <option value="mali">Mali uniquement</option>
                  </Select>
                </label>
                <label>Modèle d’accès & Monétisation
                  <Select value={accessTier} onChange={e => setAccessTier(e.target.value as any)}>
                    <option value="free">Gratuit avec publicité (revenus streaming)</option>
                    <option value="premium">Inclus dans Kora Premium & Pass</option>
                    <option value="rent">Avant-première à la séance (Location 48h · 70 % reversés)</option>
                  </Select>
                </label>
              </div>

              <div className="inline">
                <label>Prix location 48h en FCFA (facultatif)
                  <input
                    className="field"
                    inputMode="numeric"
                    value={rentalPriceXof}
                    onChange={e => setRentalPriceXof(e.target.value.replace(/[^\d]/g, ''))}
                    placeholder={accessTier === 'rent' ? '1000' : 'Ex. 500 FCFA hors abonnement'}
                  />
                </label>
                <label>Date d’avant-première événementielle (facultatif)
                  <input
                    className="field"
                    type="datetime-local"
                    value={premiereAt}
                    onChange={e => setPremiereAt(e.target.value)}
                  />
                </label>
              </div>

              {busy && (
                <div>
                  <p className="mu">{statusMsg}</p>
                  <div className="upload-bar"><span style={{ width: `${progressPct}%` }} /></div>
                </div>
              )}
              {!busy && statusMsg && <p className="err-msg" role="alert">{statusMsg}</p>}

              <div className="btns">
                <button type="button" className="btn" onClick={() => setStep(3)} disabled={busy}>← Retour</button>
                <button type="button" className="btn p" onClick={publish} disabled={busy}>
                  <Icon n="upload" s={18} />
                  {busy ? 'Mise en ligne…' : status === 'published' ? 'Publier sur Kora' : 'Enregistrer en brouillon'}
                </button>
              </div>
            </>
          )}
        </div>

        {/* Colonne droite : Simulateur mobile / aperçu TikTok Studio en direct */}
        <aside className="tt-phone-preview" aria-label="Aperçu en direct">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <strong style={{ fontSize: '0.88rem' }}>Aperçu spectateur en direct</strong>
            <span className="pill-accent">{TYPE_LABELS[type]}</span>
          </div>
          <div className="tt-phone-frame">
            <div className="tt-phone-notch" aria-hidden="true" />
            <div className="tt-phone-screen">
              {mainVideoPreview ? (
                <video src={mainVideoPreview} muted loop autoPlay playsInline />
              ) : posterUrl ? (
                <img src={posterUrl} alt="Aperçu couverture" />
              ) : null}
              <div className="tt-phone-scrim" aria-hidden="true" />
              <div className="tt-phone-meta">
                <span className="pill-spec" style={{ justifySelf: 'start' }}>{country} · {year} · {age}</span>
                <strong>{title || 'Titre de votre œuvre'}</strong>
                <p>{synShort || synLong.slice(0, 110) || 'Votre synopsis et votre affiche apparaîtront ici sur l’application Kora.'}</p>
              </div>
            </div>
          </div>
          <div className="tt-spec-strip" style={{ marginTop: 0 }}>
            <div className="tt-spec-box">
              <strong>Visibilité</strong>
              <span>{status === 'published' ? 'Publique sur Kora' : 'Brouillon privé'}</span>
            </div>
            <div className="tt-spec-box">
              <strong>Format & Épisodes</strong>
              <span>{type === 'series' ? `${Math.max(1, ...episodes.map(e => e.season))} saison(s) · ${episodes.length} ép.` : `${dur} min`}</span>
            </div>
          </div>
        </aside>
      </div>
    </section>
  )
}

function CreatorPayoutSection({ notify, onPayoutChange }: { notify: (msg: string, kind?: 'ok' | 'err' | 'info') => void; onPayoutChange?: () => void }) {
  const [countryIso, setCountryIso] = useState('ML')
  const [method, setMethod] = useState('orange_ml')
  const [msisdn, setMsisdn] = useState('')
  const [amount, setAmount] = useState('10000')
  const [desc, setDesc] = useState('Reversement revenus créateur Kora Studio')
  const [payouts, setPayouts] = useState<any[]>([])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  const activeCountry = SASPAY_COUNTRIES.find(c => c.iso === countryIso) || SASPAY_COUNTRIES[0]

  const loadPayouts = async () => {
    const r = await apiGet<{ payouts: any[] }>('/api/checkout?action=payouts')
    if (r.ok) setPayouts(r.data.payouts || [])
  }

  useEffect(() => { loadPayouts() }, [])

  const onCountryChange = (iso: string) => {
    setCountryIso(iso)
    const found = SASPAY_COUNTRIES.find(c => c.iso === iso)
    if (found?.networks[0]) {
      setMethod(found.networks[0].code)
    }
    setMsg('')
  }

  const submitPayout = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!msisdn.trim()) return
    setBusy(true); setMsg('')
    const r = await apiPost('/api/checkout?action=payout-init', {
      idempotencyKey: createIntentIdempotencyKey('payout'),
      country: countryIso,
      currency: activeCountry.currency,
      method,
      msisdn: msisdn.trim(),
      amount: amount.trim(),
      description: desc.trim()
    })
    setBusy(false)
    if (!r.ok) {
      setMsg(r.data.error || 'Retrait impossible.')
      return
    }
    const refId = r.data.payoutId || r.data.txId || ''
    setMsisdn('')
    setMsg(`Retrait Mobile Money initié via SasPay (${refId}). Le statut sera mis à jour automatiquement ou via « Vérifier ».`)
    notify('Demande de retrait initiée !', 'ok')
    loadPayouts()
    onPayoutChange?.()
  }

  const verifyOne = async (payoutId: string) => {
    setBusy(true)
    const r = await apiPost('/api/checkout?action=payout-verify', { payoutId })
    setBusy(false)
    if (!r.ok) {
      notify(r.data.error || 'Vérification impossible.', 'err')
      return
    }
    const st = String(r.data.status || '').toUpperCase()
    const label = st === 'SUCCESS' || st === 'APPROVED' || st === 'COMPLETED'
      ? 'Validé'
      : st === 'FAILED' || st === 'CANCELLED'
        ? 'Refusé'
        : 'En cours'
    notify(`Statut du retrait : ${label}`, st === 'SUCCESS' || st === 'APPROVED' || st === 'COMPLETED' ? 'ok' : 'info')
    loadPayouts()
    onPayoutChange?.()
  }

  return (
    <section className="panel form" style={{ maxWidth: 'none', marginTop: 18 }}>
      <div>
        <h2>Retrait de revenus Mobile Money (SasPay)</h2>
        <p className="mu">
          Demandez un reversement direct vers votre compte Mobile Money ou Wave (Orange Money, Moov Money, Wave, MTN MoMo…).
        </p>
      </div>

      <form className="form" style={{ maxWidth: 'none' }} onSubmit={submitPayout}>
        <div className="inline">
          <label>Pays du bénéficiaire
            <Select value={countryIso} onChange={e => onCountryChange(e.target.value)}>
              {SASPAY_COUNTRIES.map(c => (
                <option key={c.iso} value={c.iso}>{c.name} ({c.currency})</option>
              ))}
            </Select>
          </label>
          <label>Opérateur Mobile Money
            <Select value={method} onChange={e => setMethod(e.target.value)}>
              {activeCountry.networks.map(n => (
                <option key={n.code} value={n.code}>{n.label}</option>
              ))}
            </Select>
          </label>
          <label>Montant ({activeCountry.currency})
            <input
              className="field narrow"
              required
              inputMode="numeric"
              value={amount}
              onChange={e => setAmount(e.target.value)}
              placeholder="10000"
            />
          </label>
        </div>

        <div className="inline">
          <label>Numéro du bénéficiaire ({activeCountry.name})
            <input
              className="field"
              required
              inputMode="tel"
              placeholder={`${activeCountry.dialCode} 76 00 00 00`}
              value={msisdn}
              onChange={e => setMsisdn(e.target.value)}
            />
          </label>
          <label>Motif
            <input className="field" value={desc} onChange={e => setDesc(e.target.value)} />
          </label>
        </div>

        {msg && <p className="status-box" role="status">{msg}</p>}

        <div className="btns">
          <button type="submit" className="btn p" disabled={busy}>
            <Icon n="sparkles" s={18} />
            {busy ? 'Initialisation du retrait…' : `Demander le retrait (${amount} ${activeCountry.currency})`}
          </button>
        </div>
      </form>

      {payouts.length > 0 && (
        <div className="tw" style={{ marginTop: 12 }}>
          <table>
            <thead>
              <tr><th>Référence</th><th>Pays</th><th>Numéro</th><th>Montant</th><th>Opérateur</th><th>Statut</th><th>Action</th></tr>
            </thead>
            <tbody>
              {payouts.map(p => {
                const refId = p.saspay_payout_id || p.reference || p.tx_id || ''
                const st = String(p.status || '').toUpperCase()
                const isDone = st === 'SUCCESS' || st === 'COMPLETED' || st === 'APPROVED'
                const isFailed = st === 'FAILED' || st === 'CANCELLED'
                return (
                  <tr key={p.id}>
                    <td>{refId}</td>
                    <td>{p.country || 'ML'}</td>
                    <td>{p.recipient_msisdn || p.recipient_phone || '—'}</td>
                    <td>{Math.round(Number(p.amount || 0)).toLocaleString('fr-FR')} {p.currency || 'XOF'}</td>
                    <td>{p.method || p.operator_name || '—'}</td>
                    <td>
                      <span className={isDone ? 'pill-ok' : isFailed ? 'pill-accent' : 'pill-spec'}>
                        {isDone ? 'Validé' : isFailed ? 'Refusé' : 'En cours'}
                      </span>
                    </td>
                    <td>
                      {refId && !isDone && (
                        <button type="button" className="lnk" disabled={busy} onClick={() => verifyOne(refId)}>
                          Vérifier
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
