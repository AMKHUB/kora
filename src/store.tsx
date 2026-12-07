import { createContext, useContext, useEffect, useState, useCallback, ReactNode } from 'react'
import { apiGet, apiPost, AuthUser, consumeAuthRedirectTokens } from './api'
import { processPaymentCheckout } from './billing'
import { getStoredItemSnapshots, subscribeOfflineChanges } from './offline'

export type SessionState = { user: AuthUser }

export type Episode = {
  id?: number
  number: number
  title: string
  synopsis?: string
  duration_min: number
  intro_end_sec?: number
}

export type Item = {
  id: number
  title: string
  type: 'film' | 'serie' | 'doc' | 'court'
  year: number
  country: string
  langs: string[]
  subtitles?: string[]
  genres: string[]
  age: string
  dur: number
  seasons?: number
  episodesBySeason?: Record<number, Episode[]>
  director: string
  cast: string[]
  synopsis: string
  poster?: string
  backdrop?: string
  trailer?: string
  clipUrl?: string
  rentalPriceXof?: number
  premiereAt?: string
  quality?: '4K' | 'HD'
  hdr?: boolean
  audioDesc?: boolean
  badge?: string
  isTrending?: boolean
  isNew?: boolean
  isExclusive?: boolean
  creatorId?: string
  creatorName?: string
  creatorVerified?: boolean
}

export type EditorialCollection = {
  id: number
  title: string
  subtitle?: string
  badge: string
  titleIds: number[]
}

export type Catalog = {
  items: Item[]
  hero: number
  heroes?: number[]
  rows: Record<string, number[]>
  collections?: EditorialCollection[]
}

export type PlanId = 'free' | 'pass_24h' | 'pass_weekend' | 'premium' | 'family'
export type ThemeMode = 'dark' | 'black' | 'light'

export type ActiveRental = {
  titleId: number
  expiresAt: string
}

export type GiftCodeEntry = {
  code: string
  planId: string
  durationDays: number
  amountXof: number
  recipientNote?: string
  status: string
  createdAt: string
}

export type Profile = {
  id: string
  name: string
  avatar: string
  kid: boolean
  list: number[]
  hist: Record<number, number>
  epHist: Record<string, number>
  lastEp?: Record<number, { s: number; e: number }>
  rate: Record<number, string>
  hasPin?: boolean
}

export type BillingCycle = 'month' | 'year' | '24h' | 'weekend'

export type Invoice = {
  id: string
  date: string
  planId: PlanId
  planName: string
  billing: BillingCycle
  amountXof: number
  provider: string
  reference: string
  status: 'paid' | 'pending'
}

export type DeviceInfo = {
  id: string
  name: string
  platform: string
  lastSeen: string
  current?: boolean
  revoked?: boolean
}

export type AppNotification = {
  id: string
  title: string
  body: string
  kind: 'release' | 'account' | 'info'
  link?: string
  read: boolean
  date: string
}

export type Toast = {
  id: number
  msg: string
  kind?: 'ok' | 'err' | 'info'
}

export type State = {
  profiles: Profile[]
  cur: string
  plan: PlanId
  billing: BillingCycle
  cancelAtPeriodEnd: boolean
  periodEnd: string
  invoices: Invoice[]
  devices: DeviceInfo[]
  notifications: AppNotification[]
  recentSearches: string[]
  theme: ThemeMode
  subLang: string
  audioLang: string
  subSize: 'petit' | 'normal' | 'grand'
  defaultQuality: string
  dataSaver: boolean
  autoNext: boolean
  accountName: string
  accountCountry: string
  referralCode: string
  rentals: ActiveRental[]
  giftCodes: GiftCodeEntry[]
  premiereReminders: number[]
  followedCreators: string[]
  deviceAlerts: boolean
}

const KEY = 'kora-state-v3'
const DEVICE_KEY = 'kora-device-id'
const OFFLINE_CAT_KEY = 'kora-offline-catalog-v1'
const OFFLINE_SESSION_KEY = 'kora-offline-session-v1'
const PENDING_PROGRESS_KEY = 'kora-pending-progress-v1'
const FIRED_ALERTS_KEY = 'kora-fired-alerts-v1'
const WHO_WATCHING_KEY = 'kora-who-watching'

type PendingProgressItem = {
  profileId: string
  titleId: number
  positionSec: number
  seasonNum?: number
  episodeNum?: number
}

function queuePendingProgress(entry: PendingProgressItem) {
  try {
    const raw = localStorage.getItem(PENDING_PROGRESS_KEY)
    const list: PendingProgressItem[] = raw ? JSON.parse(raw) : []
    const filtered = (Array.isArray(list) ? list : []).filter(
      x => !(
        x.profileId === entry.profileId
        && x.titleId === entry.titleId
        && (x.seasonNum || 0) === (entry.seasonNum || 0)
        && (x.episodeNum || 0) === (entry.episodeNum || 0)
      )
    )
    filtered.push(entry)
    localStorage.setItem(PENDING_PROGRESS_KEY, JSON.stringify(filtered.slice(-60)))
  } catch { /* ignoré */ }
}

export const AVATARS = [
  { id: 'gold', label: 'Or Kora', bg: '#2C2410', fg: '#F2C334', ring: '#F2C334' },
  { id: 'emerald', label: 'Forêt Mandé', bg: '#132919', fg: '#53C462', ring: '#2F9E3C' },
  { id: 'crimson', label: 'Terre rouge', bg: '#2E1312', fg: '#F26D6A', ring: '#DE1310' },
  { id: 'sahel', label: 'Sable d’ocre', bg: '#2A2116', fg: '#E8B95B', ring: '#C28E2C' },
  { id: 'indigo', label: 'Indigo Ségou', bg: '#171E2E', fg: '#8AB0F2', ring: '#4C76C9' },
  { id: 'cream', label: 'Ivoire', bg: '#26231C', fg: '#EDEBE4', ring: '#9E9C95' }
]

export const PLANS: {
  id: PlanId
  name: string
  tagline: string
  priceMonth: number
  priceYear: number
  screens: number
  profiles: number
  quality: string
  ads: boolean
  downloads: boolean
  features: string[]
}[] = [
  {
    id: 'free',
    name: 'Gratuit',
    tagline: 'Découvrez le cinéma africain librement',
    priceMonth: 0,
    priceYear: 0,
    screens: 1,
    profiles: 2,
    quality: 'HD 720p',
    ads: true,
    downloads: false,
    features: [
      'Accès au catalogue public avec publicité courte',
      'Qualité vidéo jusqu’à HD 720p',
      '1 écran à la fois · 2 profils (dont profil enfant)',
      'Sous-titres Français, English et Bambara'
    ]
  },
  {
    id: 'premium',
    name: 'Premium',
    tagline: 'L’expérience cinéma sans interruption',
    priceMonth: 2500,
    priceYear: 25000,
    screens: 2,
    profiles: 4,
    quality: 'Full HD 1080p',
    ads: false,
    downloads: true,
    features: [
      'Zéro publicité sur tous les films, séries et docs',
      'Qualité Full HD 1080p & son stéréo / 5.1',
      '2 écrans simultanés · 4 profils personnalisés',
      'Téléchargements hors connexion sur mobile',
      'Accès prioritaire aux exclusivités Kora'
    ]
  },
  {
    id: 'family',
    name: 'Famille & Cinéma',
    tagline: 'Pour tout le foyer en Ultra HD 4K',
    priceMonth: 4500,
    priceYear: 45000,
    screens: 4,
    profiles: 6,
    quality: '4K Ultra HD + HDR',
    ads: false,
    downloads: true,
    features: [
      'Qualité 4K Ultra HD & HDR sur les œuvres restaurées et originales',
      '4 écrans simultanés · 6 profils avec code PIN sécurisé',
      'Zéro publicité · Contrôle parental renforcé',
      'Téléchargements illimités sur mobile',
      'Avant-premières et sélections festivals (FESPACO)'
    ]
  }
]

export const MICRO_PASSES: {
  id: 'pass_24h' | 'pass_weekend'
  name: string
  durationLabel: string
  priceXof: number
  billing: '24h' | 'weekend'
  tagline: string
  downloads: boolean
  perks: string[]
}[] = [
  {
    id: 'pass_24h',
    name: 'Pass 24h',
    durationLabel: '24 heures',
    priceXof: 200,
    billing: '24h',
    tagline: 'Idéal pour une soirée cinéma sans engagement',
    downloads: false,
    perks: ['Tout le catalogue sans publicité', 'Qualité Full HD 1080p', 'Fin automatique après 24h (aucun prélèvement)']
  },
  {
    id: 'pass_weekend',
    name: 'Pass Week-end',
    durationLabel: '72 heures',
    priceXof: 500,
    billing: 'weekend',
    tagline: '3 jours complets avec téléchargement hors ligne inclus',
    downloads: true,
    perks: ['72h sans publicité sur 2 écrans', 'Téléchargements hors connexion inclus', 'Fin automatique après 72h']
  }
]

function detectDevice(): DeviceInfo {
  let id = 'dev-local'
  try {
    id = localStorage.getItem(DEVICE_KEY) || (crypto.randomUUID?.() || 'dev-' + Date.now())
    localStorage.setItem(DEVICE_KEY, id)
  } catch { /* ignoré */ }
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  const os = /Windows/i.test(ua) ? 'Windows' : /Mac OS/i.test(ua) ? 'macOS' : /Android/i.test(ua) ? 'Android' : /iPhone|iPad/i.test(ua) ? 'iOS' : /Linux/i.test(ua) ? 'Linux' : 'Appareil web'
  const br = /Edg\//i.test(ua) ? 'Edge' : /Chrome\//i.test(ua) ? 'Chrome' : /Firefox\//i.test(ua) ? 'Firefox' : /Safari/i.test(ua) ? 'Safari' : 'Navigateur'
  return { id, name: `${br} sur ${os}`, platform: os, lastSeen: new Date().toISOString(), current: true }
}

export async function hashPin(pin: string): Promise<string> {
  const clean = pin.trim()
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`kora-pin:${clean}`))
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('')
  }
  return 'raw:' + clean
}

const init: State = {
  profiles: [
    { id: 'p1', name: 'Moi', avatar: 'gold', kid: false, list: [], hist: {}, epHist: {}, rate: {} }
  ],
  cur: 'p1',
  plan: 'free',
  billing: 'month',
  cancelAtPeriodEnd: false,
  periodEnd: new Date(Date.now() + 86400000 * 30).toISOString(),
  invoices: [],
  devices: [detectDevice()],
  notifications: [],
  recentSearches: [],
  theme: 'dark',
  subLang: 'Français',
  audioLang: 'Original',
  subSize: 'normal',
  defaultQuality: 'Auto',
  dataSaver: false,
  autoNext: true,
  accountName: '',
  accountCountry: 'Mali',
  referralCode: '',
  rentals: [],
  giftCodes: [],
  premiereReminders: [],
  followedCreators: [],
  deviceAlerts: false
}

function loadPrefs(): State {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return init
    const parsed = JSON.parse(raw)
    return {
      ...init,
      theme: parsed.theme || 'dark',
      subLang: parsed.subLang || 'Français',
      audioLang: parsed.audioLang || 'Original',
      subSize: parsed.subSize || 'normal',
      defaultQuality: parsed.defaultQuality || 'Auto',
      dataSaver: Boolean(parsed.dataSaver),
      deviceAlerts: Boolean(parsed.deviceAlerts),
      autoNext: parsed.autoNext ?? true,
      recentSearches: Array.isArray(parsed.recentSearches) ? parsed.recentSearches : []
    }
  } catch {
    return init
  }
}

async function loadCatalog(): Promise<Catalog> {
  const res = await apiGet<Catalog>('/api/catalog')
  if (res.ok && Array.isArray(res.data?.items)) {
    const items = res.data.items.filter((i: any) => typeof i.poster === 'string' && i.poster.trim().length > 0)
    const payload: Catalog = { ...res.data, items }
    try {
      localStorage.setItem(OFFLINE_CAT_KEY, JSON.stringify(payload))
    } catch { /* quota ignoré */ }
    return payload
  }

  let cached: Catalog = { items: [], hero: 0, heroes: [], rows: {} }
  try {
    const raw = localStorage.getItem(OFFLINE_CAT_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed?.items)) cached = parsed
    }
  } catch { /* ignoré */ }

  const snapshots = await getStoredItemSnapshots().catch(() => [] as Item[])
  if (snapshots.length) {
    const map = new Map<number, Item>()
    for (const i of cached.items) map.set(i.id, i)
    for (const snap of snapshots) {
      const prev = map.get(snap.id)
      map.set(snap.id, prev ? { ...prev, poster: snap.poster || prev.poster } : snap)
    }
    cached = { ...cached, items: Array.from(map.values()) }
  }
  return cached
}

type Ctx = {
  st: State
  profile: Profile
  cat: Catalog | null
  items: Item[]
  byId: (id: number) => Item | undefined
  session: SessionState | null
  isOnline: boolean
  authReady: boolean
  authConfigured: boolean
  billingSimulation: boolean
  maintenanceMode: boolean
  maintenanceMessage: string
  role: string
  isPremium: boolean
  canDownload: boolean
  hasRental: (titleId: number) => boolean
  addRentalLocal: (titleId: number, expiresAt?: string) => void
  addGiftCodeLocal: (entry: GiftCodeEntry) => void
  redeemGiftCode: (code: string) => Promise<{ ok: boolean; error?: string }>
  applyReferralCode: (code: string) => Promise<{ ok: boolean; error?: string; message?: string }>
  togglePremiereReminder: (titleId: number) => Promise<void>
  toggleFollowCreator: (creatorId: string, label?: string) => Promise<void>
  enableDeviceAlerts: (on: boolean) => Promise<void>
  whoIsWatchingOpen: boolean
  openWhoIsWatching: () => void
  confirmWhoIsWatching: (profileId: string) => void
  installPromptAvailable: boolean
  triggerInstallApp: () => Promise<'installed' | 'ios-guide' | 'unavailable'>
  unreadCount: number
  toasts: Toast[]
  toast: (msg: string, kind?: Toast['kind']) => void
  dismissToast: (id: number) => void
  requireAuth: (actionLabel?: string) => boolean
  refreshSession: () => Promise<void>
  updatePlatformSettings: (patch: { billingSimulation?: boolean; maintenanceMode?: boolean; maintenanceMessage?: string }) => Promise<boolean>
  signOut: () => Promise<void>
  reloadCatalog: () => void
  toggleList: (id: number) => void
  progress: (id: number, s: number, season?: number, episode?: number) => void
  removeHistory: (id: number) => void
  clearHistory: () => void
  rate: (id: number, r: string) => void
  addProfile: (name: string, kid: boolean, avatar: string, pin?: string) => Promise<void>
  updateProfile: (id: string, patch: { name?: string; kid?: boolean; avatar?: string; pin?: string | null }) => Promise<void>
  deleteProfile: (id: string) => Promise<void>
  selectProfile: (id: string) => void
  verifyProfilePin: (profileId: string, pin: string) => Promise<boolean>
  subscribePlan: (planId: PlanId, billing: BillingCycle, provider: string, customerRef?: string) => Promise<{ ok: boolean; error?: string }>
  applyVerifiedSubscription: (planId: PlanId, billing: BillingCycle, provider: string, reference: string, chargedAmount?: string | number) => void
  cancelSubscription: (cancel: boolean) => void
  updateAccount: (name: string, country: string) => Promise<void>
  revokeDevice: (deviceId: string) => Promise<void>
  markNotificationsRead: (id?: string) => void
  addRecentSearch: (q: string) => void
  submitReport: (titleId: number, reason: string) => Promise<boolean>
  setTheme: (t: ThemeMode) => void
  set: (p: Partial<State>) => void
}

const C = createContext<Ctx>(null!)
export const useApp = () => useContext(C)

export function Provider({ children }: { children: ReactNode }) {
  const [st, setSt] = useState<State>(loadPrefs)
  const [cat, setCat] = useState<Catalog | null>(null)
  const [offlineSnapshots, setOfflineSnapshots] = useState<Item[]>([])
  const [session, setSession] = useState<SessionState | null>(null)
  const [isOnline, setIsOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false))
  const [authReady, setAuthReady] = useState(false)
  const [authConfigured, setAuthConfigured] = useState(true)
  const [billingSimulation, setBillingSimulation] = useState(true)
  const [maintenanceMode, setMaintenanceMode] = useState(false)
  const [maintenanceMessage, setMaintenanceMessage] = useState('Nous effectuons une mise à jour pour améliorer votre expérience cinéma sur Kora. Le service sera de retour très bientôt.')
  const [role, setRole] = useState('user')
  const [toasts, setToasts] = useState<Toast[]>([])
  const [whoIsWatchingOpen, setWhoIsWatchingOpen] = useState(false)
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null)
  const [isStandaloneApp, setIsStandaloneApp] = useState(() => {
    if (typeof window === 'undefined') return false
    return window.matchMedia?.('(display-mode: standalone)').matches || Boolean((navigator as any).standalone)
  })

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault()
      setDeferredPrompt(e)
    }
    const onAppInstalled = () => {
      setDeferredPrompt(null)
      setIsStandaloneApp(true)
    }
    window.addEventListener('beforeinstallprompt', onBeforeInstall)
    window.addEventListener('appinstalled', onAppInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall)
      window.removeEventListener('appinstalled', onAppInstalled)
    }
  }, [])

  const toast = useCallback((msg: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.floor(Math.random() * 1000)
    setToasts(list => [...list.slice(-3), { id, msg, kind }])
    window.setTimeout(() => setToasts(list => list.filter(t => t.id !== id)), 3800)
  }, [])

  const dismissToast = useCallback((id: number) => {
    setToasts(list => list.filter(t => t.id !== id))
  }, [])

  const requireAuth = useCallback((actionLabel?: string) => {
    if (session) return true
    toast(actionLabel ? `Connectez-vous pour ${actionLabel}.` : 'Connectez-vous pour accéder à cette fonctionnalité.', 'info')
    location.hash = '#/connexion'
    return false
  }, [session, toast])

  // Appliquer le thème de marque sur <html> et <meta name="theme-color">
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', st.theme)
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) {
      meta.setAttribute('content', st.theme === 'light' ? '#FBF9F4' : st.theme === 'black' ? '#000000' : '#16140F')
    }
  }, [st.theme])

  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify({
        theme: st.theme,
        subLang: st.subLang,
        audioLang: st.audioLang,
        subSize: st.subSize,
        defaultQuality: st.defaultQuality,
        dataSaver: st.dataSaver,
        deviceAlerts: st.deviceAlerts,
        autoNext: st.autoNext,
        recentSearches: st.recentSearches
      }))
    } catch { /* stockage indisponible */ }
  }, [st.theme, st.subLang, st.audioLang, st.subSize, st.defaultQuality, st.dataSaver, st.deviceAlerts, st.autoNext, st.recentSearches])

  const reloadCatalog = useCallback(() => {
    loadCatalog().then(setCat).catch(() => setCat({ items: [], hero: 0, rows: {} }))
  }, [])

  useEffect(() => { reloadCatalog() }, [reloadCatalog])

  useEffect(() => {
    const syncSnapshots = () => {
      getStoredItemSnapshots(session?.user.id).then(setOfflineSnapshots).catch(() => {})
    }
    syncSnapshots()
    return subscribeOfflineChanges(syncSnapshots)
  }, [session?.user.id])

  const refreshSession = useCallback(async () => {
    const r = await apiGet<{
      configured: boolean
      billingMode: string
      maintenanceMode?: boolean
      maintenanceMessage?: string
      user: AuthUser | null
      role: string
    }>('/api/auth?action=session')
    if (r.ok) {
      setAuthConfigured(!!r.data.configured)
      setBillingSimulation(r.data.billingMode !== 'live')
      setMaintenanceMode(!!r.data.maintenanceMode)
      if (r.data.maintenanceMessage) setMaintenanceMessage(r.data.maintenanceMessage)
      if (r.data.user) {
        setSession({ user: r.data.user })
        setRole(r.data.role || 'user')
      } else {
        setSession(null)
        setRole('user')
        try { localStorage.removeItem(OFFLINE_SESSION_KEY) } catch { /* ignoré */ }
      }
    } else if (r.status === 0) {
      // Mode hors ligne (avion ou coupure réseau) : restaurer la session locale vérifiée (< 30 jours)
      try {
        const raw = localStorage.getItem(OFFLINE_SESSION_KEY)
        if (raw) {
          const saved = JSON.parse(raw)
          if (saved?.user?.id && Date.now() - Number(saved.savedAt || 0) < 30 * 86_400_000) {
            setSession({ user: saved.user })
            setRole(saved.role || 'user')
            if (typeof saved.billingSimulation === 'boolean') setBillingSimulation(saved.billingSimulation)
            setSt(s => ({
              ...s,
              plan: saved.plan || s.plan,
              billing: saved.billing || s.billing,
              cancelAtPeriodEnd: Boolean(saved.cancelAtPeriodEnd),
              periodEnd: saved.periodEnd || s.periodEnd,
              profiles: Array.isArray(saved.profiles) && saved.profiles.length ? saved.profiles : s.profiles,
              cur: saved.cur || s.cur,
              accountName: saved.accountName ?? s.accountName,
              accountCountry: saved.accountCountry || s.accountCountry
            }))
            setAuthReady(true)
            return
          }
        }
      } catch { /* ignoré */ }
      setSession(null)
      setRole('user')
    } else {
      setSession(null)
      setRole('user')
    }
    setAuthReady(true)
  }, [])

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true)
      refreshSession()
      reloadCatalog()
    }
    const onOffline = () => setIsOnline(false)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [refreshSession, reloadCatalog])

  useEffect(() => {
    if (!session?.user?.id) return
    try {
      localStorage.setItem(OFFLINE_SESSION_KEY, JSON.stringify({
        user: session.user,
        role,
        billingSimulation,
        plan: st.plan,
        billing: st.billing,
        cancelAtPeriodEnd: st.cancelAtPeriodEnd,
        periodEnd: st.periodEnd,
        profiles: st.profiles,
        cur: st.cur,
        accountName: st.accountName,
        accountCountry: st.accountCountry,
        savedAt: Date.now()
      }))
    } catch { /* ignoré */ }
  }, [
    session?.user,
    role,
    billingSimulation,
    st.plan,
    st.billing,
    st.cancelAtPeriodEnd,
    st.periodEnd,
    st.profiles,
    st.cur,
    st.accountName,
    st.accountCountry
  ])

  const updatePlatformSettings = useCallback(async (patch: { billingSimulation?: boolean; maintenanceMode?: boolean; maintenanceMessage?: string }) => {
    const r = await apiPost<{ platformSettings?: { billingSimulation: boolean; maintenanceMode: boolean; maintenanceMessage: string } }>('/api/admin?action=platform-settings', patch)
    if (!r.ok) {
      toast(r.data.error || 'Impossible de modifier ce réglage.', 'err')
      return false
    }
    if (r.data.platformSettings) {
      setBillingSimulation(r.data.platformSettings.billingSimulation)
      setMaintenanceMode(r.data.platformSettings.maintenanceMode)
      setMaintenanceMessage(r.data.platformSettings.maintenanceMessage)
    }
    return true
  }, [toast])

  useEffect(() => {
    let active = true
    ;(async () => {
      const consumed = await consumeAuthRedirectTokens()
      if (!active) return
      await refreshSession()
      if (!active) return
      if (consumed.handled) {
        if (consumed.errCode) {
          const enc = encodeURIComponent(consumed.errCode)
          location.hash = consumed.flow === 'recovery'
            ? `#/reinitialisation?status=error&err=${enc}`
            : `#/confirmation?status=error&err=${enc}`
        } else if (consumed.flow === 'recovery') {
          location.hash = '#/reinitialisation?step=new'
        } else if (consumed.flow === 'confirm') {
          location.hash = '#/confirmation?status=ok'
        } else {
          location.hash = '#/'
        }
      }
    })()
    return () => { active = false }
  }, [refreshSession])

  // Synchronisation complète du compte connecté via l'API interne /api/me
  useEffect(() => {
    if (!session) return
    const curDev = detectDevice()
    ;(async () => {
      const res = await apiGet<any>('/api/me?action=sync')
      if (!res.ok || !res.data) return
      const d = res.data
      setRole(d.account?.role || role || 'user')
      const mine = (rows: any[] | null, p: string) => (rows || []).filter(x => x.profile_id === p)

      const mappedDevices: DeviceInfo[] = (d.devices || []).map((dv: any) => ({
        id: dv.id, name: dv.name, platform: dv.platform || 'Web', lastSeen: dv.last_seen_at, current: dv.name === curDev.name
      }))
      if (!mappedDevices.length) {
        mappedDevices.push(curDev)
        apiPost('/api/me?action=register-device', { name: curDev.name, platform: curDev.platform })
      }

      const dbPlan = (d.subscription?.plan_id as PlanId) || 'free'
      const mappedInvoices: Invoice[] = (d.payments || []).map((p: any) => ({
        id: String(p.id),
        date: p.created_at,
        planId: p.amount_xof >= 4500 ? 'family' : 'premium',
        planName: p.amount_xof >= 4500 ? 'Famille & Cinéma' : 'Premium',
        billing: p.amount_xof >= 20000 ? 'year' : 'month',
        amountXof: p.amount_xof,
        provider: p.provider || 'Orange Money',
        reference: p.provider_ref || `KORA-${p.id}`,
        status: p.status === 'paid' ? 'paid' : 'pending'
      }))

      const mappedNotifs: AppNotification[] = (d.notifications || []).map((n: any) => ({
        id: String(n.id), title: n.title, body: n.body, kind: n.kind || 'info', link: n.link || undefined, read: !!n.read_at, date: n.created_at
      }))

      const mappedRentals: ActiveRental[] = (d.rentals || []).map((r: any) => ({
        titleId: Number(r.title_id),
        expiresAt: r.expires_at
      }))

      const mappedGifts: GiftCodeEntry[] = (d.gift_codes || []).map((g: any) => ({
        code: g.code,
        planId: g.plan_id,
        durationDays: Number(g.duration_days || 30),
        amountXof: Number(g.amount_xof || 0),
        recipientNote: g.recipient_note || undefined,
        status: g.status || 'active',
        createdAt: g.created_at
      }))

      setSt(s => ({
        ...s,
        accountName: d.account?.name || s.accountName,
        accountCountry: d.account?.country || s.accountCountry || 'Mali',
        referralCode: d.account?.referral_code || s.referralCode || '',
        plan: dbPlan,
        cancelAtPeriodEnd: !!d.subscription?.cancel_at_period_end,
        periodEnd: d.subscription?.current_period_end || s.periodEnd,
        invoices: mappedInvoices,
        devices: mappedDevices,
        notifications: mappedNotifs,
        rentals: mappedRentals,
        giftCodes: mappedGifts,
        premiereReminders: Array.isArray(d.premiere_reminders) ? d.premiere_reminders.map(Number) : s.premiereReminders,
        followedCreators: Array.isArray(d.followed_creators) ? d.followed_creators.map(String) : s.followedCreators,
        ...(d.profiles?.length ? {
          cur: d.profiles.some((p: any) => p.id === s.cur) ? s.cur : d.profiles[0].id,
          subLang: d.profiles[0].subtitle_lang || s.subLang,
          audioLang: d.profiles[0].audio_lang || s.audioLang,
          subSize: (d.profiles[0].subtitle_size as State['subSize']) || s.subSize,
          autoNext: d.profiles[0].autoplay_next ?? s.autoNext,
          profiles: d.profiles.map((p: any, idx: number) => ({
            id: p.id,
            name: p.name,
            avatar: p.avatar || AVATARS[idx % AVATARS.length].id,
            kid: !!p.is_kid,
            hasPin: !!p.has_pin,
            list: mine(d.my_list, p.id).map((x: any) => x.title_id),
            hist: Object.fromEntries(mine(d.watch_progress, p.id).filter((x: any) => Number(x.episode_id) === 0).map((x: any) => [x.title_id, x.position_sec])),
            epHist: Object.fromEntries(
              mine(d.watch_progress, p.id)
                .filter((x: any) => Number(x.episode_id) > 0 && x.season_num && x.episode_num)
                .map((x: any) => [`${x.title_id}:${x.season_num}:${x.episode_num}`, x.position_sec])
            ),
            lastEp: Object.fromEntries(
              mine(d.watch_progress, p.id)
                .filter((x: any) => Number(x.episode_id) === 0 && x.season_num && x.episode_num)
                .map((x: any) => [x.title_id, { s: Number(x.season_num), e: Number(x.episode_num) }])
            ),
            rate: Object.fromEntries(mine(d.ratings, p.id).map((x: any) => [x.title_id, x.value]))
          }))
        } : {})
      }))

      // Écran « Qui regarde Kora ? » au lancement lorsqu'il y a plusieurs profils ou un code PIN
      if (Array.isArray(d.profiles) && (d.profiles.length > 1 || d.profiles.some((p: any) => p.has_pin))) {
        try {
          const already = sessionStorage.getItem(WHO_WATCHING_KEY)
          if (already !== session.user.id && !/^#\/(regarder|admin|connexion|inscription|reinitialisation|confirmation)/.test(location.hash)) {
            setWhoIsWatchingOpen(true)
          }
        } catch { /* ignoré */ }
      }
    })()
  }, [session?.user.id])

  const profile = st.profiles.find(p => p.id === st.cur) || st.profiles[0]
  const rid = session && /^[0-9a-f-]{36}$/i.test(profile.id) ? profile.id : ''
  const upd = (f: (p: Profile) => Profile) =>
    setSt(s => ({ ...s, profiles: s.profiles.map(p => p.id === s.cur ? f(p) : p) }))

  const mergedCatalogItems = (() => {
    const base = cat?.items || []
    if (!offlineSnapshots.length) return base
    const map = new Map<number, Item>()
    for (const item of base) map.set(item.id, item)
    for (const snap of offlineSnapshots) {
      const existing = map.get(snap.id)
      if (!existing) map.set(snap.id, snap)
      else if (!isOnline && snap.poster?.startsWith('data:')) map.set(snap.id, { ...existing, poster: snap.poster })
    }
    return Array.from(map.values())
  })()

  const items = mergedCatalogItems.filter(i => !session || !profile.kid || i.age === 'Tous' || i.age === '7+')
  const isPremium = !!session && (
    st.plan === 'premium' ||
    st.plan === 'family' ||
    st.plan === 'pass_24h' ||
    st.plan === 'pass_weekend'
  )
  const canDownload = !!session && (
    st.plan === 'premium' ||
    st.plan === 'family' ||
    st.plan === 'pass_weekend' ||
    role === 'admin'
  )
  const isIosBrowser = typeof navigator !== 'undefined' && /iPhone|iPad|iPod/i.test(navigator.userAgent)
  const installPromptAvailable = !isStandaloneApp && (Boolean(deferredPrompt) || isIosBrowser)
  const unreadCount = session ? st.notifications.filter(n => !n.read).length : 0

  // Alertes système (navigateur / application installée) pour les nouvelles sorties et avant-premières imminentes
  useEffect(() => {
    if (!session || !st.deviceAlerts || typeof Notification === 'undefined' || Notification.permission !== 'granted') return
    let fired: string[] = []
    try { fired = JSON.parse(localStorage.getItem(FIRED_ALERTS_KEY) || '[]') } catch { fired = [] }
    const seen = new Set(Array.isArray(fired) ? fired : [])
    const toPush: { key: string; title: string; body: string; url: string }[] = []

    const recentCutoff = Date.now() - 12 * 3_600_000
    for (const n of st.notifications) {
      if (n.read || n.kind !== 'release') continue
      if (new Date(n.date).getTime() < recentCutoff) continue
      const key = `notif:${n.id}`
      if (seen.has(key)) continue
      seen.add(key)
      toPush.push({ key, title: n.title, body: n.body, url: n.link || '#/' })
    }

    for (const tid of st.premiereReminders) {
      const it = items.find(x => x.id === tid)
      if (!it?.premiereAt) continue
      const diffMs = new Date(it.premiereAt).getTime() - Date.now()
      if (diffMs > -15 * 60_000 && diffMs <= 20 * 60_000) {
        const key = `prem:${tid}:${it.premiereAt}`
        if (!seen.has(key)) {
          seen.add(key)
          toPush.push({
            key,
            title: `Avant-première Kora : ${it.title}`,
            body: diffMs <= 0 ? 'La salle virtuelle est ouverte ! Rejoignez la projection.' : 'La séance commence dans quelques minutes sur Kora.',
            url: `#/titre/${it.id}`
          })
        }
      }
    }

    if (!toPush.length) return
    try {
      localStorage.setItem(FIRED_ALERTS_KEY, JSON.stringify(Array.from(seen).slice(-80)))
    } catch { /* ignoré */ }

    for (const alert of toPush.slice(0, 2)) {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.ready
          .then(reg => reg.showNotification(alert.title, {
            body: alert.body,
            icon: '/icons/icon-192.png',
            tag: alert.key,
            data: { url: alert.url }
          }))
          .catch(() => {
            try { new Notification(alert.title, { body: alert.body, icon: '/icons/icon-192.png' }) } catch { /* ignoré */ }
          })
      } else {
        try { new Notification(alert.title, { body: alert.body, icon: '/icons/icon-192.png' }) } catch { /* ignoré */ }
      }
    }
  }, [session?.user.id, st.deviceAlerts, st.notifications, st.premiereReminders, items])

  // Synchroniser automatiquement les progressions enregistrées hors ligne dès le retour du réseau
  useEffect(() => {
    if (!isOnline || !session) return
    let raw: string | null = null
    try { raw = localStorage.getItem(PENDING_PROGRESS_KEY) } catch { /* ignoré */ }
    if (!raw) return
    let pending: PendingProgressItem[] = []
    try { pending = JSON.parse(raw) } catch { return }
    if (!Array.isArray(pending) || !pending.length) return
    try { localStorage.removeItem(PENDING_PROGRESS_KEY) } catch { /* ignoré */ }
    ;(async () => {
      for (const p of pending) {
        const res = await apiPost('/api/me?action=progress', p)
        if (!res.ok && res.status === 0) queuePendingProgress(p)
      }
    })()
  }, [isOnline, session?.user.id])

  const v: Ctx = {
    st,
    profile,
    cat,
    items,
    byId: id => items.find(i => i.id === id),
    session,
    isOnline,
    authReady,
    authConfigured,
    billingSimulation,
    maintenanceMode,
    maintenanceMessage,
    role,
    isPremium,
    canDownload,
    hasRental: titleId => st.rentals.some(r => r.titleId === titleId && new Date(r.expiresAt).getTime() > Date.now()),
    addRentalLocal: (titleId, expiresAt) => {
      const exp = expiresAt || new Date(Date.now() + 48 * 3_600_000).toISOString()
      setSt(s => ({
        ...s,
        rentals: [{ titleId, expiresAt: exp }, ...s.rentals.filter(r => r.titleId !== titleId)]
      }))
    },
    addGiftCodeLocal: entry => {
      setSt(s => ({
        ...s,
        giftCodes: [entry, ...s.giftCodes.filter(g => g.code !== entry.code)]
      }))
    },
    redeemGiftCode: async code => {
      if (!requireAuth('activer une carte cadeau')) return { ok: false, error: 'Connexion requise.' }
      const res = await apiPost<any>('/api/me?action=redeem-gift', { code })
      if (!res.ok) return { ok: false, error: res.data?.error || 'Code cadeau invalide.' }
      const nextPlan = (res.data.plan_id as PlanId) || 'premium'
      const nextEnd = res.data.period_end || new Date(Date.now() + 30 * 86_400_000).toISOString()
      setSt(s => ({
        ...s,
        plan: nextPlan,
        periodEnd: nextEnd,
        cancelAtPeriodEnd: true,
        giftCodes: s.giftCodes.map(g => g.code === code.trim().toUpperCase() ? { ...g, status: 'redeemed' } : g)
      }))
      toast(`Carte cadeau activée (${res.data.duration_days || 30} jours Kora) !`, 'ok')
      return { ok: true }
    },
    applyReferralCode: async code => {
      if (!requireAuth('valider un code de parrainage')) return { ok: false, error: 'Connexion requise.' }
      const res = await apiPost<any>('/api/me?action=apply-referral', { code })
      if (!res.ok) return { ok: false, error: res.data?.error || 'Code parrain invalide.' }
      setSt(s => ({
        ...s,
        plan: (res.data.plan_id as PlanId) || s.plan,
        periodEnd: res.data.period_end || s.periodEnd
      }))
      toast(res.data.message || 'Bonus parrainage activé !', 'ok')
      return { ok: true, message: res.data.message }
    },
    togglePremiereReminder: async titleId => {
      if (!requireAuth('programmer un rappel d’avant-première')) return
      const has = st.premiereReminders.includes(titleId)
      setSt(s => ({
        ...s,
        premiereReminders: has
          ? s.premiereReminders.filter(x => x !== titleId)
          : [...s.premiereReminders, titleId]
      }))
      await apiPost('/api/me?action=toggle-reminder', { titleId, remove: has })
      toast(has ? 'Rappel retiré.' : 'Rappel activé ! Vous serez averti dès l’ouverture de la séance.', 'ok')
    },
    toggleFollowCreator: async (creatorId, label) => {
      if (!requireAuth('suivre cette chaîne')) return
      if (!creatorId) return
      const has = st.followedCreators.includes(creatorId)
      setSt(s => ({
        ...s,
        followedCreators: has
          ? s.followedCreators.filter(x => x !== creatorId)
          : [...s.followedCreators, creatorId]
      }))
      const res = await apiPost('/api/me?action=toggle-follow', { creatorId, remove: has })
      if (!res.ok) {
        setSt(s => ({
          ...s,
          followedCreators: has
            ? [...s.followedCreators, creatorId]
            : s.followedCreators.filter(x => x !== creatorId)
        }))
        toast(res.data?.error || 'Action impossible pour le moment.', 'err')
        return
      }
      toast(
        has
          ? `Vous ne suivez plus ${label || 'cette chaîne'}.`
          : `Abonné à ${label || 'cette chaîne'} ! Vous serez prévenu à chaque nouvelle sortie.`,
        'ok'
      )
    },
    enableDeviceAlerts: async on => {
      if (!on) {
        setSt(s => ({ ...s, deviceAlerts: false }))
        toast('Alertes sur cet appareil désactivées.', 'info')
        return
      }
      if (typeof Notification === 'undefined') {
        toast('Votre navigateur ne prend pas en charge les alertes système.', 'err')
        return
      }
      if (Notification.permission === 'granted') {
        setSt(s => ({ ...s, deviceAlerts: true }))
        toast('Alertes de sorties activées sur cet appareil !', 'ok')
        return
      }
      const perm = await Notification.requestPermission().catch(() => 'denied' as NotificationPermission)
      if (perm === 'granted') {
        setSt(s => ({ ...s, deviceAlerts: true }))
        toast('Alertes de sorties activées sur cet appareil !', 'ok')
      } else {
        setSt(s => ({ ...s, deviceAlerts: false }))
        toast('Autorisez les notifications dans votre navigateur pour recevoir les alertes.', 'err')
      }
    },
    whoIsWatchingOpen,
    openWhoIsWatching: () => setWhoIsWatchingOpen(true),
    confirmWhoIsWatching: profileId => {
      setSt(s => ({ ...s, cur: profileId }))
      setWhoIsWatchingOpen(false)
      if (session?.user?.id) {
        try { sessionStorage.setItem(WHO_WATCHING_KEY, session.user.id) } catch { /* ignoré */ }
      }
      const p = st.profiles.find(x => x.id === profileId)
      if (p) toast(`Bon cinéma, ${p.name} !`, 'ok')
    },
    installPromptAvailable,
    triggerInstallApp: async () => {
      if (deferredPrompt) {
        deferredPrompt.prompt()
        const choice = await deferredPrompt.userChoice.catch(() => ({ outcome: 'dismissed' }))
        if (choice?.outcome === 'accepted') {
          setDeferredPrompt(null)
          setIsStandaloneApp(true)
          toast('Kora a été ajouté à votre écran d’accueil !', 'ok')
          return 'installed'
        }
        return 'unavailable'
      }
      if (isIosBrowser) return 'ios-guide'
      return 'unavailable'
    },
    unreadCount,
    toasts,
    toast,
    dismissToast,
    requireAuth,
    refreshSession,
    updatePlatformSettings,
    reloadCatalog,
    signOut: async () => {
      await apiPost('/api/auth?action=logout')
      try {
        localStorage.removeItem(OFFLINE_SESSION_KEY)
        sessionStorage.removeItem(WHO_WATCHING_KEY)
      } catch { /* ignoré */ }
      setWhoIsWatchingOpen(false)
      setSession(null)
      setRole('user')
      setSt(s0 => ({ ...init, theme: s0.theme }))
      toast('Vous êtes déconnecté.', 'info')
      location.hash = '#/'
    },
    toggleList: id => {
      if (!requireAuth('ajouter un titre à Ma liste')) return
      const on = profile.list.includes(id)
      upd(p => ({ ...p, list: on ? p.list.filter(x => x !== id) : [...p.list, id] }))
      toast(on ? 'Retiré de Ma liste' : 'Ajouté à Ma liste', 'ok')
      if (rid) apiPost('/api/me?action=toggle-list', { profileId: rid, titleId: id, remove: on })
    },
    progress: (id, s, season, episode) => {
      if (!session) return
      const sec = Math.max(0, Math.floor(s))
      upd(p => ({
        ...p,
        hist: { ...p.hist, [id]: sec },
        ...(season && episode ? {
          epHist: { ...p.epHist, [`${id}:${season}:${episode}`]: sec },
          lastEp: { ...(p.lastEp || {}), [id]: { s: season, e: episode } }
        } : {})
      }))
      if (rid) {
        const payload: PendingProgressItem = {
          profileId: rid,
          titleId: id,
          positionSec: sec,
          ...(season && episode ? { seasonNum: season, episodeNum: episode } : {})
        }
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          queuePendingProgress(payload)
        } else {
          apiPost('/api/me?action=progress', payload).then(r => {
            if (!r.ok && r.status === 0) queuePendingProgress(payload)
          })
        }
      }
    },
    removeHistory: id => {
      if (!requireAuth('modifier votre historique')) return
      upd(p => {
        const next = { ...p.hist }
        delete next[id]
        const nextEp = Object.fromEntries(Object.entries(p.epHist || {}).filter(([k]) => !k.startsWith(`${id}:`)))
        const nextLast = { ...(p.lastEp || {}) }
        delete nextLast[id]
        return { ...p, hist: next, epHist: nextEp, lastEp: nextLast }
      })
      if (rid) apiPost('/api/me?action=remove-history', { profileId: rid, titleId: id })
      toast('Retiré de l’historique.', 'info')
    },
    clearHistory: () => {
      if (!requireAuth('effacer votre historique')) return
      upd(p => ({ ...p, hist: {}, epHist: {}, lastEp: {} }))
      if (rid) apiPost('/api/me?action=remove-history', { profileId: rid })
      toast('Historique effacé.', 'info')
    },
    rate: (id, r) => {
      if (!requireAuth('évaluer un titre')) return
      const val = profile.rate?.[id] === r ? '' : r
      upd(p => ({ ...p, rate: { ...p.rate, [id]: val } }))
      if (val) toast(val === 'love' ? 'Noté « J’adore »' : val === 'like' ? 'Noté « J’aime »' : 'Nous proposerons moins ce genre', 'ok')
      if (rid) apiPost('/api/me?action=rate', { profileId: rid, titleId: id, value: val })
    },
    addProfile: async (name, kid, avatar, pin) => {
      if (!requireAuth('créer un profil')) return
      const maxProfiles = PLANS.find(p => p.id === st.plan)?.profiles || 2
      if (st.profiles.length >= maxProfiles) {
        toast(`Votre formule permet ${maxProfiles} profils maximum. Passez à Premium ou Famille.`, 'err')
        return
      }
      const res = await apiPost<{ id: string; has_pin?: boolean }>('/api/me?action=add-profile', { name, isKid: kid, avatar, pin: pin || undefined })
      if (res.ok && res.data.id) {
        setSt(s => ({ ...s, profiles: [...s.profiles, { id: res.data.id, name, avatar, kid, hasPin: !!res.data.has_pin, list: [], hist: {}, epHist: {}, rate: {} }] }))
        toast(`Profil « ${name} » créé.`, 'ok')
      } else {
        toast(res.data.error || 'Impossible de créer le profil.', 'err')
      }
    },
    updateProfile: async (id, patch) => {
      if (!requireAuth('modifier un profil')) return
      if (/^[0-9a-f-]{36}$/i.test(id)) {
        const res = await apiPost('/api/me?action=update-profile', {
          id,
          patch: {
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.kid !== undefined ? { kid: patch.kid } : {}),
            ...(patch.avatar !== undefined ? { avatar: patch.avatar } : {}),
            ...(patch.pin !== undefined ? { pin: patch.pin } : {})
          }
        })
        if (!res.ok) { toast(res.data.error || 'Impossible de mettre à jour le profil.', 'err'); return }
      }
      setSt(s => ({
        ...s,
        profiles: s.profiles.map(p => p.id === id ? {
          ...p,
          name: patch.name ?? p.name,
          kid: patch.kid ?? p.kid,
          avatar: patch.avatar ?? p.avatar,
          hasPin: patch.pin === undefined ? p.hasPin : Boolean(patch.pin)
        } : p)
      }))
      toast('Profil mis à jour.', 'ok')
    },
    deleteProfile: async id => {
      if (!requireAuth('supprimer un profil')) return
      if (st.profiles.length <= 1) {
        toast('Vous devez conserver au moins un profil.', 'err')
        return
      }
      setSt(s => {
        const next = s.profiles.filter(p => p.id !== id)
        return { ...s, profiles: next, cur: s.cur === id ? next[0].id : s.cur }
      })
      if (/^[0-9a-f-]{36}$/i.test(id)) {
        await apiPost('/api/me?action=delete-profile', { id })
      }
      toast('Profil supprimé.', 'info')
    },
    selectProfile: id => {
      if (!requireAuth('changer de profil')) return
      setSt(s => ({ ...s, cur: id }))
      const p = st.profiles.find(x => x.id === id)
      if (p) toast(`Profil actif : ${p.name}`, 'ok')
    },
    verifyProfilePin: async (profileId, pin) => {
      const p = st.profiles.find(x => x.id === profileId)
      if (!p?.hasPin) return true
      const res = await apiPost<{ valid?: boolean }>('/api/me?action=verify-pin', { profileId, pin })
      if (!res.ok) {
        if (res.status === 429) toast(res.data.error || 'Trop de tentatives PIN.', 'err')
        return false
      }
      return Boolean(res.data.valid)
    },
    applyVerifiedSubscription: (planId, billing, provider, reference, chargedAmount) => {
      const micro = MICRO_PASSES.find(m => m.id === planId)
      const plan = PLANS.find(p => p.id === planId) || PLANS[1]
      const label = micro ? micro.name : plan.name
      const fallbackAmount = micro ? micro.priceXof : (billing === 'year' ? plan.priceYear : plan.priceMonth)
      const numericCharged = chargedAmount !== undefined && chargedAmount !== null
        ? Math.round(Number(chargedAmount) || fallbackAmount)
        : fallbackAmount
      const durationMs = planId === 'pass_24h'
        ? 24 * 3_600_000
        : planId === 'pass_weekend'
          ? 72 * 3_600_000
          : (billing === 'year' ? 365 : 30) * 86_400_000
      const periodEnd = new Date(Date.now() + durationMs).toISOString()
      const inv: Invoice = {
        id: reference,
        date: new Date().toISOString(),
        planId,
        planName: label,
        billing,
        amountXof: numericCharged,
        provider,
        reference,
        status: 'paid'
      }
      setSt(s => ({
        ...s,
        plan: planId,
        billing,
        cancelAtPeriodEnd: Boolean(micro),
        periodEnd,
        invoices: s.invoices.some(i => i.reference === reference) ? s.invoices : [inv, ...s.invoices]
      }))
      toast(`Paiement confirmé — Kora ${label} est activé !`, 'ok')
    },
    subscribePlan: async (planId, billing, provider, _customerRef = '') => {
      if (!requireAuth('gérer votre abonnement')) return { ok: false, error: 'Connexion requise.' }
      const micro = MICRO_PASSES.find(m => m.id === planId)
      const plan = PLANS.find(p => p.id === planId) || PLANS[0]
      const label = micro ? micro.name : plan.name
      const amount = micro ? micro.priceXof : (billing === 'year' ? plan.priceYear : plan.priceMonth)
      const ref = `SIM-${Date.now().toString(36).toUpperCase()}`

      if (planId !== 'free' && !billingSimulation) {
        return { ok: false, error: 'Veuillez finaliser et confirmer votre paiement pour activer cet accès.' }
      }

      let serverExp = ''
      if (planId !== 'free' && billingSimulation) {
        const sim = await apiPost<any>('/api/checkout?action=simulate-purchase', {
          purchaseKind: micro ? 'pass' : 'subscription',
          planId,
          billing: micro ? micro.billing : billing
        })
        if (!sim.ok) {
          if (sim.status === 402) setBillingSimulation(false)
          toast(sim.data?.error || 'Paiement requis pour activer cette formule.', 'err')
          return { ok: false, error: sim.data?.error }
        }
        serverExp = sim.data?.expires_at || ''
      }

      const durationMs = planId === 'pass_24h'
        ? 24 * 3_600_000
        : planId === 'pass_weekend'
          ? 72 * 3_600_000
          : (billing === 'year' ? 365 : 30) * 86_400_000
      const periodEnd = serverExp || new Date(Date.now() + durationMs).toISOString()
      const inv: Invoice | null = amount > 0 ? {
        id: ref,
        date: new Date().toISOString(),
        planId,
        planName: label,
        billing,
        amountXof: 0,
        provider: `${provider} (découverte)`,
        reference: ref,
        status: 'paid'
      } : null
      setSt(s => ({
        ...s,
        plan: planId,
        billing,
        cancelAtPeriodEnd: Boolean(micro),
        periodEnd,
        invoices: inv ? [inv, ...s.invoices] : s.invoices
      }))
      toast(
        planId === 'free'
          ? 'Formule gratuite activée.'
          : `Kora ${label} activé gratuitement (mode découverte) !`,
        'ok'
      )
      return { ok: true }
    },
    cancelSubscription: cancel => {
      if (!requireAuth('gérer votre abonnement')) return
      setSt(s => ({ ...s, cancelAtPeriodEnd: cancel }))
      toast(cancel ? 'Résiliation programmée en fin de période.' : 'Abonnement réactivé.', 'info')
    },
    updateAccount: async (name, country) => {
      if (!requireAuth('modifier votre compte')) return
      setSt(s => ({ ...s, accountName: name, accountCountry: country }))
      const res = await apiPost('/api/me?action=update-account', { name, country })
      if (!res.ok) { toast(res.data.error || 'Erreur de sauvegarde.', 'err'); return }
      toast('Informations du compte enregistrées.', 'ok')
    },
    revokeDevice: async deviceId => {
      if (!requireAuth('gérer vos appareils')) return
      setSt(s => ({ ...s, devices: s.devices.filter(d => d.id !== deviceId) }))
      if (/^[0-9a-f-]{36}$/i.test(deviceId)) {
        await apiPost('/api/me?action=revoke-device', { deviceId })
      }
      toast('Appareil déconnecté.', 'info')
    },
    markNotificationsRead: id => {
      if (!session) return
      setSt(s => ({
        ...s,
        notifications: s.notifications.map(n => (!id || n.id === id) ? { ...n, read: true } : n)
      }))
      apiPost('/api/me?action=read-notifications', { id })
    },
    addRecentSearch: q => {
      const clean = q.trim()
      if (!clean || clean.length < 2) return
      setSt(s => ({ ...s, recentSearches: [clean, ...s.recentSearches.filter(x => x.toLowerCase() !== clean.toLowerCase())].slice(0, 6) }))
    },
    submitReport: async (titleId, reason) => {
      if (!requireAuth('signaler un contenu')) return false
      const clean = reason.trim()
      if (!clean) return false
      const res = await apiPost('/api/me?action=report', { titleId, reason: clean })
      if (!res.ok) { toast(res.data.error || 'Erreur d’envoi.', 'err'); return false }
      toast('Signalement transmis à l’équipe Kora. Merci.', 'ok')
      return true
    },
    setTheme: theme => setSt(s => ({ ...s, theme })),
    set: p => {
      if (!session) return
      setSt(s => ({ ...s, ...p }))
    }
  }

  return <C.Provider value={v}>{children}</C.Provider>
}
