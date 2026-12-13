import { useEffect, useMemo, useRef, useState } from 'react'
import { AVATARS, BillingCycle, Episode, Item, MICRO_PASSES, PLANS, PlanId, Profile as ProfileType, ThemeMode, useApp } from './store'
import { BrandLogo, Card, Icon, Meta, Modal, PinModal, Poster, ProfileAvatar, Row, Select } from './ui'
import {
  buildShareLink,
  GiftAndReferralSection,
  InstallGuideModal,
  PremiereEventBox,
  RentalCheckoutModal,
  shareTitleOnWhatsApp
} from './extras'
import {
  confirmSaspayPaymentOtp,
  createIntentIdempotencyKey,
  processPaymentCheckout,
  retrySaspayPayment,
  SASPAY_COUNTRIES,
  verifySaspayPayment
} from './billing'
import {
  buildDownloadKey,
  cancelOfflineDownload,
  clearAllOfflineDownloads,
  formatBytesMo,
  removeOfflineDownload,
  startOfflineDownload,
  useOfflineDownloads
} from './offline'

const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const hay = (i: Item) => norm([i.title, i.director, i.country, i.type, i.synopsis, ...i.cast, ...i.langs, ...i.genres].join(' '))

const TYPE_LABEL: Record<string, string> = {
  film: 'Film',
  serie: 'Série',
  doc: 'Documentaire',
  court: 'Court-métrage'
}

const fmtShort = (s: number) => {
  const m = Math.floor(s / 60)
  return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` : `${m} min`
}

const fmtDate = (iso: string) => {
  try { return new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) } catch { return iso }
}

export function ListBtn({ id }: { id: number }) {
  const { profile, toggleList, session } = useApp()
  const on = !!session && profile.list.includes(id)
  return (
    <button type="button" className={'btn' + (on ? ' active-btn' : '')} onClick={() => toggleList(id)}>
      <Icon n={on ? 'check' : 'plus'} s={18} />
      {on ? 'Dans ma liste' : 'Ma liste'}
    </button>
  )
}

export function DownloadButton({
  item,
  seasonNum,
  episodeNum,
  episodeId,
  episodeTitle,
  compact
}: {
  item: Item
  seasonNum?: number
  episodeNum?: number
  episodeId?: number
  episodeTitle?: string
  compact?: boolean
}) {
  const { session, canDownload, st, toast, requireAuth } = useApp()
  const { records, jobs } = useOfflineDownloads(session?.user.id)
  const dlKey = buildDownloadKey(item.id, seasonNum, episodeNum)
  const job = jobs.find(j => j.downloadKey === dlKey)
  const saved = records.find(r => r.downloadKey === dlKey)
  const iconSize = compact ? 15 : 18

  if (job) {
    return (
      <button
        type="button"
        className={'btn dl-btn busy' + (compact ? ' compact' : '')}
        onClick={() => {
          cancelOfflineDownload(dlKey)
          toast('Téléchargement annulé.', 'info')
        }}
        title="Cliquer pour annuler le téléchargement"
      >
        <Icon n="close" s={iconSize} />
        {compact
          ? `${job.pct} %`
          : job.status === 'preparing'
            ? 'Préparation…'
            : `Téléchargement · ${job.pct} %`}
      </button>
    )
  }

  if (saved) {
    return (
      <button
        type="button"
        className={'btn dl-btn saved' + (compact ? ' compact' : '')}
        onClick={() => { location.hash = '#/ma-liste?tab=downloads' }}
        title="Enregistré dans l’application Kora — Voir mes téléchargements"
      >
        <Icon n="check" s={iconSize} />
        {compact ? 'Hors ligne' : `Hors ligne (${formatBytesMo(saved.sizeBytes)})`}
      </button>
    )
  }

  const handleDownload = async () => {
    if (!requireAuth('télécharger un titre hors connexion')) return
    if (!canDownload) {
      toast('Le téléchargement hors connexion est inclus dès le Pass Week-end (500 FCFA) ou Kora Premium.', 'info')
      location.hash = '#/abonnement'
      return
    }
    const label = episodeNum ? `${item.title} · Ép. ${episodeNum}` : item.title
    toast(`Téléchargement de « ${label} » lancé…`, 'info')
    const res = await startOfflineDownload({
      accountId: session!.user.id,
      item,
      seasonNum,
      episodeNum,
      episodeId,
      episodeTitle,
      periodEnd: st.periodEnd
    })
    if (res.ok) {
      toast(`« ${label} » est prêt pour la lecture hors connexion.`, 'ok')
    } else if (res.error && res.error !== 'cancelled') {
      toast(res.error, 'err')
    }
  }

  return (
    <button
      type="button"
      className={'btn dl-btn' + (compact ? ' compact' : '')}
      onClick={handleDownload}
      title={episodeNum ? `Télécharger l’épisode ${episodeNum} pour regarder sans connexion` : 'Télécharger pour regarder sans connexion'}
    >
      <Icon n="down" s={iconSize} />
      {compact ? 'Télécharger' : episodeNum ? `Télécharger Ép. ${episodeNum}` : 'Télécharger'}
    </button>
  )
}

function Footer() {
  return (
    <footer className="site-foot">
      <div className="foot-brand">
        <BrandLogo height={30} />
        <p className="mu">La maison du cinéma malien, africain et de la diaspora.</p>
      </div>
      <nav className="foot-links" aria-label="Liens de pied de page">
        <a href="#/explorer">Explorer</a>
        <a href="#/abonnement">Offres & tarifs</a>
        <a href="#/profil">Mon profil</a>
        <a href="#/parametres">Paramètres</a>
        <a href="/studio/">Kora Studio (Créateurs)</a>
        <a href="#/confidentialite">Confidentialité</a>
        <a href="#/cgu">Conditions d’utilisation</a>
      </nav>
      <p className="mu foot-copy">© {new Date().getFullYear()} Kora · Bamako, Mali</p>
    </footer>
  )
}

/* ============================================================================
   ACCUEIL — Carrousel héro, filtres rapides, Top 10, Continuer, Recommandations
   ============================================================================ */
const HOME_FILTERS = [
  { id: 'all', label: 'Tout' },
  { id: 'film', label: 'Films' },
  { id: 'serie', label: 'Séries' },
  { id: 'doc', label: 'Documentaires' },
  { id: 'court', label: 'Courts-métrages' },
  { id: 'mali', label: 'Cinéma du Mali' },
  { id: 'diaspora', label: 'Diaspora' }
] as const

export function Home() {
  const { cat, items, byId, profile, session } = useApp()
  const [filter, setFilter] = useState<string>('all')
  const [heroIdx, setHeroIdx] = useState(0)
  const [paused, setPaused] = useState(false)

  const heroes = useMemo(() => {
    const raw = (cat?.heroes?.length ? cat.heroes : [cat?.hero || 0]).map(byId).filter(Boolean) as Item[]
    return raw.length ? raw : items.slice(0, 4)
  }, [cat, items, byId])

  useEffect(() => {
    if (heroes.length <= 1 || paused) return
    const h = window.setInterval(() => setHeroIdx(i => (i + 1) % heroes.length), 8500)
    return () => clearInterval(h)
  }, [heroes.length, paused])

  // Axe 1 : Recommandations personnalisées (« Recommandé pour <Profil> » & « Parce que vous avez aimé… »)
  // Placé avant tout return conditionnel pour respecter strictement l'ordre des Hooks React.
  const { recommendedIds, seedLikedItem, becauseYouLikedIds } = useMemo(() => {
    if (!session || !items.length) {
      return { recommendedIds: [] as number[], seedLikedItem: null as Item | null, becauseYouLikedIds: [] as number[] }
    }
    const dislikedIds = new Set(Object.entries(profile.rate || {}).filter(([, v]) => v === 'no').map(([k]) => Number(k)))
    const likedItems = items.filter(i => {
      const r = profile.rate?.[i.id]
      return r === 'love' || r === 'like' || profile.list.includes(i.id) || (profile.hist[i.id] || 0) > 120
    })
    if (!likedItems.length) return { recommendedIds: [] as number[], seedLikedItem: null as Item | null, becauseYouLikedIds: [] as number[] }

    const genreScore = new Map<string, number>()
    const countryScore = new Map<string, number>()
    const dirSet = new Set<string>()
    for (const li of likedItems) {
      const weight = profile.rate?.[li.id] === 'love' ? 3 : 2
      li.genres.forEach(g => genreScore.set(g, (genreScore.get(g) || 0) + weight))
      countryScore.set(li.country, (countryScore.get(li.country) || 0) + 1)
      if (li.director) dirSet.add(li.director)
    }

    const alreadyRatedOrWatched = new Set([
      ...Object.keys(profile.hist).map(Number).filter(id => (profile.hist[id] || 0) > 300),
      ...dislikedIds
    ])

    const scored = items
      .filter(i => !alreadyRatedOrWatched.has(i.id))
      .map(i => {
        let s = 0
        i.genres.forEach(g => { s += genreScore.get(g) || 0 })
        s += countryScore.get(i.country) || 0
        if (i.director && dirSet.has(i.director)) s += 3
        if (i.isNew) s += 0.5
        return { id: i.id, s }
      })
      .filter(x => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 12)
      .map(x => x.id)

    const explicitLoved = items.find(i => profile.rate?.[i.id] === 'love') || items.find(i => profile.rate?.[i.id] === 'like') || likedItems[0]
    const becauseIds = explicitLoved
      ? items
          .filter(i => i.id !== explicitLoved.id && !dislikedIds.has(i.id) && (
            i.genres.some(g => explicitLoved.genres.includes(g)) ||
            (explicitLoved.director && i.director === explicitLoved.director)
          ))
          .slice(0, 10)
          .map(i => i.id)
      : []

    return { recommendedIds: scored, seedLikedItem: explicitLoved || null, becauseYouLikedIds: becauseIds }
  }, [session, items, profile.rate, profile.list, profile.hist])

  if (!cat) return <p className="page mu">Chargement du catalogue Kora…</p>

  if (!items.length) {
    return (
      <>
        <header className="empty-catalog-hero">
          <div className="empty-catalog-inner">
            <BrandLogo height={48} />
            <span className="pill-accent">Cinéma & Séries d’Afrique</span>
            <h1>La maison du cinéma malien, africain et de la diaspora</h1>
            <p className="mu">
              Un écrin éditorial dédié aux grandes histoires du continent. Publiez vos séries, films, couvertures, épisodes et sous-titres synchronisés depuis l’application dédiée Kora Studio.
            </p>
            <div className="btns" style={{ justifyContent: 'center' }}>
              {!session ? (
                <a className="btn p" href="#/connexion"><Icon n="user" s={18} />Se connecter</a>
              ) : (
                <a className="btn p" href="/studio/" target="_blank" rel="noopener noreferrer"><Icon n="studio" s={18} />Ouvrir Kora Studio</a>
              )}
            </div>
            <div className="empty-pillars">
              <div className="pillar-card">
                <Icon n="film" s={22} />
                <strong>Catalogue curaté</strong>
                <small className="mu">Séries, films, documentaires et courts-métrages avec affiches officielles.</small>
              </div>
              <div className="pillar-card">
                <Icon n="captions" s={22} />
                <strong>Streaming & Voix claire</strong>
                <small className="mu">Lecture fluide jusqu’en 4K et sous-titres synchronisés.</small>
              </div>
              <div className="pillar-card">
                <Icon n="studio" s={22} />
                <strong>Kora Studio</strong>
                <small className="mu">Mettez en ligne vos films, séries, saisons et affiches depuis votre espace créateur.</small>
              </div>
            </div>
          </div>
        </header>
        <Footer />
      </>
    )
  }

  const hero = heroes[heroIdx % heroes.length] || items[0]
  const cont = session ? Object.keys(profile.hist).map(Number).filter(id => byId(id) && profile.hist[id] > 10) : []
  const featuredAfrica = [...new Set([
    ...(cat.rows.series || []),
    ...(cat.rows.malifilms || []),
    ...(cat.rows.africa || [])
  ])]

  const filteredItems = filter === 'all'
    ? []
    : filter === 'mali'
      ? items.filter(i => i.country === 'Mali')
      : filter === 'diaspora'
        ? items.filter(i => i.country === 'Diaspora')
        : items.filter(i => i.type === filter)

  const heroSaved = profile.hist[hero.id] || 0
  const heroLastEp = hero.seasons ? profile.lastEp?.[hero.id] : undefined
  const heroPlayHref = !session
    ? '#/connexion'
    : heroLastEp
      ? `#/lire/${hero.id}?s=${heroLastEp.s}&e=${heroLastEp.e}`
      : `#/lire/${hero.id}`

  return (
    <>
      <header
        className="hero"
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
      >
        <Poster item={hero} wide />
        <div className="hero-vignette" aria-hidden="true" />
        <div className="txt">
          <div className="hero-badges">
            <span className="pill-accent">{hero.badge || `${TYPE_LABEL[hero.type]} · À la une`}</span>
            <span className="pill-spec">{hero.age}</span>
          </div>
          <h1>{hero.title}</h1>
          <p className="hero-meta">
            <Meta i={hero} /> · {hero.seasons ? `${hero.seasons} saison${hero.seasons > 1 ? 's' : ''}` : `${hero.dur} min`} · {hero.langs.join(', ')}
          </p>
          <p className="clip">{hero.synopsis}</p>
          <div className="btns">
            <a className="btn p" href={heroPlayHref}>
              <Icon n={session ? 'play' : 'lock'} s={18} />
              {!session
                ? 'Lire'
                : heroLastEp
                  ? `Reprendre S${heroLastEp.s} · Ép. ${heroLastEp.e}`
                  : heroSaved > 30
                    ? `Reprendre (${fmtShort(heroSaved)})`
                    : 'Lire'}
            </a>
            <a className="btn" href={`#/titre/${hero.id}`}><Icon n="info" s={18} />Plus d’infos</a>
          </div>
        </div>

        {heroes.length > 1 && (
          <div className="hero-dots" role="tablist" aria-label="Titres à la une">
            {heroes.map((h, i) => (
              <button
                key={h.id}
                type="button"
                role="tab"
                aria-selected={i === heroIdx % heroes.length}
                aria-label={`Afficher ${h.title}`}
                className={'hero-dot' + (i === heroIdx % heroes.length ? ' on' : '')}
                onClick={() => setHeroIdx(i)}
              />
            ))}
          </div>
        )}
      </header>

      <div className="home-shelves">
        <div className="home-bar">
          <div className="chips" role="tablist" aria-label="Filtres rapides">
            {HOME_FILTERS.map(f => (
              <button
                key={f.id}
                type="button"
                role="tab"
                aria-selected={filter === f.id}
                className={'chip' + (filter === f.id ? ' on' : '')}
                onClick={() => setFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
          {profile.kid && <span className="kid-banner"><Icon n="shield" s={16} />Mode Enfant actif (Tous publics & 7+)</span>}
        </div>

        {filter !== 'all' ? (
          <section className="page flush-top">
            <h2>{HOME_FILTERS.find(f => f.id === filter)?.label} ({filteredItems.length})</h2>
            {!filteredItems.length && (
              <div className="empty-box">
                <p className="mu">
                  {filter === 'serie'
                    ? 'Aucune série n’est encore publiée. Rendez-vous sur l’application Kora Studio pour mettre en ligne vos séries.'
                    : 'Aucun titre dans cette sélection pour ce profil.'}
                </p>
                {filter === 'serie' && (
                  <div className="btns">
                    <a className="btn p" href="/studio/" target="_blank" rel="noopener noreferrer"><Icon n="studio" s={18} />Publier sur Kora Studio</a>
                  </div>
                )}
              </div>
            )}
            <div className="grid flush">{filteredItems.map(i => <Card key={i.id} item={i} progressSec={profile.hist[i.id]} />)}</div>
          </section>
        ) : (
          <>
            <Row title="Continuer à regarder" ids={cont} showProgress />
            {recommendedIds.length > 0 && (
              <Row title={`Recommandé pour ${profile.name}`} ids={recommendedIds} />
            )}
            {seedLikedItem && becauseYouLikedIds.length > 0 && (
              <Row title={`Parce que vous avez aimé « ${seedLikedItem.title} »`} ids={becauseYouLikedIds} />
            )}
            {(cat.collections || []).map(col => (
              <div key={col.id} className="collection-shelf">
                <div className="collection-shelf-head">
                  <span className="pill-accent">{col.badge || 'Sélection'}</span>
                  {col.subtitle && <span className="mu">{col.subtitle}</span>}
                </div>
                <Row title={col.title} ids={col.titleIds} />
              </div>
            ))}
            <Row title="Top 10 sur Kora" ids={cat.rows.top10 || []} ranked />
            <Row title="Tendances du moment" ids={cat.rows.trending || []} action={{ label: 'Tout explorer', href: '#/explorer' }} />
            <Row title="Nouveautés" ids={cat.rows.new || []} />
            <Row title="Séries & Films d’Afrique" ids={featuredAfrica} action={{ label: 'Explorer le catalogue', href: '#/explorer' }} />
          </>
        )}
      </div>

      <Footer />
    </>
  )
}

/* ============================================================================
   EXPLORER & RECHERCHE UNIFIÉE — Carrousel de suggestions + Multi-filtres stylés
   ============================================================================ */
const POPULAR_SUGGESTIONS: { label: string; sub: string; tone: string; filter?: { type?: string; country?: string; genre?: string; lang?: string; q?: string } }[] = [
  { label: 'Cinéma du Mali', sub: 'Films & séries maliens', tone: 'gold', filter: { country: 'Mali' } },
  { label: 'Bambara', sub: 'Version originale', tone: 'emerald', filter: { lang: 'Bambara' } },
  { label: 'Séries africaines', sub: 'Saisons & épisodes', tone: 'rose', filter: { type: 'serie' } },
  { label: 'Sénégal', sub: 'Dakar & Teranga', tone: 'amber', filter: { country: 'Sénégal' } },
  { label: 'Documentaires', sub: 'Histoire, culture & société', tone: 'cyan', filter: { type: 'doc' } },
  { label: 'Côte d’Ivoire', sub: 'Abidjan & créations', tone: 'copper', filter: { country: 'Côte d’Ivoire' } },
  { label: 'Drame & Émotion', sub: 'Grandes histoires', tone: 'violet', filter: { genre: 'Drame' } },
  { label: 'Comédie', sub: 'Humour & famille', tone: 'gold', filter: { genre: 'Comédie' } },
  { label: 'Diaspora', sub: 'Paris, Bruxelles, Montréal', tone: 'indigo', filter: { country: 'Diaspora' } },
  { label: 'Animation & Jeunesse', sub: 'Contes & légendes', tone: 'emerald', filter: { genre: 'Animation' } },
  { label: 'Wolof', sub: 'Version originale', tone: 'amber', filter: { lang: 'Wolof' } },
  { label: 'Classiques restaurés', sub: 'Patrimoine du continent', tone: 'rose', filter: { q: 'Classique' } }
]

export function Search({
  q0 = '',
  type0 = '',
  country0 = '',
  genre0 = '',
  lang0 = ''
}: {
  q0?: string
  type0?: string
  country0?: string
  genre0?: string
  lang0?: string
}) {
  const { items, st, addRecentSearch, profile } = useApp()
  const [q, setQ] = useState(q0)
  const [type, setType] = useState(type0)
  const [country, setCountry] = useState(country0)
  const [genre, setGenre] = useState(genre0)
  const [lang, setLang] = useState(lang0)
  const [age, setAge] = useState('')
  const [dur, setDur] = useState('')
  const [era, setEra] = useState('')
  const [sort, setSort] = useState('relevance')
  const [showFilters, setShowFilters] = useState(true)
  const suggestRef = useRef<HTMLDivElement>(null)

  useEffect(() => { setQ(q0) }, [q0])
  useEffect(() => { setType(type0) }, [type0])
  useEffect(() => { setCountry(country0) }, [country0])
  useEffect(() => { setGenre(genre0) }, [genre0])
  useEffect(() => { setLang(lang0) }, [lang0])

  const countries = useMemo(() => [...new Set(['Mali', 'Sénégal', 'Côte d’Ivoire', 'Burkina Faso', 'Nigeria', 'Diaspora', ...items.map(i => i.country)])].sort(), [items])
  const genres = useMemo(() => [...new Set(['Drame', 'Comédie', 'Documentaire', 'Action', 'Animation', 'Histoire', 'Musique', ...items.flatMap(i => i.genres)])].sort(), [items])
  const langs = useMemo(() => [...new Set(['Bambara', 'Français', 'Wolof', 'Peul', 'Anglais', ...items.flatMap(i => i.langs)])].sort(), [items])

  const activeFilters = [type, country, genre, lang, age, dur, era].filter(Boolean).length

  const toks = norm(q).split(/\s+/).filter(Boolean)
  const hasQuery = toks.length > 0 || activeFilters > 0

  const res = useMemo(() => {
    if (!hasQuery) return []
    const list = items.filter(i => {
      if (toks.length && !toks.every(t => hay(i).includes(t))) return false
      if (type && i.type !== type) return false
      if (country && i.country !== country) return false
      if (genre && !i.genres.includes(genre)) return false
      if (lang && !i.langs.includes(lang)) return false
      if (age && i.age !== age) return false
      if (dur === 'short' && i.dur >= 30) return false
      if (dur === 'mid' && (i.dur < 30 || i.dur > 90)) return false
      if (dur === 'long' && i.dur <= 90) return false
      if (era === '2020s' && i.year < 2020) return false
      if (era === 'classic' && i.year >= 2000) return false
      return true
    })
    if (sort === 'newest') return [...list].sort((a, b) => b.year - a.year)
    if (sort === 'oldest') return [...list].sort((a, b) => a.year - b.year)
    if (sort === 'duration') return [...list].sort((a, b) => b.dur - a.dur)
    if (sort === 'alpha') return [...list].sort((a, b) => a.title.localeCompare(b.title, 'fr'))
    return list
  }, [items, toks, type, country, genre, lang, age, dur, era, sort, hasQuery])

  const resetAll = () => {
    setType(''); setCountry(''); setGenre(''); setLang(''); setAge(''); setDur(''); setEra(''); setSort('relevance')
  }

  const applySuggestion = (s: typeof POPULAR_SUGGESTIONS[number]) => {
    resetAll()
    setQ(s.filter?.q || '')
    if (s.filter?.type) setType(s.filter.type)
    if (s.filter?.country) setCountry(s.filter.country)
    if (s.filter?.genre) setGenre(s.filter.genre)
    if (s.filter?.lang) setLang(s.filter.lang)
    addRecentSearch(s.label)
  }

  const scrollSuggestions = (dir: -1 | 1) => {
    const el = suggestRef.current
    if (!el) return
    el.scrollBy({ left: dir * Math.max(260, el.clientWidth * 0.72), behavior: 'smooth' })
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Explorer</h1>
          <p className="mu">Recherchez une œuvre ou parcourez par films, séries, documentaires, genre et pays.</p>
        </div>
        <button type="button" className={'btn' + (showFilters || activeFilters ? ' active-btn' : '')} onClick={() => setShowFilters(s => !s)}>
          <Icon n="sliders" s={18} />
          Filtrer {activeFilters > 0 && `(${activeFilters})`}
        </button>
      </div>

      <div className="chips explorer-types" role="tablist" aria-label="Catégories principales">
        {([
          ['', 'Tout le catalogue'],
          ['film', 'Films'],
          ['serie', 'Séries'],
          ['doc', 'Documentaires'],
          ['court', 'Courts-métrages']
        ] as const).map(([val, label]) => (
          <button
            key={val || 'all'}
            type="button"
            role="tab"
            aria-selected={type === val}
            className={'chip' + (type === val ? ' on' : '')}
            onClick={() => setType(val)}
          >
            {label}
          </button>
        ))}
      </div>

      <form className="search-box" onSubmit={e => { e.preventDefault(); addRecentSearch(q) }}>
        <Icon n="search" s={20} />
        <input
          className="field"
          type="search"
          value={q}
          onChange={e => setQ(e.target.value)}
          onBlur={() => addRecentSearch(q)}
          placeholder="Titre, réalisateur, acteur, pays, langue, genre…"
          aria-label="Explorer le catalogue Kora"
        />
        {(q || activeFilters > 0) && (
          <button type="button" className="btn" onClick={() => { setQ(''); resetAll() }}>
            Effacer
          </button>
        )}
      </form>

      {showFilters && (
        <section className="filter-panel" aria-label="Filtres du catalogue">
          <div className="filter-panel-head">
            <span className="filter-title"><Icon n="sliders" s={16} />Filtrer le catalogue</span>
            {activeFilters > 0 && (
              <button type="button" className="lnk small-lnk" onClick={resetAll}>
                Réinitialiser ({activeFilters})
              </button>
            )}
          </div>
          <div className="filter-grid">
            <label className={'filter-item tone-gold' + (type ? ' has-val' : '')}>
              <span>Format</span>
              <Select value={type} onChange={e => setType(e.target.value)}>
                <option value="">Tous les formats</option>
                <option value="film">Films</option>
                <option value="serie">Séries</option>
                <option value="doc">Documentaires</option>
                <option value="court">Courts-métrages</option>
              </Select>
            </label>
            <label className={'filter-item tone-emerald' + (country ? ' has-val' : '')}>
              <span>Pays & origine</span>
              <Select value={country} onChange={e => setCountry(e.target.value)}>
                <option value="">Tous les pays</option>
                {countries.map(c => <option key={c} value={c}>{c}</option>)}
              </Select>
            </label>
            <label className={'filter-item tone-rose' + (genre ? ' has-val' : '')}>
              <span>Genre</span>
              <Select value={genre} onChange={e => setGenre(e.target.value)}>
                <option value="">Tous les genres</option>
                {genres.map(g => <option key={g} value={g}>{g}</option>)}
              </Select>
            </label>
            <label className={'filter-item tone-amber' + (lang ? ' has-val' : '')}>
              <span>Langue audio</span>
              <Select value={lang} onChange={e => setLang(e.target.value)}>
                <option value="">Toutes les langues</option>
                {langs.map(l => <option key={l} value={l}>{l}</option>)}
              </Select>
            </label>
            <label className={'filter-item tone-cyan' + (age ? ' has-val' : '')}>
              <span>Public / Âge</span>
              <Select value={age} onChange={e => setAge(e.target.value)}>
                <option value="">Tous publics</option>
                {['Tous', '7+', '12+', '16+'].map(a => <option key={a} value={a}>{a}</option>)}
              </Select>
            </label>
            <label className={'filter-item tone-violet' + (dur ? ' has-val' : '')}>
              <span>Durée</span>
              <Select value={dur} onChange={e => setDur(e.target.value)}>
                <option value="">Toutes durées</option>
                <option value="short">Moins de 30 min</option>
                <option value="mid">30 à 90 min</option>
                <option value="long">Plus de 90 min</option>
              </Select>
            </label>
            <label className={'filter-item tone-copper' + (era ? ' has-val' : '')}>
              <span>Période</span>
              <Select value={era} onChange={e => setEra(e.target.value)}>
                <option value="">Toutes époques</option>
                <option value="2020s">Années 2020</option>
                <option value="classic">Classiques (&lt; 2000)</option>
              </Select>
            </label>
            <label className={'filter-item tone-indigo' + (sort !== 'relevance' ? ' has-val' : '')}>
              <span>Trier par</span>
              <Select value={sort} onChange={e => setSort(e.target.value)}>
                <option value="relevance">Pertinence</option>
                <option value="newest">Plus récents</option>
                <option value="oldest">Plus anciens</option>
                <option value="duration">Durée</option>
                <option value="alpha">Ordre A–Z</option>
              </Select>
            </label>
          </div>
        </section>
      )}

      <section className="suggest-sec" aria-label="Suggestions populaires">
        <div className="row-head">
          <h2>Suggestions populaires</h2>
          <div className="suggest-arrows">
            <button type="button" className="icon-btn" onClick={() => scrollSuggestions(-1)} aria-label="Défiler les suggestions vers la gauche">
              <Icon n="chevL" s={18} />
            </button>
            <button type="button" className="icon-btn" onClick={() => scrollSuggestions(1)} aria-label="Défiler les suggestions vers la droite">
              <Icon n="chevR" s={18} />
            </button>
          </div>
        </div>
        <div className="suggest-wrap">
          <div className="suggest-track" ref={suggestRef}>
            {POPULAR_SUGGESTIONS.map(s => {
              const isSelected =
                (s.filter?.country && country === s.filter.country) ||
                (s.filter?.type && type === s.filter.type) ||
                (s.filter?.genre && genre === s.filter.genre) ||
                (s.filter?.lang && lang === s.filter.lang) ||
                (s.filter?.q && q === s.filter.q)
              return (
                <button
                  key={s.label}
                  type="button"
                  className={`suggest-card tone-${s.tone}` + (isSelected ? ' on' : '')}
                  onClick={() => applySuggestion(s)}
                >
                  <span className="suggest-kicker">{s.sub}</span>
                  <strong>{s.label}</strong>
                </button>
              )
            })}
          </div>
        </div>
      </section>

      {!hasQuery ? (
        <div className="search-hints">
          {st.recentSearches.length > 0 && (
            <section>
              <h2>Recherches récentes</h2>
              <div className="chips">
                {st.recentSearches.map(r => (
                  <button key={r} type="button" className="chip" onClick={() => setQ(r)}>{r}</button>
                ))}
              </div>
            </section>
          )}
          <section>
            <h2>À découvrir maintenant</h2>
            <div className="grid flush">{items.slice(0, 12).map(i => <Card key={i.id} item={i} progressSec={profile.hist[i.id]} />)}</div>
          </section>
        </div>
      ) : (
        <section>
          <p className="mu search-count">{res.length} résultat{res.length > 1 ? 's' : ''}{q ? ` pour « ${q} »` : ''}</p>
          {!res.length && (
            <div className="empty-box">
              <p>Aucun titre ne correspond à ces critères.</p>
              <button type="button" className="btn" onClick={() => { setQ(''); resetAll() }}>Effacer les filtres</button>
            </div>
          )}
          <div className="grid flush">{res.map(i => <Card key={i.id} item={i} progressSec={profile.hist[i.id]} />)}</div>
        </section>
      )}
    </div>
  )
}

/* ============================================================================
   MA LISTE — Favoris, En cours, Coups de cœur & Téléchargements hors connexion
   ============================================================================ */
export function MyList({ q }: { q?: URLSearchParams }) {
  const { profile, byId, items, session, isOnline, isPremium, role, toast } = useApp()
  const { records, jobs, totalBytes } = useOfflineDownloads(session?.user.id)
  const requestedTab = q?.get('tab')
  const [tab, setTab] = useState<'list' | 'cont' | 'rated' | 'downloads'>(() =>
    requestedTab === 'downloads' || !isOnline ? 'downloads' : 'list'
  )

  useEffect(() => {
    if (requestedTab === 'downloads') setTab('downloads')
  }, [requestedTab])

  const saved = profile.list.map(byId).filter(Boolean) as Item[]
  const cont = Object.keys(profile.hist).map(Number).filter(id => profile.hist[id] > 10).map(byId).filter(Boolean) as Item[]
  const rated = items.filter(i => profile.rate?.[i.id] === 'love' || profile.rate?.[i.id] === 'like')
  const active = tab === 'list' ? saved : tab === 'cont' ? cont : rated
  const dlCount = records.length + jobs.length

  return (
    <div className="page">
      <h1>Ma bibliothèque</h1>
      <div className="chips" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'list'} className={'chip' + (tab === 'list' ? ' on' : '')} onClick={() => setTab('list')}>Ma liste ({saved.length})</button>
        <button type="button" role="tab" aria-selected={tab === 'cont'} className={'chip' + (tab === 'cont' ? ' on' : '')} onClick={() => setTab('cont')}>En cours ({cont.length})</button>
        <button type="button" role="tab" aria-selected={tab === 'rated'} className={'chip' + (tab === 'rated' ? ' on' : '')} onClick={() => setTab('rated')}>Coups de cœur ({rated.length})</button>
        <button type="button" role="tab" aria-selected={tab === 'downloads'} className={'chip' + (tab === 'downloads' ? ' on' : '')} onClick={() => setTab('downloads')}>
          Téléchargements ({dlCount})
        </button>
      </div>

      {tab === 'downloads' ? (
        <>
          <div className="offline-summary-bar">
            <div className="offline-summary-meta">
              <strong>Enregistrés dans l’application Kora</strong>
              <small className="mu">
                {records.length} titre{records.length > 1 ? 's' : ''} prêt{records.length > 1 ? 's' : ''} hors connexion · {formatBytesMo(totalBytes)} occupés sur cet appareil
              </small>
            </div>
            {records.length > 0 && session && (
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  await clearAllOfflineDownloads(session.user.id)
                  toast('Tous les téléchargements ont été supprimés de cet appareil.', 'info')
                }}
              >
                <Icon n="trash" s={16} />
                Tout supprimer
              </button>
            )}
          </div>

          {!records.length && !jobs.length ? (
            <div className="empty-box">
              <p className="mu">
                Aucun film ni épisode enregistré sur cet appareil. Appuyez sur « Télécharger » sur la fiche d’une œuvre pour la regarder dans les transports ou sans forfait Internet.
              </p>
              <a className="btn p" href={isPremium || role === 'admin' ? '#/' : '#/abonnement'}>
                {isPremium || role === 'admin' ? 'Choisir un titre à télécharger' : 'Découvrir Kora Premium'}
              </a>
            </div>
          ) : (
            <div className="offline-list">
              {jobs.map(job => {
                const snapItem = byId(job.titleId)
                return (
                  <article key={job.downloadKey} className="offline-card">
                    {snapItem && (
                      <div className="offline-thumb">
                        <Poster item={snapItem} />
                      </div>
                    )}
                    <div className="offline-body">
                      <h3>{job.title}</h3>
                      <div className="offline-sub">
                        {job.episodeNum && (
                          <span>Saison {job.seasonNum || 1} · Épisode {job.episodeNum}{job.episodeTitle ? ` — ${job.episodeTitle}` : ''}</span>
                        )}
                        <span className="pill-accent">
                          {job.status === 'preparing' ? 'Préparation…' : `Téléchargement · ${job.pct} %`}
                        </span>
                      </div>
                      <div className="offline-prog-wrap">
                        <div className="ep-prog"><span style={{ width: `${job.pct}%` }} /></div>
                        <small className="mu">
                          {formatBytesMo(job.downloadedBytes)}{job.totalBytes > 0 ? ` sur ${formatBytesMo(job.totalBytes)}` : ''}
                        </small>
                      </div>
                    </div>
                    <div className="offline-actions">
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          cancelOfflineDownload(job.downloadKey)
                          toast('Téléchargement annulé.', 'info')
                        }}
                      >
                        <Icon n="close" s={16} />
                        Annuler
                      </button>
                    </div>
                  </article>
                )
              })}

              {records.map(rec => {
                const playHref = rec.episodeNum
                  ? `#/lire/${rec.titleId}?s=${rec.seasonNum || 1}&e=${rec.episodeNum}`
                  : `#/lire/${rec.titleId}`
                return (
                  <article key={rec.downloadKey} className="offline-card">
                    <a className="offline-thumb" href={`#/titre/${rec.titleId}`} aria-label={rec.title}>
                      <Poster item={rec.itemSnapshot} />
                    </a>
                    <div className="offline-body">
                      <h3>
                        <a href={`#/titre/${rec.titleId}`}>{rec.title}</a>
                      </h3>
                      <div className="offline-sub">
                        {rec.episodeNum ? (
                          <span>Saison {rec.seasonNum || 1} · Épisode {rec.episodeNum}{rec.episodeTitle ? ` — ${rec.episodeTitle}` : ''}</span>
                        ) : (
                          <span>{TYPE_LABEL[rec.itemSnapshot?.type || 'film']} · {rec.itemSnapshot?.dur || 90} min</span>
                        )}
                        <span className="pill-ok">Hors ligne · {formatBytesMo(rec.sizeBytes)}</span>
                      </div>
                      <small className="mu">
                        Lecture à 0 Mo · Disponible jusqu’au {fmtDate(new Date(rec.expiresAt).toISOString())}
                      </small>
                    </div>
                    <div className="offline-actions">
                      <a className="btn p" href={playHref}>
                        <Icon n="play" s={16} />
                        Lire hors ligne
                      </a>
                      <button
                        type="button"
                        className="btn"
                        onClick={async () => {
                          await removeOfflineDownload(rec.downloadKey)
                          toast('Téléchargement supprimé de cet appareil.', 'info')
                        }}
                      >
                        <Icon n="trash" s={16} />
                        Supprimer
                      </button>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </>
      ) : !active.length ? (
        <div className="empty-box">
          <p className="mu">
            {tab === 'list' ? 'Votre liste est vide. Ajoutez un film ou une série depuis sa fiche.'
              : tab === 'cont' ? 'Aucune lecture en cours pour ce profil.'
                : 'Notez vos films préférés (« J’aime » ou « J’adore ») pour les retrouver ici.'}
          </p>
          <a className="btn p" href="#/">Découvrir le catalogue</a>
        </div>
      ) : (
        <div className="grid flush">{active.map(i => <Card key={i.id} item={i} progressSec={profile.hist[i.id]} />)}</div>
      )}
    </div>
  )
}

/* ============================================================================
   FICHE DÉTAILLÉE — Film, Série, Documentaire, Court-métrage
   ============================================================================ */
export function Detail({ id }: { id: number }) {
  const {
    st, byId, items, profile, rate, toast, submitReport, session,
    isPremium, canDownload, hasRental, requireAuth, toggleFollowCreator
  } = useApp()
  const { records: offlineRecords } = useOfflineDownloads(session?.user.id)
  const it = byId(id)
  const [season, setSeason] = useState(1)
  const [seasonDlBusy, setSeasonDlBusy] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)
  const [rentOpen, setRentOpen] = useState(false)
  const [reason, setReason] = useState('Problème de lecture vidéo ou audio')
  const [details, setDetails] = useState('')
  const [sending, setSending] = useState(false)

  useEffect(() => { setSeason(1) }, [id])

  if (!it) return <p className="page mu">Chargement de la fiche…</p>

  const rented = hasRental(it.id)
  const showRentalOption = Boolean(it.rentalPriceXof && it.rentalPriceXof > 0) || (!isPremium && Boolean(it.isExclusive))
  const rentalPrice = it.rentalPriceXof && it.rentalPriceXof > 0 ? it.rentalPriceXof : 500
  const upcomingPremiere = Boolean(it.premiereAt && new Date(it.premiereAt).getTime() > Date.now())

  const sim = items.filter(i => i.id !== id && i.genres.some(g => it.genres.includes(g))).map(i => i.id)
  const dir = items.filter(i => i.id !== id && i.director && i.director === it.director).map(i => i.id)
  const ctry = items.filter(i => i.id !== id && i.country === it.country && !dir.includes(i.id)).map(i => i.id)
  const savedPos = profile.hist[id] || 0
  const lastEp = it.seasons ? profile.lastEp?.[id] : undefined
  const resumeEpSec = lastEp ? (profile.epHist?.[`${id}:${lastEp.s}:${lastEp.e}`] || savedPos) : savedPos
  const savedPct = resumeEpSec && it.dur ? Math.min(98, Math.round((resumeEpSec / (it.dur * 60)) * 100)) : 0
  const followingCreator = Boolean(it.creatorId && st.followedCreators.includes(it.creatorId))

  const episodes: Episode[] = it.seasons
    ? (it.episodesBySeason?.[season] || Array.from({ length: 6 }, (_, k) => ({ number: k + 1, title: `Épisode ${k + 1}`, duration_min: it.dur })))
    : []

  const downloadFullSeason = async () => {
    if (!requireAuth('télécharger toute la saison hors connexion')) return
    if (!canDownload) {
      toast('Le téléchargement hors connexion d’une saison est inclus dès le Pass Week-end ou Kora Premium.', 'info')
      location.hash = '#/abonnement'
      return
    }
    const missing = episodes.filter(e => !offlineRecords.some(r => r.downloadKey === buildDownloadKey(it.id, season, e.number)))
    if (!missing.length) {
      toast(`Toute la saison ${season} est déjà enregistrée hors connexion !`, 'ok')
      return
    }
    setSeasonDlBusy(true)
    toast(`Téléchargement de la saison ${season} (${missing.length} épisode${missing.length > 1 ? 's' : ''}) lancé…`, 'info')
    let doneCount = 0
    for (const ep of missing) {
      const r = await startOfflineDownload({
        accountId: session!.user.id,
        item: it,
        seasonNum: season,
        episodeNum: ep.number,
        episodeId: ep.id,
        episodeTitle: ep.title,
        periodEnd: st.periodEnd
      })
      if (r.ok) doneCount++
    }
    setSeasonDlBusy(false)
    if (doneCount > 0) {
      toast(`${doneCount} épisode${doneCount > 1 ? 's' : ''} de la saison ${season} prêt${doneCount > 1 ? 's' : ''} hors connexion !`, 'ok')
    }
  }

  const share = async () => {
    const shareUrl = buildShareLink(it.id)
    if (navigator.share) {
      try { await navigator.share({ title: `${it.title} sur Kora`, text: it.synopsis, url: shareUrl }); return } catch { /* annulé */ }
    }
    try {
      await navigator.clipboard.writeText(shareUrl)
      toast('Lien avec aperçu affiche copié !', 'ok')
    } catch {
      toast('Partage indisponible sur ce navigateur.', 'info')
    }
  }

  const sendReport = async (e: React.FormEvent) => {
    e.preventDefault()
    setSending(true)
    const ok = await submitReport(id, details.trim() ? `${reason} — ${details.trim()}` : reason)
    setSending(false)
    if (ok) { setReportOpen(false); setDetails('') }
  }

  return (
    <>
      <header className="hero short">
        <Poster item={it} wide />
        <div className="hero-vignette" aria-hidden="true" />
        <div className="detail-top-bar">
          <a className="icon-btn glass" href="#/" aria-label="Retour à l’accueil"><Icon n="back" s={20} /></a>
        </div>
      </header>

      <div className="page detail">
        <div className="hero-badges">
          <span className="pill-accent">{it.badge || TYPE_LABEL[it.type]}</span>
          {it.quality === '4K' && <span className="pill-spec">4K</span>}
          {it.hdr && <span className="pill-spec">HDR</span>}
          {it.audioDesc && <span className="pill-spec">AD</span>}
          <span className="pill-spec">{it.age}</span>
        </div>

        <h1>{it.title}</h1>
        <p className="hero-meta">
          <Meta i={it} /> · {it.seasons ? `${it.seasons} saison${it.seasons > 1 ? 's' : ''}` : `${it.dur} min`} · {it.langs.join(', ')}
        </p>

        {savedPct > 0 && (
          <div className="detail-prog">
            <div className="ep-prog"><span style={{ width: `${savedPct}%` }} /></div>
            <small className="mu">
              {lastEp
                ? `Reprise S${lastEp.s} · Épisode ${lastEp.e} à ${fmtShort(resumeEpSec)} (${savedPct} %)`
                : `Reprise à ${fmtShort(savedPos)} (${savedPct} %)`}
            </small>
          </div>
        )}

        {it.creatorId && (
          <div className="creator-strip">
            <a className="creator-strip-link" href={`#/chaine/${encodeURIComponent(it.creatorId)}`}>
              <span className="creator-mini-avatar">{(it.creatorName || it.director || 'K').slice(0, 2).toUpperCase()}</span>
              <div>
                <strong>
                  {it.creatorName || it.director || 'Chaîne créateur'}
                  {it.creatorVerified && <span className="verified-dot" title="Chaîne vérifiée"> ✓</span>}
                </strong>
                <small className="mu">Voir toutes les œuvres de cette chaîne →</small>
              </div>
            </a>
            <button
              type="button"
              className={'btn ' + (followingCreator ? 'active-btn' : '')}
              onClick={() => toggleFollowCreator(it.creatorId!, it.creatorName || it.director)}
            >
              <Icon n={followingCreator ? 'check' : 'bell'} s={16} />
              {followingCreator ? 'Abonné' : 'Suivre'}
            </button>
          </div>
        )}

        <div className="btns">
          {upcomingPremiere ? (
            <a className="btn p" href={session ? `#/lire/${id}?t=1` : '#/connexion'}>
              <Icon n="calendar" s={18} />
              Avant-première à venir · Voir la bande-annonce
            </a>
          ) : (
            <a
              className="btn p"
              href={
                session
                  ? (it.seasons
                      ? `#/lire/${id}?s=${lastEp ? lastEp.s : season}&e=${lastEp ? lastEp.e : 1}`
                      : `#/lire/${id}`)
                  : '#/connexion'
              }
            >
              <Icon n={session ? 'play' : 'lock'} s={18} />
              {!session
                ? 'Se connecter pour lire'
                : lastEp
                  ? `Reprendre S${lastEp.s} · Ép. ${lastEp.e}`
                  : savedPos > 30
                    ? 'Reprendre la lecture'
                    : 'Lire'}
            </a>
          )}
          <a className="btn" href={session ? `#/lire/${id}?t=1` : '#/connexion'}><Icon n="film" s={18} />Bande-annonce</a>
          {rented ? (
            <span className="pill-ok" style={{ padding: '9px 14px' }}>Location 48h active</span>
          ) : showRentalOption ? (
            <button type="button" className="btn" onClick={() => { if (requireAuth('louer ce titre')) setRentOpen(true) }}>
              <Icon n="card" s={18} />
              Louer 48h · {rentalPrice.toLocaleString('fr-FR')} FCFA
            </button>
          ) : null}
          {!upcomingPremiere && (it.seasons ? (
            <DownloadButton
              item={it}
              seasonNum={season}
              episodeNum={episodes[0]?.number || 1}
              episodeId={episodes[0]?.id}
              episodeTitle={episodes[0]?.title}
            />
          ) : (
            <DownloadButton item={it} />
          ))}
          <ListBtn id={id} />
          <button type="button" className="btn wa-btn" onClick={() => shareTitleOnWhatsApp(it)}>
            <Icon n="whatsapp" s={18} />
            WhatsApp
          </button>
          <button type="button" className="btn" onClick={share}><Icon n="share" s={18} />Lien</button>
          <button type="button" className="btn" onClick={() => { if (requireAuth('signaler un contenu')) setReportOpen(true) }}><Icon n="flag" s={18} />Signaler</button>
        </div>

        <PremiereEventBox item={it} />
        <RentalCheckoutModal item={it} open={rentOpen} onClose={() => setRentOpen(false)} />

        {!session && (
          <p className="mu small-note">
            Mode visiteur : vous parcourez le catalogue en lecture seule. <a className="lnk" href="#/connexion">Connectez-vous</a> pour regarder, noter ou ajouter à votre liste.
          </p>
        )}

        <div className="chips" role="group" aria-label="Évaluer ce titre">
          {[['like', 'J’aime'], ['love', 'J’adore'], ['no', 'Pas pour moi']].map(([k, t]) => (
            <button key={k} type="button" className={'chip' + (session && profile.rate?.[id] === k ? ' on' : '')} onClick={() => rate(id, k)}>
              {t}
            </button>
          ))}
        </div>

        <p className="syn">{it.synopsis}</p>

        <dl className="meta-grid">
          <dt>Réalisation</dt>
          <dd><a className="lnk" href={`#/explorer?q=${encodeURIComponent(it.director)}`}>{it.director}</a></dd>
          <dt>Distribution</dt>
          <dd className="cast-list">
            {it.cast.map((actor, idx) => (
              <span key={actor}>
                <a className="lnk" href={`#/explorer?q=${encodeURIComponent(actor)}`}>{actor}</a>
                {idx < it.cast.length - 1 ? ', ' : ''}
              </span>
            ))}
          </dd>
          <dt>Pays</dt>
          <dd><a className="lnk" href={`#/explorer?country=${encodeURIComponent(it.country)}`}>{it.country}</a></dd>
          <dt>Langues audio</dt>
          <dd>{it.langs.join(', ')}{it.audioDesc ? ' · Audiodescription' : ''}</dd>
          <dt>Sous-titres</dt>
          <dd>{(it.subtitles || ['Français', 'English']).join(', ')}</dd>
          <dt>Genres</dt>
          <dd>
            {it.genres.map((g, idx) => (
              <span key={g}>
                <a className="lnk" href={`#/explorer?genre=${encodeURIComponent(g)}`}>{g}</a>
                {idx < it.genres.length - 1 ? ', ' : ''}
              </span>
            ))}
          </dd>
        </dl>

        {it.seasons && (
          <section className="seasons-sec">
            <div className="row-head" style={{ flexWrap: 'wrap', gap: 10 }}>
              <h2>Épisodes</h2>
              <div className="chips" style={{ alignItems: 'center' }}>
                {Array.from({ length: it.seasons }, (_, k) => k + 1).map(s => (
                  <button key={s} type="button" className={'chip' + (s === season ? ' on' : '')} onClick={() => setSeason(s)}>
                    Saison {s}
                  </button>
                ))}
                {!upcomingPremiere && episodes.length > 1 && (
                  <button
                    type="button"
                    className="btn dl-btn compact"
                    disabled={seasonDlBusy}
                    onClick={downloadFullSeason}
                  >
                    <Icon n="down" s={15} />
                    {seasonDlBusy ? 'Saison en cours…' : `Télécharger la saison ${season}`}
                  </button>
                )}
              </div>
            </div>
            <ol className="eps">
              {episodes.map(e => {
                const epSec = profile.epHist?.[`${id}:${season}:${e.number}`] || 0
                const epPct = epSec ? Math.min(100, Math.round((epSec / (e.duration_min * 60)) * 100)) : 0
                return (
                  <li key={e.number}>
                    <a href={session ? `#/lire/${id}?s=${season}&e=${e.number}` : '#/connexion'}>
                      <span className="ep-num">{e.number}</span>
                      <div className="ep-body">
                        <strong>{e.title}</strong>
                        {e.synopsis && <p className="mu">{e.synopsis}</p>}
                        {session && epPct > 0 && <div className="ep-prog"><span style={{ width: `${epPct}%` }} /></div>}
                      </div>
                      <small className="mu">{e.duration_min} min</small>
                    </a>
                    <DownloadButton
                      item={it}
                      seasonNum={season}
                      episodeNum={e.number}
                      episodeId={e.id}
                      episodeTitle={e.title}
                      compact
                    />
                  </li>
                )
              })}
            </ol>
          </section>
        )}
      </div>

      <Row title="Du même réalisateur" ids={dir} />
      <Row title="Du même pays" ids={ctry} />
      <Row title="Dans le même esprit" ids={sim} />

      <Modal open={reportOpen} onClose={() => setReportOpen(false)} title={`Signaler « ${it.title} »`}>
        <form className="form" onSubmit={sendReport}>
          <label>Motif du signalement
            <Select value={reason} onChange={e => setReason(e.target.value)}>
              <option>Problème de lecture vidéo ou audio</option>
              <option>Sous-titres décalés ou manquants</option>
              <option>Erreur dans les informations ou la fiche</option>
              <option>Classification d’âge inadaptée</option>
              <option>Problème de droits ou contenu inapproprié</option>
            </Select>
          </label>
          <label>Précisions (facultatif)
            <textarea className="field" rows={3} value={details} onChange={e => setDetails(e.target.value)} placeholder="Décrivez brièvement le souci rencontré…" />
          </label>
          <div className="btns">
            <button type="button" className="btn" onClick={() => setReportOpen(false)}>Annuler</button>
            <button type="submit" className="btn p" disabled={sending}>{sending ? 'Envoi…' : 'Envoyer le signalement'}</button>
          </div>
        </form>
      </Modal>

      <Footer />
    </>
  )
}

/* ============================================================================
   PROFIL (REFONTE COMPLÈTE) — Sans bloc "Mon compte", avatars seuls avec nom au survol,
   et bouton dédié ouvrant la nouvelle page #/historique
   ============================================================================ */
export function Profile() {
  const {
    st, profile, byId, selectProfile, addProfile, updateProfile, deleteProfile, unreadCount
  } = useApp()

  const [createOpen, setCreateOpen] = useState(false)
  const [manageMode, setManageMode] = useState(false)
  const [newName, setNewName] = useState('')
  const [newKid, setNewKid] = useState(false)
  const [newAvatar, setNewAvatar] = useState(AVATARS[0].id)
  const [newPin, setNewPin] = useState('')
  const [pinTarget, setPinTarget] = useState<ProfileType | null>(null)
  const [editing, setEditing] = useState<ProfileType | null>(null)
  const [editName, setEditName] = useState('')
  const [editKid, setEditKid] = useState(false)
  const [editAvatar, setEditAvatar] = useState('gold')
  const [editPin, setEditPin] = useState('')

  const hist = Object.keys(profile.hist).map(Number).map(byId).filter(Boolean) as Item[]
  const activeMicro = MICRO_PASSES.find(m => m.id === st.plan)
  const activePlan = PLANS.find(p => p.id === st.plan) || PLANS[0]
  const planLabel = activeMicro ? activeMicro.name : activePlan.name
  const maxProfiles = activePlan.profiles

  const onAvatarClick = (p: ProfileType) => {
    if (manageMode) {
      openEdit(p)
      return
    }
    if (p.id === st.cur) return
    if (p.hasPin) setPinTarget(p)
    else selectProfile(p.id)
  }

  const openEdit = (p: ProfileType) => {
    setEditing(p)
    setEditName(p.name)
    setEditKid(p.kid)
    setEditAvatar(p.avatar)
    setEditPin('')
  }

  return (
    <div className="page profile-redesign">
      {/* En-tête cinéma centré du profil actif */}
      <header className="prof-showcase">
        <button
          type="button"
          className="prof-hero-avatar-btn"
          onClick={() => openEdit(profile)}
          title={`Modifier le profil ${profile.name}`}
          aria-label={`Modifier le profil ${profile.name}`}
        >
          <ProfileAvatar profile={profile} size={84} />
          <span className="prof-edit-badge" aria-hidden="true">
            <Icon n="edit" s={14} />
          </span>
        </button>

        <div className="prof-showcase-text">
          <div className="prof-badges-row">
            <span className="pill-accent">Kora {planLabel}</span>
            {profile.kid && <span className="pill-spec">Profil Enfant</span>}
          </div>
          <h1>{profile.name}</h1>
        </div>
      </header>

      {/* Profils du foyer : UNIQUEMENT la photo/avatar, nom affiché au survol */}
      <section className="prof-foyer-section" aria-label="Profils du foyer">
        <div className="prof-foyer-head">
          <h2>Profils du foyer ({st.profiles.length}/{maxProfiles})</h2>
          <button
            type="button"
            className={'chip' + (manageMode ? ' on' : '')}
            onClick={() => setManageMode(m => !m)}
          >
            <Icon n="edit" s={14} />
            {manageMode ? 'Terminer' : 'Modifier'}
          </button>
        </div>

        <div className="foyer-avatars-row">
          {st.profiles.map(p => {
            const isActive = p.id === st.cur
            const tooltipLabel = `${p.name}${p.kid ? ' · Enfant' : ''}${p.hasPin ? ' 🔒' : ''}`
            return (
              <button
                key={p.id}
                type="button"
                className={'foyer-avatar-item' + (isActive ? ' active' : '') + (manageMode ? ' managing' : '')}
                onClick={() => onAvatarClick(p)}
                aria-label={manageMode ? `Modifier ${p.name}` : `Activer le profil ${p.name}`}
                title={p.name}
              >
                <span className="foyer-tooltip" role="tooltip">{tooltipLabel}</span>
                <span className="foyer-avatar-ring">
                  <ProfileAvatar profile={p} size={64} />
                  {manageMode && (
                    <span className="foyer-manage-overlay" aria-hidden="true">
                      <Icon n="edit" s={18} />
                    </span>
                  )}
                </span>
                {isActive && !manageMode && <span className="foyer-active-dot" aria-hidden="true" />}
              </button>
            )
          })}

          {st.profiles.length < maxProfiles && (
            <button
              type="button"
              className="foyer-avatar-item add-btn"
              onClick={() => setCreateOpen(true)}
              aria-label="Ajouter un profil au foyer"
              title="Ajouter un profil"
            >
              <span className="foyer-tooltip" role="tooltip">Nouveau profil</span>
              <span className="foyer-add-circle">
                <Icon n="plus" s={24} />
              </span>
            </button>
          )}
        </div>
      </section>

      {/* Navigation du profil : Historique de visionnage transformé en bouton vers sa propre page */}
      <nav className="prof-actions-grid" aria-label="Raccourcis de votre espace">
        <a className="prof-action-btn highlight" href="#/historique">
          <span className="prof-action-icon"><Icon n="film" s={22} /></span>
          <span className="prof-action-body">
            <strong>Historique de visionnage</strong>
            <small className="mu">
              {hist.length > 0
                ? `${hist.length} titre${hist.length > 1 ? 's' : ''} visionné${hist.length > 1 ? 's' : ''} récemment`
                : 'Aucune lecture enregistrée pour ce profil'}
            </small>
          </span>
          <span className="prof-action-arrow" aria-hidden="true"><Icon n="chevR" s={20} /></span>
        </a>

        <a className="prof-action-btn" href="#/ma-liste">
          <span className="prof-action-icon"><Icon n="list" s={22} /></span>
          <span className="prof-action-body">
            <strong>Ma liste & Téléchargements</strong>
            <small className="mu">{profile.list.length} favori{profile.list.length > 1 ? 's' : ''} et vidéos hors ligne</small>
          </span>
          <span className="prof-action-arrow" aria-hidden="true"><Icon n="chevR" s={20} /></span>
        </a>

        <a className="prof-action-btn" href="#/abonnement">
          <span className="prof-action-icon"><Icon n="crown" s={22} /></span>
          <span className="prof-action-body">
            <strong>Abonnement, Pass & Cadeaux</strong>
            <small className="mu">Offre actuelle : Kora {planLabel}</small>
          </span>
          <span className="prof-action-arrow" aria-hidden="true"><Icon n="chevR" s={20} /></span>
        </a>

        <a className="prof-action-btn" href="#/parametres">
          <span className="prof-action-icon"><Icon n="gear" s={22} /></span>
          <span className="prof-action-body">
            <strong>
              Paramètres
              {unreadCount > 0 && <span className="pill-accent" style={{ marginLeft: 8 }}>{unreadCount}</span>}
            </strong>
            <small className="mu">Apparence, lecture, appareils, notifications et compte</small>
          </span>
          <span className="prof-action-arrow" aria-hidden="true"><Icon n="chevR" s={20} /></span>
        </a>
      </nav>

      <PinModal
        profile={pinTarget}
        onCancel={() => setPinTarget(null)}
        onSuccess={() => {
          if (pinTarget) selectProfile(pinTarget.id)
          setPinTarget(null)
        }}
      />

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Créer un profil du foyer">
        <form
          className="form"
          onSubmit={async e => {
            e.preventDefault()
            if (!newName.trim()) return
            await addProfile(newName.trim(), newKid, newAvatar, newPin || undefined)
            setNewName(''); setNewPin(''); setNewKid(false); setCreateOpen(false)
          }}
        >
          <label>Nom du profil
            <input className="field" required value={newName} onChange={e => setNewName(e.target.value)} placeholder="Ex. Fatoumata" />
          </label>
          <label>Couleur d’avatar
            <Select value={newAvatar} onChange={e => setNewAvatar(e.target.value)}>
              {AVATARS.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
            </Select>
          </label>
          <label>Code PIN (facultatif)
            <input className="field narrow" inputMode="numeric" maxLength={4} value={newPin} onChange={e => setNewPin(e.target.value.replace(/\D/g, ''))} placeholder="4 chiffres" />
          </label>
          <label className="chk">
            <input type="checkbox" checked={newKid} onChange={e => setNewKid(e.target.checked)} />
            Profil enfant (catalogue limité à Tous publics et 7+)
          </label>
          <div className="btns">
            <button type="button" className="btn" onClick={() => setCreateOpen(false)}>Annuler</button>
            <button type="submit" className="btn p">Créer le profil</button>
          </div>
        </form>
      </Modal>

      <Modal open={!!editing} onClose={() => setEditing(null)} title={`Modifier « ${editing?.name || ''} »`}>
        {editing && (
          <form
            className="form"
            onSubmit={async e => {
              e.preventDefault()
              await updateProfile(editing.id, {
                name: editName.trim() || editing.name,
                kid: editKid,
                avatar: editAvatar,
                ...(editPin ? { pin: editPin } : {})
              })
              setEditing(null)
              setManageMode(false)
            }}
          >
            <label>Nom du profil
              <input className="field" value={editName} onChange={e => setEditName(e.target.value)} required />
            </label>
            <label>Avatar
              <Select value={editAvatar} onChange={e => setEditAvatar(e.target.value)}>
                {AVATARS.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
              </Select>
            </label>
            <label className="chk">
              <input type="checkbox" checked={editKid} onChange={e => setEditKid(e.target.checked)} />
              Profil enfant (limite le catalogue à Tous publics et 7+)
            </label>
            <label>Nouveau code PIN (laisser vide pour conserver)
              <input className="field narrow" inputMode="numeric" maxLength={4} value={editPin} onChange={e => setEditPin(e.target.value.replace(/\D/g, ''))} placeholder="4 chiffres" />
            </label>
            <div className="btns">
              <button type="submit" className="btn p">Enregistrer</button>
              {editing.hasPin && (
                <button type="button" className="btn" onClick={async () => { await updateProfile(editing.id, { pin: null }); setEditing(null) }}>
                  Retirer le PIN
                </button>
              )}
              {st.profiles.length > 1 && (
                <button type="button" className="btn danger" onClick={async () => { await deleteProfile(editing.id); setEditing(null); setManageMode(false) }}>
                  <Icon n="trash" s={16} />Supprimer
                </button>
              )}
            </div>
          </form>
        )}
      </Modal>

      <Footer />
    </div>
  )
}

/* ============================================================================
   PAGE DÉDIÉE : HISTORIQUE DE VISIONNAGE (#/historique)
   ============================================================================ */
export function WatchHistory() {
  const { profile, byId, removeHistory, clearHistory } = useApp()
  const hist = Object.keys(profile.hist).map(Number).map(byId).filter(Boolean) as Item[]

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <a className="lnk" href="#/profil" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
            <Icon n="back" s={17} />
            Retour au profil
          </a>
          <h1>Historique de visionnage</h1>
          <p className="mu">
            Profil actif : <strong>{profile.name}</strong> · {hist.length} titre{hist.length > 1 ? 's' : ''}
          </p>
        </div>
        {hist.length > 0 && (
          <button type="button" className="btn" onClick={clearHistory}>
            <Icon n="trash" s={16} />
            Tout effacer
          </button>
        )}
      </div>

      {!hist.length ? (
        <div className="empty-box">
          <p className="mu">Aucun visionnage enregistré pour {profile.name}.</p>
          <a className="btn p" href="#/">Découvrir le catalogue</a>
        </div>
      ) : (
        <div className="hist-list">
          {hist.map(i => (
            <div key={i.id} className="hist-item">
              <Card item={i} progressSec={profile.hist[i.id]} />
              <button type="button" className="btn" style={{ width: '100%', minHeight: 34, fontSize: '0.82rem' }} onClick={() => removeHistory(i.id)}>
                <Icon n="trash" s={14} />
                Retirer
              </button>
            </div>
          ))}
        </div>
      )}

      <Footer />
    </div>
  )
}

/* ============================================================================
   PARAMÈTRES (REFONTE INSPIRÉE DE CHROME SETTINGS)
   Navigation latérale à onglets + Barre de recherche interne + Cartes en lignes
   Sans mention de rôle ni modification de mot de passe
   ============================================================================ */
type SettingsSectionId = 'account' | 'appearance' | 'playback' | 'privacy' | 'devices' | 'notifications'

const SETTINGS_NAV: { id: SettingsSectionId; label: string; icon: string; keywords: string }[] = [
  { id: 'account', label: 'Kora et vous', icon: 'user', keywords: 'compte profil nom pays abonnement foyer deconnexion' },
  { id: 'appearance', label: 'Apparence', icon: 'sun', keywords: 'theme sombre clair oled couleur taille sous-titres' },
  { id: 'playback', label: 'Lecture et langues', icon: 'film', keywords: 'qualite video 4k 1080p audio langue sous-titres episode suivant automatique' },
  { id: 'privacy', label: 'Confidentialité et sécurité', icon: 'shield', keywords: 'confidentialite cookies publicite historique effacer donnees conditions' },
  { id: 'devices', label: 'Appareils connectés', icon: 'device', keywords: 'appareils ecrans session navigateur deconnecter' },
  { id: 'notifications', label: 'Notifications', icon: 'bell', keywords: 'notifications alertes messages nouveautes' }
]

const SETTINGS_COUNTRIES = [
  'Mali', 'Sénégal', 'Côte d’Ivoire', 'Burkina Faso', 'Guinée', 'Niger', 'Bénin', 'Togo',
  'Cameroun', 'Gabon', 'RD Congo', 'Nigeria', 'Ghana', 'Afrique du Sud', 'Maroc',
  'France', 'Belgique', 'Suisse', 'Canada', 'États-Unis', 'Autre'
]

export function Settings() {
  const {
    st, set, setTheme, session, profile, signOut, updateAccount,
    clearHistory, revokeDevice, markNotificationsRead, enableDeviceAlerts, unreadCount, toast
  } = useApp()
  const [sec, setSec] = useState<SettingsSectionId>('account')
  const [searchQ, setSearchQ] = useState('')
  const [accName, setAccName] = useState(st.accountName || '')
  const [accCountry, setAccCountry] = useState(st.accountCountry || 'Mali')
  const [consent, setConsentState] = useState(() => {
    try { return localStorage.getItem('kora-consent') === 'yes' } catch { return false }
  })

  useEffect(() => {
    setAccName(st.accountName || '')
    setAccCountry(st.accountCountry || 'Mali')
  }, [st.accountName, st.accountCountry])

  const activePlan = PLANS.find(p => p.id === st.plan) || PLANS[0]
  const u = session?.user
  const qClean = norm(searchQ.trim())

  const showSec = (id: SettingsSectionId) => {
    if (!qClean) return sec === id
    const item = SETTINGS_NAV.find(n => n.id === id)
    return Boolean(item && norm(`${item.label} ${item.keywords}`).includes(qClean))
  }

  const toggleConsent = () => {
    const next = !consent
    try { localStorage.setItem('kora-consent', next ? 'yes' : 'no') } catch { /* ignoré */ }
    setConsentState(next)
    toast(next ? 'Personnalisation publicitaire activée.' : 'Personnalisation publicitaire désactivée.', 'info')
  }

  const activeMeta = SETTINGS_NAV.find(n => n.id === sec) || SETTINGS_NAV[0]

  return (
    <div className="cr-settings-shell">
      {/* Barre supérieure façon Chrome Settings : Titre à gauche + Recherche centrée */}
      <header className="cr-topbar">
        <div className="cr-topbar-title">
          <Icon n="gear" s={22} />
          <h1>Paramètres</h1>
        </div>
        <div className="cr-search-wrap">
          <Icon n="search" s={18} />
          <input
            type="search"
            value={searchQ}
            onChange={e => setSearchQ(e.target.value)}
            placeholder="Rechercher dans les paramètres"
            aria-label="Rechercher dans les paramètres"
          />
          {searchQ && (
            <button type="button" className="cr-clear-btn" onClick={() => setSearchQ('')} aria-label="Effacer">
              ×
            </button>
          )}
        </div>
        <a className="btn cr-back-btn" href="#/profil">
          <Icon n="user" s={17} />Profil
        </a>
      </header>

      <div className="cr-layout">
        {/* Menu latéral façon Chrome Settings */}
        <aside className="cr-sidebar" aria-label="Rubriques des paramètres">
          {SETTINGS_NAV.map(item => (
            <button
              key={item.id}
              type="button"
              className={'cr-nav-item' + (!qClean && sec === item.id ? ' on' : '')}
              onClick={() => { setSearchQ(''); setSec(item.id) }}
            >
              <Icon n={item.icon} s={19} />
              <span>{item.label}</span>
              {item.id === 'notifications' && unreadCount > 0 && (
                <span className="pill-accent" style={{ marginLeft: 'auto' }}>{unreadCount}</span>
              )}
            </button>
          ))}
        </aside>

        {/* Colonne centrale façon Chrome Settings */}
        <main className="cr-main">
          {!qClean && (
            <div className="cr-sec-header">
              <h2>{activeMeta.label}</h2>
              <p className="mu">
                {sec === 'account' && 'Gérez les informations de votre compte Kora, vos profils du foyer et votre abonnement.'}
                {sec === 'appearance' && 'Personnalisez le thème visuel et la taille d’affichage des sous-titres sur vos écrans.'}
                {sec === 'playback' && 'Choisissez votre qualité vidéo, vos langues préférées et le comportement du lecteur.'}
                {sec === 'privacy' && 'Contrôlez vos préférences de confidentialité, votre historique et vos données.'}
                {sec === 'devices' && `Consultez les écrans connectés à votre compte (${st.devices.length}/${activePlan.screens} simultané${activePlan.screens > 1 ? 's' : ''}).`}
                {sec === 'notifications' && 'Retrouvez les alertes et nouveautés liées à votre compte et au catalogue.'}
              </p>
            </div>
          )}

          {/* 1. KORA ET VOUS (Compte sans mention de rôle ni mot de passe) */}
          {showSec('account') && (
            <section className="cr-section">
              {qClean && <h3 className="cr-group-title">Kora et vous</h3>}
              <div className="cr-card">
                <div className="cr-row cr-profile-row">
                  <div className="cr-row-left">
                    <ProfileAvatar profile={profile} size={46} />
                    <div className="cr-row-text">
                      <strong>{accName || profile.name}</strong>
                      <small className="mu">{u?.email || u?.phone || 'Compte connecté'}</small>
                    </div>
                  </div>
                  <div className="cr-row-ctrl">
                    <button type="button" className="btn" onClick={signOut}>
                      Se déconnecter
                    </button>
                  </div>
                </div>

                <div className="cr-row">
                  <div className="cr-row-left">
                    <span className="cr-row-icon"><Icon n="user" s={18} /></span>
                    <div className="cr-row-text">
                      <strong>Nom du titulaire</strong>
                      <small className="mu">Nom affiché sur votre compte et vos factures</small>
                    </div>
                  </div>
                  <div className="cr-row-ctrl">
                    <input
                      className="field cr-inline-input"
                      value={accName}
                      onChange={e => setAccName(e.target.value)}
                      placeholder="Votre nom"
                      aria-label="Nom du titulaire"
                    />
                  </div>
                </div>

                <div className="cr-row">
                  <div className="cr-row-left">
                    <span className="cr-row-icon"><Icon n="globe" s={18} /></span>
                    <div className="cr-row-text">
                      <strong>Pays de résidence</strong>
                      <small className="mu">Détermine le catalogue et les moyens de paiement locaux</small>
                    </div>
                  </div>
                  <div className="cr-row-ctrl">
                    <Select
                      className="cr-inline-select"
                      value={accCountry}
                      onChange={e => setAccCountry(e.target.value)}
                      aria-label="Pays de résidence"
                    >
                      {SETTINGS_COUNTRIES.map(c => <option key={c} value={c}>{c}</option>)}
                    </Select>
                  </div>
                </div>

                <div className="cr-row">
                  <div className="cr-row-left">
                    <span className="cr-row-icon"><Icon n="check" s={18} /></span>
                    <div className="cr-row-text">
                      <strong>Sauvegarder vos informations</strong>
                      <small className="mu">Appliquer les modifications de nom et de pays</small>
                    </div>
                  </div>
                  <div className="cr-row-ctrl">
                    <button type="button" className="btn p" onClick={() => updateAccount(accName, accCountry)}>
                      Enregistrer
                    </button>
                  </div>
                </div>
              </div>

              <h3 className="cr-group-title">Foyer et abonnement</h3>
              <div className="cr-card">
                <a className="cr-row cr-link-row" href="#/profil">
                  <div className="cr-row-left">
                    <span className="cr-row-icon"><Icon n="user" s={18} /></span>
                    <div className="cr-row-text">
                      <strong>Profils du foyer ({st.profiles.length}/{activePlan.profiles})</strong>
                      <small className="mu">Profil actif : {profile.name} · Gérer les avatars et le mode Enfant</small>
                    </div>
                  </div>
                  <span className="cr-chev" aria-hidden="true"><Icon n="chevR" s={18} /></span>
                </a>

                <a className="cr-row cr-link-row" href="#/abonnement">
                  <div className="cr-row-left">
                    <span className="cr-row-icon"><Icon n="crown" s={18} /></span>
                    <div className="cr-row-text">
                      <strong>Formule et paiements</strong>
                      <small className="mu">Offre actuelle : Kora {activePlan.name} · Consulter les formules et factures</small>
                    </div>
                  </div>
                  <span className="cr-chev" aria-hidden="true"><Icon n="chevR" s={18} /></span>
                </a>
              </div>
            </section>
          )}

          {/* 2. APPARENCE */}
          {showSec('appearance') && (
            <section className="cr-section">
              {qClean && <h3 className="cr-group-title">Apparence</h3>}
              <div className="cr-card">
                <div className="cr-row">
                  <div className="cr-row-left">
                    <span className="cr-row-icon"><Icon n={st.theme === 'light' ? 'sun' : 'moon'} s={18} /></span>
                    <div className="cr-row-text">
                      <strong>Thème de l’interface</strong>
                      <small className="mu">Choisissez entre Sombre Kora, Cinéma OLED ou Clair éditorial</small>
                    </div>
                  </div>
                  <div className="cr-row-ctrl">
                    <Select
                      className="cr-inline-select"
                      value={st.theme}
                      onChange={e => setTheme(e.target.value as ThemeMode)}
                      aria-label="Thème de l’interface"
                    >
                      <option value="dark">Sombre Kora (Recommandé)</option>
                      <option value="black">Cinéma OLED (Noir profond)</option>
                      <option value="light">Clair éditorial</option>
                    </Select>
                  </div>
                </div>

                <div className="cr-row">
                  <div className="cr-row-left">
                    <span className="cr-row-icon"><Icon n="captions" s={18} /></span>
                    <div className="cr-row-text">
                      <strong>Taille des sous-titres</strong>
                      <small className="mu">Adaptez la taille du texte affiché pendant la lecture vidéo</small>
                    </div>
                  </div>
                  <div className="cr-row-ctrl">
                    <Select
                      className="cr-inline-select"
                      value={st.subSize}
                      onChange={e => set({ subSize: e.target.value as any })}
                      aria-label="Taille des sous-titres"
                    >
                      <option value="petit">Petit</option>
                      <option value="normal">Normal</option>
                      <option value="grand">Grand (haute lisibilité)</option>
                    </Select>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* 3. LECTURE ET LANGUES */}
          {showSec('playback') && (
            <section className="cr-section">
              {qClean && <h3 className="cr-group-title">Lecture et langues</h3>}
              <div className="cr-card">
                <div className="cr-row">
                  <div className="cr-row-left">
                    <span className="cr-row-icon"><Icon n="film" s={18} /></span>
                    <div className="cr-row-text">
                      <strong>Qualité vidéo par défaut</strong>
                      <small className="mu">Ajuste la résolution selon votre connexion Internet</small>
                    </div>
                  </div>
                  <div className="cr-row-ctrl">
                    <Select
                      className="cr-inline-select"
                      value={st.defaultQuality}
                      onChange={e => set({ defaultQuality: e.target.value })}
                      aria-label="Qualité vidéo par défaut"
                    >
                      {['Auto', '4K', '1080p', '720p', '480p'].map(x => <option key={x} value={x}>{x}</option>)}
                    </Select>
                  </div>
                </div>

                <div className="cr-row">
                  <div className="cr-row-left">
                    <span className="cr-row-icon"><Icon n="vol" s={18} /></span>
                    <div className="cr-row-text">
                      <strong>Langue audio préférée</strong>
                      <small className="mu">Piste audio sélectionnée à l’ouverture d’une œuvre</small>
                    </div>
                  </div>
                  <div className="cr-row-ctrl">
                    <Select
                      className="cr-inline-select"
                      value={st.audioLang}
                      onChange={e => set({ audioLang: e.target.value })}
                      aria-label="Langue audio préférée"
                    >
                      {['Original', 'Bambara', 'Français', 'Wolof', 'Peul', 'Anglais'].map(x => <option key={x} value={x}>{x}</option>)}
                    </Select>
                  </div>
                </div>

                <div className="cr-row">
                  <div className="cr-row-left">
                    <span className="cr-row-icon"><Icon n="captions" s={18} /></span>
                    <div className="cr-row-text">
                      <strong>Sous-titres par défaut</strong>
                      <small className="mu">Langue des sous-titres synchronisés activée au lancement</small>
                    </div>
                  </div>
                  <div className="cr-row-ctrl">
                    <Select
                      className="cr-inline-select"
                      value={st.subLang}
                      onChange={e => set({ subLang: e.target.value })}
                      aria-label="Sous-titres par défaut"
                    >
                      {['Désactivés', 'Français', 'English', 'Bambara'].map(x => <option key={x} value={x}>{x}</option>)}
                    </Select>
                  </div>
                </div>

                <div className="cr-row">
                  <div className="cr-row-left">
                    <span className="cr-row-icon"><Icon n="zap" s={18} /></span>
                    <div className="cr-row-text">
                      <strong>Mode Économie de forfait mobile</strong>
                      <small className="mu">Plafonne le streaming en 360p/480p pour consommer jusqu’à 4× moins de Mo en 3G/4G</small>
                    </div>
                  </div>
                  <div className="cr-row-ctrl">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={Boolean(st.dataSaver)}
                      className={'cr-switch' + (st.dataSaver ? ' on' : '')}
                      onClick={() => set({ dataSaver: !st.dataSaver })}
                      aria-label="Mode Économie de forfait mobile"
                    >
                      <span />
                    </button>
                  </div>
                </div>

                <div className="cr-row">
                  <div className="cr-row-left">
                    <span className="cr-row-icon"><Icon n="play" s={18} /></span>
                    <div className="cr-row-text">
                      <strong>Lecture automatique de l’épisode suivant</strong>
                      <small className="mu">Enchaîne automatiquement les épisodes d’une série</small>
                    </div>
                  </div>
                  <div className="cr-row-ctrl">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={st.autoNext !== false}
                      className={'cr-switch' + (st.autoNext !== false ? ' on' : '')}
                      onClick={() => set({ autoNext: st.autoNext === false })}
                      aria-label="Lecture automatique de l’épisode suivant"
                    >
                      <span />
                    </button>
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* 4. CONFIDENTIALITÉ ET SÉCURITÉ */}
          {showSec('privacy') && (
            <section className="cr-section">
              {qClean && <h3 className="cr-group-title">Confidentialité et sécurité</h3>}
              <div className="cr-card">
                <div className="cr-row">
                  <div className="cr-row-left">
                    <span className="cr-row-icon"><Icon n="shield" s={18} /></span>
                    <div className="cr-row-text">
                      <strong>Publicités personnalisées (formule gratuite)</strong>
                      <small className="mu">Adapter les annonces de la formule gratuite selon vos centres d’intérêt</small>
                    </div>
                  </div>
                  <div className="cr-row-ctrl">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={consent}
                      className={'cr-switch' + (consent ? ' on' : '')}
                      onClick={toggleConsent}
                      aria-label="Publicités personnalisées"
                    >
                      <span />
                    </button>
                  </div>
                </div>

                <div className="cr-row">
                  <div className="cr-row-left">
                    <span className="cr-row-icon"><Icon n="trash" s={18} /></span>
                    <div className="cr-row-text">
                      <strong>Effacer l’historique de visionnage</strong>
                      <small className="mu">Supprimer les reprises de lecture du profil {profile.name}</small>
                    </div>
                  </div>
                  <div className="cr-row-ctrl">
                    <button type="button" className="btn" onClick={() => { clearHistory(); toast('Historique de visionnage effacé.', 'info') }}>
                      Effacer
                    </button>
                  </div>
                </div>

                <a className="cr-row cr-link-row" href="#/confidentialite">
                  <div className="cr-row-left">
                    <span className="cr-row-icon"><Icon n="info" s={18} /></span>
                    <div className="cr-row-text">
                      <strong>Politique de confidentialité</strong>
                      <small className="mu">Protection de vos données personnelles et de vos profils</small>
                    </div>
                  </div>
                  <span className="cr-chev" aria-hidden="true"><Icon n="chevR" s={18} /></span>
                </a>

                <a className="cr-row cr-link-row" href="#/cgu">
                  <div className="cr-row-left">
                    <span className="cr-row-icon"><Icon n="info" s={18} /></span>
                    <div className="cr-row-text">
                      <strong>Conditions générales d’utilisation</strong>
                      <small className="mu">Règles d’accès au catalogue et aux abonnements Kora</small>
                    </div>
                  </div>
                  <span className="cr-chev" aria-hidden="true"><Icon n="chevR" s={18} /></span>
                </a>
              </div>
            </section>
          )}

          {/* 5. APPAREILS CONNECTÉS */}
          {showSec('devices') && (
            <section className="cr-section">
              {qClean && <h3 className="cr-group-title">Appareils connectés</h3>}
              <div className="cr-card">
                {st.devices.map(d => (
                  <div key={d.id} className="cr-row">
                    <div className="cr-row-left">
                      <span className="cr-row-icon"><Icon n="device" s={18} /></span>
                      <div className="cr-row-text">
                        <strong>{d.name} {d.current && <span className="pill-spec">Cet appareil</span>}</strong>
                        <small className="mu">{d.platform} · Dernière activité : {fmtDate(d.lastSeen)}</small>
                      </div>
                    </div>
                    <div className="cr-row-ctrl">
                      {!d.current && (
                        <button type="button" className="btn" onClick={() => revokeDevice(d.id)}>
                          Déconnecter
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 6. NOTIFICATIONS */}
          {showSec('notifications') && (
            <section className="cr-section">
              <div className="cr-group-head">
                {qClean ? <h3 className="cr-group-title">Notifications</h3> : <span />}
                {unreadCount > 0 && (
                  <button type="button" className="lnk small-lnk" onClick={() => markNotificationsRead()}>
                    Tout marquer comme lu
                  </button>
                )}
              </div>
              <div className="cr-card">
                <div className="cr-row">
                  <div className="cr-row-left">
                    <span className="cr-row-icon"><Icon n="bell" s={18} /></span>
                    <div className="cr-row-text">
                      <strong>Alertes de nouvelles sorties sur cet appareil</strong>
                      <small className="mu">Recevoir une alerte instantanée lors des sorties des chaînes suivies et des avant-premières</small>
                    </div>
                  </div>
                  <div className="cr-row-ctrl">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={Boolean(st.deviceAlerts)}
                      className={'cr-switch' + (st.deviceAlerts ? ' on' : '')}
                      onClick={() => enableDeviceAlerts(!st.deviceAlerts)}
                      aria-label="Alertes de nouvelles sorties sur cet appareil"
                    >
                      <span />
                    </button>
                  </div>
                </div>
                {!st.notifications.length ? (
                  <div className="cr-row">
                    <span className="mu">Aucune notification pour le moment.</span>
                  </div>
                ) : (
                  st.notifications.map(n => (
                    <div key={n.id} className={'cr-row' + (n.read ? '' : ' cr-unread')}>
                      <div className="cr-row-left">
                        <span className="cr-row-icon"><Icon n="bell" s={18} /></span>
                        <div className="cr-row-text">
                          <strong>{n.title}</strong>
                          <small className="mu">{n.body} · {fmtDate(n.date)}</small>
                        </div>
                      </div>
                      <div className="cr-row-ctrl">
                        {n.link && (n.link.startsWith('#/') || n.link.startsWith('/')) && (
                          <a className="btn" href={n.link} onClick={() => markNotificationsRead(n.id)}>Voir</a>
                        )}
                        {!n.read && (
                          <button type="button" className="lnk small-lnk" onClick={() => markNotificationsRead(n.id)}>
                            Lu
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>
          )}
        </main>
      </div>

      <Footer />
    </div>
  )
}

/* ============================================================================
   ABONNEMENT — Mode simulation + Mode SasPay (SoftPay direct Mobile Money / Wave / Carte & Page hébergée)
   ============================================================================ */
const PENDING_TX_KEY = 'kora-pending-saspay'

type PendingPaymentState = {
  planId: 'pass_24h' | 'pass_weekend' | 'premium' | 'family'
  billing: BillingCycle
  providerLabel: string
  txId: string
  paymentId?: string
  sessionId?: string
  checkoutUrl?: string
  postOtpConfirm?: boolean
  status: 'PENDING' | 'FAILED' | 'SUCCESS'
}

export function Subscription() {
  const { st, subscribePlan, applyVerifiedSubscription, cancelSubscription, billingSimulation } = useApp()
  const [billing, setBilling] = useState<'month' | 'year'>(st.billing === 'year' ? 'year' : 'month')
  const [checkoutPlan, setCheckoutPlan] = useState<PlanId | null>(null)
  const [countryIso, setCountryIso] = useState('ML')
  const [networkCode, setNetworkCode] = useState('orange_ml')
  const [flowMode, setFlowMode] = useState<'softpay' | 'hosted'>('softpay')
  const [payInput, setPayInput] = useState('')
  const [otpCode, setOtpCode] = useState('')
  const [postOtpCode, setPostOtpCode] = useState('')
  const [forcePreOtp, setForcePreOtp] = useState(false)
  const [serverOtpHint, setServerOtpHint] = useState('')
  const intentKeyRef = useRef<string>(createIntentIdempotencyKey('sub'))
  const [pendingTx, setPendingTx] = useState<PendingPaymentState | null>(() => {
    try {
      const raw = sessionStorage.getItem(PENDING_TX_KEY)
      return raw ? JSON.parse(raw) : null
    } catch {
      return null
    }
  })
  const [payErr, setPayErr] = useState('')
  const [payInfo, setPayInfo] = useState('')
  const [busy, setBusy] = useState(false)

  const selectedMicro = MICRO_PASSES.find(m => m.id === checkoutPlan)
  const selectedPlanObj = PLANS.find(p => p.id === checkoutPlan)
  const selected = selectedMicro
    ? {
        id: selectedMicro.id as PlanId,
        name: selectedMicro.name,
        priceMonth: selectedMicro.priceXof,
        priceYear: selectedMicro.priceXof,
        effectiveBilling: selectedMicro.billing as BillingCycle
      }
    : selectedPlanObj
      ? {
          id: selectedPlanObj.id,
          name: selectedPlanObj.name,
          priceMonth: selectedPlanObj.priceMonth,
          priceYear: selectedPlanObj.priceYear,
          effectiveBilling: billing as BillingCycle
        }
      : null
  const currentMicro = MICRO_PASSES.find(m => m.id === st.plan)
  const currentPlan = currentMicro
    ? { id: currentMicro.id as PlanId, name: currentMicro.name }
    : (PLANS.find(p => p.id === st.plan) || PLANS[0])
  const activeCountry = SASPAY_COUNTRIES.find(c => c.iso === countryIso) || SASPAY_COUNTRIES[0]
  const isCardNet = networkCode === 'card'
  const activeNet = isCardNet
    ? { code: 'card', label: 'Carte bancaire (Visa / Mastercard)', provider: 'Carte bancaire' }
    : (activeCountry.networks.find(n => n.code === networkCode) || activeCountry.networks[0])
  const needsPreOtp = flowMode === 'softpay' && !isCardNet && (Boolean(activeNet?.otpPreRequired) || forcePreOtp)

  const savePendingTx = (next: PendingPaymentState | null) => {
    setPendingTx(next)
    try {
      if (next) sessionStorage.setItem(PENDING_TX_KEY, JSON.stringify(next))
      else sessionStorage.removeItem(PENDING_TX_KEY)
    } catch { /* ignoré */ }
  }

  // Au retour d'une session hébergée SasPay ou d'une redirection Carte (?saspay_return=1), vérification officielle côté serveur
  useEffect(() => {
    if (!pendingTx?.txId && !pendingTx?.paymentId && !pendingTx?.sessionId) return

    let active = true
    ;(async () => {
      setBusy(true)
      const ver = await verifySaspayPayment({
        paymentId: pendingTx.paymentId,
        sessionId: pendingTx.sessionId,
        txId: pendingTx.txId
      })
      if (!active) return
      setBusy(false)
      if (ver.ok && ver.status === 'SUCCESS' && ver.delivered) {
        applyVerifiedSubscription(
          pendingTx.planId || 'premium',
          pendingTx.billing || billing,
          pendingTx.providerLabel || 'SasPay',
          ver.reference || pendingTx.txId,
          ver.charged || undefined
        )
        savePendingTx(null)
        setCheckoutPlan(null)
      } else if (ver.status === 'FAILED' || ver.status === 'CANCELLED' || ver.status === 'EXPIRED') {
        savePendingTx({ ...pendingTx, paymentId: ver.paymentId || pendingTx.paymentId, status: 'FAILED' })
      }
    })()
    return () => { active = false }
  }, [])

  const onCountryChange = (iso: string) => {
    setCountryIso(iso)
    const found = SASPAY_COUNTRIES.find(c => c.iso === iso)
    if (found && found.networks.length && networkCode !== 'card') {
      setNetworkCode(found.networks[0].code)
    }
    intentKeyRef.current = createIntentIdempotencyKey('sub')
    setOtpCode('')
    setForcePreOtp(false)
    setServerOtpHint('')
    setPayErr('')
    setPayInfo('')
  }

  const activateFreeSimulation = async (planId: PlanId) => {
    setBusy(true)
    const micro = MICRO_PASSES.find(m => m.id === planId)
    await subscribePlan(planId, micro ? micro.billing : billing, 'Activation gratuite')
    setBusy(false)
  }

  const openCheckoutModal = (planId: PlanId) => {
    intentKeyRef.current = createIntentIdempotencyKey('sub')
    setPayErr('')
    setPayInfo('')
    setOtpCode('')
    setPostOtpCode('')
    setForcePreOtp(false)
    setServerOtpHint('')
    setCheckoutPlan(planId)
  }

  const confirmPayment = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selected || selected.id === 'free') return
    setBusy(true); setPayErr(''); setPayInfo('')

    if (billingSimulation) {
      const simRes = await subscribePlan(selected.id, selected.effectiveBilling, activeNet?.label || 'Simulation', payInput)
      setBusy(false)
      if (simRes.ok) {
        setCheckoutPlan(null)
        setPayInput('')
      } else {
        setPayErr(simRes.error || 'Activation impossible.')
      }
      return
    }

    const providerLabel = flowMode === 'hosted'
      ? 'SasPay Checkout'
      : (activeNet?.label || 'Mobile Money')

    const res = await processPaymentCheckout({
      purchaseKind: selectedMicro ? 'pass' : 'subscription',
      planId: selected.id as any,
      billing: selected.effectiveBilling,
      provider: activeNet?.provider || 'Mobile Money',
      customerRef: flowMode === 'hosted' || isCardNet ? payInput.trim() : payInput.trim(),
      countryIso,
      networkCode: flowMode === 'hosted' ? 'hosted' : networkCode,
      otp: needsPreOtp ? otpCode.trim() : undefined,
      flow: flowMode,
      idempotencyKey: intentKeyRef.current
    }, false)

    setBusy(false)

    if (!res.ok) {
      if (res.otpRequired) {
        setForcePreOtp(true)
        if (res.otpInstructions) setServerOtpHint(res.otpInstructions)
      }
      setPayErr(res.error)
      return
    }

    intentKeyRef.current = createIntentIdempotencyKey('sub')

    const nextPending: PendingPaymentState = {
      planId: selected.id as any,
      billing: selected.effectiveBilling,
      providerLabel,
      txId: res.txId,
      paymentId: res.paymentId,
      sessionId: res.sessionId,
      checkoutUrl: res.checkoutUrl || res.paymentUrl,
      postOtpConfirm: Boolean(res.postOtpConfirm),
      status: 'PENDING'
    }
    savePendingTx(nextPending)

    const targetUrl = res.checkoutUrl || res.paymentUrl || ''
    if (res.requiresRedirect && targetUrl.trim().length > 0) {
      setPayInfo('Redirection vers la page de paiement sécurisée SasPay…')
      window.location.assign(targetUrl)
      return
    }

    if (res.postOtpConfirm) {
      setPayInfo('Saisissez le code de confirmation reçu sur votre téléphone pour finaliser le paiement.')
      return
    }

    setPayInfo('Demande envoyée sur votre téléphone. Confirmez la transaction puis cliquez sur « Vérifier mon paiement ».')
  }

  const handleConfirmPostOtp = async () => {
    if (!pendingTx?.paymentId || !postOtpCode.trim()) {
      setPayErr('Saisissez le code de confirmation reçu.')
      return
    }
    setBusy(true); setPayErr(''); setPayInfo('Validation du code en cours…')
    const ver = await confirmSaspayPaymentOtp(pendingTx.paymentId, postOtpCode.trim())
    setBusy(false)
    if (!ver.ok) {
      setPayInfo('')
      setPayErr(ver.error || 'Code invalide.')
      return
    }
    if (ver.status === 'SUCCESS' && ver.delivered) {
      applyVerifiedSubscription(
        pendingTx.planId,
        pendingTx.billing,
        pendingTx.providerLabel,
        ver.reference || pendingTx.txId
      )
      savePendingTx(null)
      setCheckoutPlan(null)
      setPostOtpCode('')
      setPayInfo('')
      return
    }
    setPayInfo('Code transmis. Cliquez sur « Vérifier mon paiement » dans quelques secondes.')
  }

  const handleRetryFailed = async () => {
    if (!pendingTx?.paymentId) {
      savePendingTx(null)
      setPayErr('')
      setPayInfo('')
      return
    }
    setBusy(true); setPayErr(''); setPayInfo('Relance du paiement en cours…')
    const r = await retrySaspayPayment({
      paymentId: pendingTx.paymentId,
      idempotencyKey: createIntentIdempotencyKey('retry')
    })
    setBusy(false)
    if (!r.ok) {
      setPayInfo('')
      setPayErr(r.error || 'Impossible de relancer ce paiement.')
      return
    }
    savePendingTx({ ...pendingTx, checkoutUrl: r.checkoutUrl || pendingTx.checkoutUrl, status: 'PENDING' })
    if (r.requiresRedirect && r.checkoutUrl) {
      window.location.assign(r.checkoutUrl)
      return
    }
    setPayInfo('Nouvelle demande envoyée sur votre téléphone. Confirmez puis cliquez sur « Vérifier mon paiement ».')
  }

  const handleVerifyNow = async () => {
    if (!pendingTx?.txId && !pendingTx?.paymentId && !pendingTx?.sessionId) return
    setBusy(true); setPayErr(''); setPayInfo('Vérification de votre paiement en cours…')
    const ver = await verifySaspayPayment({
      paymentId: pendingTx.paymentId,
      sessionId: pendingTx.sessionId,
      txId: pendingTx.txId
    })
    setBusy(false)

    if (!ver.ok) {
      setPayInfo('')
      setPayErr(ver.error || 'Vérification impossible.')
      return
    }

    if (ver.status === 'SUCCESS' && ver.delivered) {
      applyVerifiedSubscription(
        pendingTx.planId,
        pendingTx.billing,
        pendingTx.providerLabel,
        ver.reference || pendingTx.txId,
        ver.charged || undefined
      )
      savePendingTx(null)
      setCheckoutPlan(null)
      setPayInfo('')
      return
    }

    if (ver.status === 'FAILED' || ver.status === 'CANCELLED' || ver.status === 'EXPIRED') {
      savePendingTx({ ...pendingTx, paymentId: ver.paymentId || pendingTx.paymentId, status: 'FAILED' })
      setPayInfo('')
      setPayErr('Le paiement n’a pas abouti ou a été annulé. Vous pouvez le relancer ci-dessous.')
      return
    }

    setPayInfo('Paiement en attente de validation sur votre téléphone. Votre accès sera activé dès confirmation.')
  }

  const pendingStatusLabel = pendingTx?.status === 'FAILED' ? 'Non abouti' : 'En attente'

  return (
    <div className="page sub-page">
      <div className="sub-hero">
        <span className="pill-accent">{billingSimulation ? 'Offre découverte · Activation gratuite' : 'Offres & Abonnements Kora'}</span>
        <h1>Choisissez votre formule</h1>
        <p className="mu">
          {billingSimulation
            ? 'Pendant notre phase de lancement, activez gratuitement votre formule Kora Premium ou Famille en un clic et profitez du catalogue sans publicité jusqu’en 4K.'
            : 'Sans engagement. Paiement sécurisé via SasPay par Mobile Money, Wave et Carte bancaire (Orange Money, Moov Money, Wave, MTN MoMo, Visa / Mastercard).'}
        </p>

        <div className="billing-toggle" role="group" aria-label="Fréquence de facturation">
          <button type="button" className={'chip' + (billing === 'month' ? ' on' : '')} onClick={() => setBilling('month')}>Mensuel</button>
          <button type="button" className={'chip' + (billing === 'year' ? ' on' : '')} onClick={() => setBilling('year')}>
            Annuel <span className="save-tag">2 mois offerts</span>
          </button>
        </div>
      </div>

      {billingSimulation && (
        <div className="sim-banner" role="note">
          <Icon n="sparkles" s={18} />
          <div>
            <strong>Accès découverte offert</strong> — Choisissez la formule de votre choix ci-dessous pour l’activer immédiatement sans aucun frais et profiter du cinéma africain en haute définition.
          </div>
        </div>
      )}

      {pendingTx && (
        <section className="panel" aria-live="polite">
          <div className="panel-head">
            <div>
              <h2>Paiement en cours de confirmation</h2>
              <p className="mu">
                Référence : <strong>{pendingTx.txId}</strong> · {pendingTx.providerLabel}.
                Votre accès est activé automatiquement dès confirmation du paiement.
              </p>
            </div>
            <span className={pendingTx.status === 'FAILED' ? 'pill-accent' : 'pill-spec'}>
              {pendingStatusLabel}
            </span>
          </div>
          {pendingTx.postOtpConfirm && pendingTx.paymentId && pendingTx.status === 'PENDING' && (
            <div className="gift-redeem-row" style={{ marginBottom: 10 }}>
              <input
                className="field"
                inputMode="numeric"
                placeholder="Code OTP reçu par SMS"
                value={postOtpCode}
                onChange={e => setPostOtpCode(e.target.value)}
              />
              <button type="button" className="btn p" disabled={busy || !postOtpCode.trim()} onClick={handleConfirmPostOtp}>
                Valider le code
              </button>
            </div>
          )}
          {payInfo && <p className="status-box" role="status">{payInfo}</p>}
          {payErr && <p className="err-msg" role="alert">{payErr}</p>}
          <div className="btns flush">
            <button type="button" className="btn p" disabled={busy} onClick={handleVerifyNow}>
              <Icon n="check" s={18} />
              {busy ? 'Vérification…' : 'Vérifier mon paiement'}
            </button>
            {pendingTx.status === 'FAILED' && pendingTx.paymentId && (
              <button type="button" className="btn" disabled={busy} onClick={handleRetryFailed}>
                Relancer le paiement
              </button>
            )}
            {pendingTx.checkoutUrl && (
              <a className="btn" href={pendingTx.checkoutUrl}>
                Ouvrir la page de paiement
              </a>
            )}
            <button type="button" className="btn" disabled={busy} onClick={() => { savePendingTx(null); setPayInfo(''); setPayErr('') }}>
              Fermer ce suivi
            </button>
          </div>
        </section>
      )}

      {/* Micro-forfaits Express : Pass 24h & Pass Week-end */}
      <section className="micro-pass-section">
        <div className="row-head">
          <div>
            <h2><Icon n="zap" s={19} /> Pass Express sans engagement</h2>
            <p className="mu">Débloquez Kora pour une soirée ou tout le week-end par Mobile Money, sans renouvellement automatique.</p>
          </div>
        </div>
        <div className="micro-pass-grid">
          {MICRO_PASSES.map(mp => {
            const isCurrent = st.plan === mp.id
            return (
              <article key={mp.id} className={'micro-pass-card' + (isCurrent ? ' current' : '')}>
                <div className="micro-pass-top">
                  <div>
                    <span className="pill-accent">{mp.durationLabel}</span>
                    <h3>{mp.name}</h3>
                    <p className="mu">{mp.tagline}</p>
                  </div>
                  <strong className="micro-pass-price">{mp.priceXof.toLocaleString('fr-FR')} FCFA</strong>
                </div>
                <ul className="plan-feats compact-feats">
                  {mp.perks.map(pk => (
                    <li key={pk}><Icon n="check" s={15} /><span>{pk}</span></li>
                  ))}
                </ul>
                {isCurrent ? (
                  <span className="pill-ok">Pass actuellement actif</span>
                ) : billingSimulation ? (
                  <button type="button" className="btn p" disabled={busy} onClick={() => activateFreeSimulation(mp.id)}>
                    Activer {mp.name} gratuitement
                  </button>
                ) : (
                  <button type="button" className="btn p" disabled={busy} onClick={() => openCheckoutModal(mp.id)}>
                    Prendre le {mp.name} · {mp.priceXof} FCFA
                  </button>
                )}
              </article>
            )
          })}
        </div>
      </section>

      <div className="plans">
        {PLANS.map(plan => {
          const isCurrent = st.plan === plan.id
          const price = billing === 'year' ? plan.priceYear : plan.priceMonth
          return (
            <section key={plan.id} className={'plan-card' + (plan.id === 'premium' ? ' featured' : '') + (isCurrent ? ' current' : '')}>
              <div className="plan-top">
                <h2>{plan.name}</h2>
                {plan.id === 'premium' && <span className="pill-accent">Populaire</span>}
                {isCurrent && <span className="pill-spec">Votre formule</span>}
              </div>
              <p className="mu">{plan.tagline}</p>
              <p className="price">
                {price.toLocaleString('fr-FR')} FCFA
                <small>{price === 0 ? ' · pour toujours' : billing === 'year' ? ' / an' : ' / mois'}</small>
              </p>
              <ul className="plan-feats">
                {plan.features.map(f => (
                  <li key={f}><Icon n="check" s={16} /><span>{f}</span></li>
                ))}
              </ul>
              {isCurrent ? (
                <div className="plan-status">
                  {plan.id !== 'free' && (
                    st.cancelAtPeriodEnd
                      ? <button type="button" className="btn wide-btn" onClick={() => cancelSubscription(false)}>Réactiver le renouvellement</button>
                      : <button type="button" className="btn wide-btn" onClick={() => cancelSubscription(true)}>Programmer la résiliation</button>
                  )}
                </div>
              ) : plan.id === 'free' ? (
                <button type="button" className="btn wide-btn" onClick={() => subscribePlan('free', 'month', 'Aucun')}>
                  Revenir à Gratuit
                </button>
              ) : billingSimulation ? (
                <div className="plan-actions">
                  <button type="button" className="btn p wide-btn" disabled={busy} onClick={() => activateFreeSimulation(plan.id)}>
                    Activer {plan.name} gratuitement
                  </button>
                  <button type="button" className="lnk small-lnk" onClick={() => openCheckoutModal(plan.id)}>
                    Payer par Mobile Money ou Carte
                  </button>
                </div>
              ) : (
                <button type="button" className="btn p wide-btn" onClick={() => openCheckoutModal(plan.id)}>
                  Payer et activer {plan.name}
                </button>
              )}
            </section>
          )
        })}
      </div>

      {st.plan !== 'free' && (
        <section className="panel">
          <h2>Statut de votre abonnement</h2>
          <p>
            Formule actuelle : <strong>Kora {currentPlan.name}</strong>
            {currentMicro ? ` (accès temporaire)` : ` (${st.billing === 'year' ? 'facturation annuelle' : 'facturation mensuelle'})`}.
            {st.cancelAtPeriodEnd
              ? ` Fin d’accès le ${fmtDate(st.periodEnd)}.`
              : ` Prochain renouvellement le ${fmtDate(st.periodEnd)}.`}
          </p>
        </section>
      )}

      <GiftAndReferralSection />

      {st.invoices.length > 0 && (
        <section className="panel">
          <h2>Historique des factures</h2>
          <div className="tw">
            <table>
              <thead>
                <tr><th>Référence</th><th>Date</th><th>Offre</th><th>Moyen</th><th>Montant débité</th><th>Statut</th></tr>
              </thead>
              <tbody>
                {st.invoices.map(inv => (
                  <tr key={inv.id}>
                    <td>{inv.reference}</td>
                    <td>{fmtDate(inv.date)}</td>
                    <td>Kora {inv.planName} ({inv.billing === 'year' ? 'an' : 'mois'})</td>
                    <td>{inv.provider}</td>
                    <td>{inv.amountXof.toLocaleString('fr-FR')} FCFA</td>
                    <td><span className={inv.status === 'paid' ? 'pill-ok' : 'pill-spec'}>{inv.status === 'paid' ? 'Payée' : 'En attente'}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <Modal open={!!selected} onClose={() => setCheckoutPlan(null)} title={selected ? `Paiement · Kora ${selected.name}` : ''} maxWidth={560}>
        {selected && (
          pendingTx && pendingTx.planId === selected.id ? (
            <div className="form">
              <div className="checkout-summary">
                <div>
                  <strong>Vérification du paiement</strong>
                  <small className="mu">Référence : {pendingTx.txId}</small>
                </div>
                <span className={pendingTx.status === 'FAILED' ? 'pill-accent' : 'pill-spec'}>
                  {pendingStatusLabel}
                </span>
              </div>

              {pendingTx.postOtpConfirm && pendingTx.paymentId && pendingTx.status === 'PENDING' && (
                <label>
                  Code de confirmation reçu par SMS
                  <div className="gift-redeem-row">
                    <input
                      className="field"
                      inputMode="numeric"
                      placeholder="Ex. 123456"
                      value={postOtpCode}
                      onChange={e => setPostOtpCode(e.target.value)}
                    />
                    <button type="button" className="btn p" disabled={busy || !postOtpCode.trim()} onClick={handleConfirmPostOtp}>
                      Valider
                    </button>
                  </div>
                </label>
              )}

              {payInfo && <p className="status-box" role="status">{payInfo}</p>}
              {payErr && <p className="err-msg" role="alert">{payErr}</p>}

              <div className="btns">
                <button type="button" className="btn p" disabled={busy} onClick={handleVerifyNow}>
                  <Icon n="check" s={18} />
                  {busy ? 'Vérification…' : 'Vérifier mon paiement'}
                </button>
                {pendingTx.status === 'FAILED' && pendingTx.paymentId && (
                  <button type="button" className="btn" disabled={busy} onClick={handleRetryFailed}>
                    Relancer
                  </button>
                )}
                {pendingTx.checkoutUrl && (
                  <a className="btn" href={pendingTx.checkoutUrl}>
                    Ouvrir la page de paiement
                  </a>
                )}
                <button type="button" className="btn" disabled={busy} onClick={() => { savePendingTx(null); setPayInfo(''); setPayErr('') }}>
                  Nouveau moyen de paiement
                </button>
              </div>
            </div>
          ) : (
            <form className="form" onSubmit={confirmPayment}>
              <div className="checkout-summary">
                <div>
                  <strong>Kora {selected.name}</strong>
                  <small className="mu">
                    {selectedMicro
                      ? `${selectedMicro.durationLabel} · fin automatique sans prélèvement`
                      : billing === 'year'
                        ? 'Facturation annuelle (2 mois offerts)'
                        : 'Facturation mensuelle · sans engagement'}
                  </small>
                </div>
                <strong className="checkout-price">
                  {(selected.effectiveBilling === 'year' ? selected.priceYear : selected.priceMonth).toLocaleString('fr-FR')} FCFA
                </strong>
              </div>

              <div className="chips" role="radiogroup" aria-label="Mode de paiement">
                <button
                  type="button"
                  role="radio"
                  aria-checked={flowMode === 'softpay'}
                  className={'chip' + (flowMode === 'softpay' ? ' on' : '')}
                  onClick={() => { setFlowMode('softpay'); setPayErr(''); setPayInfo('') }}
                >
                  Mobile Money / Carte direct
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={flowMode === 'hosted'}
                  className={'chip' + (flowMode === 'hosted' ? ' on' : '')}
                  onClick={() => { setFlowMode('hosted'); setPayErr(''); setPayInfo('') }}
                >
                  Page de paiement SasPay
                </button>
              </div>

              {flowMode === 'hosted' ? (
                <p className="status-box">
                  Vous allez être redirigé vers la page de paiement sécurisée SasPay où tous les moyens Mobile Money, Wave et Carte bancaire de votre pays sont proposés.
                </p>
              ) : (
                <>
                  <div className="inline">
                    <label>Pays
                      <Select value={countryIso} onChange={e => onCountryChange(e.target.value)}>
                        {SASPAY_COUNTRIES.map(c => (
                          <option key={c.iso} value={c.iso}>{c.name} ({c.dialCode})</option>
                        ))}
                      </Select>
                    </label>

                    <label>Moyen de paiement
                      <Select
                        value={networkCode}
                        onChange={e => {
                          setNetworkCode(e.target.value)
                          intentKeyRef.current = createIntentIdempotencyKey('sub')
                          setOtpCode('')
                          setForcePreOtp(false)
                          setServerOtpHint('')
                          setPayErr('')
                          setPayInfo('')
                        }}
                      >
                        {activeCountry.networks.map(n => (
                          <option key={n.code} value={n.code}>{n.label}</option>
                        ))}
                        <option value="card">Carte bancaire (Visa / Mastercard)</option>
                      </Select>
                    </label>
                  </div>

                  {isCardNet ? (
                    <p className="status-box">
                      Vous serez redirigé vers l’interface sécurisée 3D Secure pour régler par carte Visa ou Mastercard.
                    </p>
                  ) : (
                    <>
                      <label>Numéro Mobile Money ({activeCountry.name})
                        <input
                          className="field"
                          required
                          inputMode="tel"
                          placeholder={`${activeCountry.dialCode} 76 00 00 00`}
                          value={payInput}
                          onChange={e => setPayInput(e.target.value)}
                        />
                      </label>

                      {activeNet && 'hint' in activeNet && activeNet.hint && !needsPreOtp && (
                        <p className="mu small-note">{activeNet.hint}</p>
                      )}

                      {needsPreOtp && (
                        <label>
                          Code de validation ({activeNet?.label})
                          {(serverOtpHint || ('otpInstructions' in activeNet && activeNet.otpInstructions)) && (
                            <small className="mu">{serverOtpHint || ('otpInstructions' in activeNet ? activeNet.otpInstructions : '')}</small>
                          )}
                          <input
                            className="field"
                            required
                            inputMode="numeric"
                            placeholder="Ex. 123456"
                            value={otpCode}
                            onChange={e => setOtpCode(e.target.value)}
                          />
                        </label>
                      )}
                    </>
                  )}
                </>
              )}

              {payInfo && <p className="status-box" role="status">{payInfo}</p>}
              {payErr && <p className="err-msg" role="alert">{payErr}</p>}

              <p className="mu small-note">
                {billingSimulation
                  ? 'Mode découverte actif : aucun débit ne sera effectué.'
                  : 'Paiement chiffré via SasPay. Votre accès est activé automatiquement dès confirmation.'}
              </p>

              <div className="btns">
                <button type="button" className="btn" onClick={() => setCheckoutPlan(null)}>Annuler</button>
                <button type="submit" className="btn p" disabled={busy}>
                  <Icon n="card" s={18} />
                  {busy
                    ? 'Préparation du paiement…'
                    : `Payer ${(selected.effectiveBilling === 'year' ? selected.priceYear : selected.priceMonth).toLocaleString('fr-FR')} FCFA`}
                </button>
              </div>
            </form>
          )
        )}
      </Modal>

      <Footer />
    </div>
  )
}

export const NotFound = () => (
  <div className="page nf">
    <p className="serif big">404</p>
    <h1>Cette page n’existe pas</h1>
    <p className="mu">Le lien est peut-être ancien, ou ce titre a quitté le catalogue Kora.</p>
    <a className="btn p" href="#/">Retour à l’accueil</a>
  </div>
)
