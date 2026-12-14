import { useEffect, useState } from 'react'
import { apiGet, apiPost, uploadFileToSignedUrl } from './api'
import { useApp } from './store'
import { isVideoFile, matchFilesToEpisodes, probeVideoDurationMin } from './episodeMatcher'
import { TorrentAndMetadataImporter } from './TorrentImporter'
import { Icon, Select } from './ui'
import { transferYoutubeVideoToKora, YoutubeRightsBasis } from './youtubeTransferClient'

const num = (n: unknown) => Number(n || 0).toLocaleString('fr-FR')
const STATUS: Record<string, string> = { draft: 'Brouillon', published: 'Publié', unpublished: 'Dépublié' }
const TYPES: [string, string][] = [['series', 'Série'], ['film', 'Film'], ['doc', 'Documentaire'], ['short', 'Court-métrage']]
const AGES = ['Tous', '7+', '12+', '16+', '18+']
const ACCESS_KINDS: [string, string][] = [['free', 'Gratuit'], ['premium', 'Premium'], ['rent', 'Location'], ['buy', 'Achat']]
const COUNTRIES = ['Mali', 'Sénégal', 'Côte d’Ivoire', 'Burkina Faso', 'Guinée', 'Niger', 'Nigeria', 'Ghana', 'Afrique du Sud', 'France', 'Belgique', 'Canada', 'États-Unis']

const Table = ({ head, rows, empty }: { head: string[]; rows: any[][]; empty: string }) => rows.length
  ? (
    <div className="tw">
      <table>
        <thead><tr>{head.map(h => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  )
  : <p className="mu">{empty}</p>

export function Admin({ q }: { q: URLSearchParams }) {
  const { session, role } = useApp()
  if (!session) {
    return (
      <div className="page">
        <h1>Espace administrateur</h1>
        <p className="mu">Connectez-vous avec un compte administrateur ou modérateur.</p>
        <a className="btn p" href="#/connexion">Se connecter</a>
      </div>
    )
  }
  if (role !== 'admin' && role !== 'moderator') {
    return (
      <div className="page">
        <h1>Accès réservé</h1>
        <p className="mu">Ce compte ne dispose pas des droits d’administration ou de modération.</p>
        <a className="btn" href="#/">Retour à l’accueil</a>
      </div>
    )
  }

  const tabs: [string, string][] = role === 'admin'
    ? [
        ['stats', 'Pilotage & Métriques'],
        ['finance', 'Finances & Retraits'],
        ['collections', 'Collections & Festivals'],
        ['ads', 'Publicités'],
        ['vouchers', 'Cartes & Codes prépayés'],
        ['titles', 'Métadonnées catalogue'],
        ['import', 'Import (.torrent, YouTube, Libre)'],
        ['rights', 'Droits par pays'],
        ['users', 'Comptes & Rôles'],
        ['reports', 'Signalements']
      ]
    : [['reports', 'Signalements']]
  const defaultTab = role === 'admin' ? 'stats' : 'reports'
  const tab = tabs.some(([k]) => k === q.get('t')) ? (q.get('t') as string) : defaultTab
  const id = q.get('id')

  return (
    <div className="page admin">
      <div className="page-head">
        <div>
          <h1>{role === 'admin' ? 'Espace administrateur' : 'Espace modération'}</h1>
          <p className="mu">Pilotage de la plateforme, gestion des métadonnées, droits de diffusion, rôles utilisateurs et signalements.</p>
        </div>
        {role === 'admin' && (
          <div className="btns flush">
            <a className="btn" href="/studio/" target="_blank" rel="noopener noreferrer"><Icon n="studio" s={18} />Ouvrir Kora Studio</a>
          </div>
        )}
      </div>

      <div className="chips" role="tablist">
        {tabs.map(([k, t]) => (
          <a key={k} role="tab" aria-selected={tab === k} className={'chip' + (tab === k ? ' on' : '')} href={`#/admin?t=${k}`}>{t}</a>
        ))}
      </div>

      {tab === 'stats' && <Stats />}
      {tab === 'finance' && <FinanceDashboard />}
      {tab === 'collections' && <CollectionsManager />}
      {tab === 'ads' && <AdsManager />}
      {tab === 'vouchers' && <VouchersManager />}
      {tab === 'titles' && (id && id !== 'new' ? <MetadataEditor key={id} id={id} /> : <List />)}
      {tab === 'import' && <CatalogImporter />}
      {tab === 'rights' && <RightsManager />}
      {tab === 'users' && <UsersManager />}
      {tab === 'reports' && <Reports />}
    </div>
  )
}

function Stats() {
  const { billingSimulation, maintenanceMode, maintenanceMessage, updatePlatformSettings, toast } = useApp()
  const [s, setS] = useState<any>(null)
  const [logs, setLogs] = useState<any[]>([])
  const [r2Status, setR2Status] = useState<{ configured: boolean; accountId: string; bucket: string; maxVideoMb: number }>({
    configured: false,
    accountId: '13542688dd607875e5a443ef3b10643e',
    bucket: 'kora-videos',
    maxVideoMb: 50
  })
  const [paymentStatus, setPaymentStatus] = useState<{ configured: boolean; mode: string }>({
    configured: false,
    mode: 'unconfigured'
  })
  const [paymentTestMsg, setPaymentTestMsg] = useState('')
  const [err, setErr] = useState('')
  const [maintDraft, setMaintDraft] = useState(maintenanceMessage)
  const [ctrlBusy, setCtrlBusy] = useState(false)

  useEffect(() => { setMaintDraft(maintenanceMessage) }, [maintenanceMessage])

  useEffect(() => {
    apiGet<{ stats: any; logs: any[]; r2Status?: any; paymentStatus?: any }>('/api/admin?action=stats').then(r => {
      if (!r.ok) setErr(r.data.error || 'Erreur de chargement.')
      else {
        setS(r.data.stats)
        setLogs(r.data.logs || [])
        if (r.data.r2Status) setR2Status(r.data.r2Status)
        if (r.data.paymentStatus) setPaymentStatus(r.data.paymentStatus)
      }
    })
  }, [])

  const toggleSimulation = async () => {
    setCtrlBusy(true)
    const next = !billingSimulation
    const ok = await updatePlatformSettings({ billingSimulation: next })
    setCtrlBusy(false)
    if (ok) {
      toast(next ? 'Mode simulation activé : les utilisateurs peuvent activer un abonnement gratuitement.' : 'Mode simulation désactivé : le paiement est désormais obligatoire.', 'ok')
    }
  }

  const toggleMaintenance = async () => {
    setCtrlBusy(true)
    const next = !maintenanceMode
    const ok = await updatePlatformSettings({ maintenanceMode: next, maintenanceMessage: maintDraft })
    setCtrlBusy(false)
    if (ok) {
      toast(next ? 'Page de maintenance activée sur Kora et Kora Studio.' : 'Page de maintenance désactivée : la plateforme est ouverte au public.', 'ok')
    }
  }

  const saveMaintMessage = async () => {
    setCtrlBusy(true)
    const ok = await updatePlatformSettings({ maintenanceMessage: maintDraft })
    setCtrlBusy(false)
    if (ok) toast('Message de maintenance enregistré.', 'ok')
  }

  if (err) return <p className="mu">{err}</p>
  if (!s) return <p className="mu">Chargement des statistiques…</p>

  const rows: [string, unknown][] = [
    ['Comptes', s.accounts],
    ['Abonnés Premium', s.plans?.premium || 0],
    ['Formule gratuite', s.plans?.free || 0],
    ['Contenus publiés', s.titles?.published || 0],
    ['Brouillons', s.titles?.draft || 0],
    ['Lectures enregistrées', s.views],
    ['Heures regardées', s.watch_hours],
    ['Taux de complétion', (s.completion ?? 0) + ' %'],
    ['Revenus (FCFA)', s.revenue_xof],
    ['Signalements ouverts', s.open_reports]
  ]

  return (
    <>
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Pilotage de la plateforme</h2>
            <p className="mu">Contrôlez en un clic le mode d’abonnement et la page de maintenance publique.</p>
          </div>
        </div>

        <div className="control-cards">
          <div className="control-card">
            <div className="control-top">
              <div>
                <strong>Mode simulation (Abonnements gratuits)</strong>
                <p className="mu">
                  {billingSimulation
                    ? 'Les visiteurs connectés peuvent activer Kora Premium ou Famille gratuitement en 1 clic.'
                    : 'Le paiement réel (Orange Money, Moov Money, Wave ou Carte) est obligatoire pour activer une formule.'}
                </p>
              </div>
              <span className={billingSimulation ? 'pill-ok' : 'pill-spec'}>
                {billingSimulation ? 'Simulation active' : 'Paiement obligatoire'}
              </span>
            </div>
            <div className="btns flush">
              <button
                type="button"
                className={'btn ' + (billingSimulation ? '' : 'p')}
                disabled={ctrlBusy}
                onClick={toggleSimulation}
              >
                <Icon n="crown" s={18} />
                {billingSimulation ? 'Désactiver la simulation (Obliger le paiement)' : 'Activer le mode simulation (Gratuit 1 clic)'}
              </button>
              <a className="btn" href="#/abonnement">Voir la page Offres</a>
            </div>
          </div>

          <div className="control-card">
            <div className="control-top">
              <div>
                <strong>Page de maintenance de la plateforme</strong>
                <p className="mu">
                  {maintenanceMode
                    ? 'La page de maintenance est actuellement affichée à tous les visiteurs (Kora & Kora Studio).'
                    : 'La plateforme est ouverte normalement à tous les spectateurs et créateurs.'}
                </p>
              </div>
              <span className={maintenanceMode ? 'pill-accent' : 'pill-ok'}>
                {maintenanceMode ? 'En maintenance' : 'En ligne'}
              </span>
            </div>

            <label style={{ display: 'grid', gap: 5, fontSize: '0.84rem', color: 'var(--mu)' }}>
              Message affiché sur la page de maintenance
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="field"
                  value={maintDraft}
                  onChange={e => setMaintDraft(e.target.value)}
                  placeholder="Message pour vos spectateurs…"
                />
                <button type="button" className="btn" disabled={ctrlBusy} onClick={saveMaintMessage}>Enregistrer</button>
              </div>
            </label>

            <div className="btns flush">
              <button
                type="button"
                className={'btn ' + (maintenanceMode ? 'p' : 'danger')}
                disabled={ctrlBusy}
                onClick={toggleMaintenance}
              >
                <Icon n={maintenanceMode ? 'check' : 'alert'} s={18} />
                {maintenanceMode ? 'Désactiver la maintenance (Ouvrir le site)' : 'Afficher la page de maintenance'}
              </button>
              <a className="btn" href="#/maintenance">Aperçu de la page de maintenance</a>
            </div>
          </div>

          <div className="control-card">
            <div className="control-top">
              <div>
                <strong>Hébergement Vidéo</strong>
                <p className="mu">
                  {r2Status.configured
                    ? 'Service vidéo haute capacité actif et prêt pour la diffusion des films, séries et épisodes.'
                    : 'Service vidéo en mode standard.'}
                </p>
              </div>
              <span className={r2Status.configured ? 'pill-ok' : 'pill-spec'}>
                {r2Status.configured ? 'Actif' : 'Standard'}
              </span>
            </div>
          </div>

          <div className="control-card">
            <div className="control-top">
              <div>
                <strong>Service de Paiement Mobile Money & Cartes (SasPay)</strong>
                <p className="mu">
                  {paymentStatus.configured
                    ? 'Connecté en direct pour les paiements Mobile Money, Wave, Cartes bancaires, webhooks signés et retraits créateurs.'
                    : 'Prêt pour l’encaissement Mobile Money, Wave, Cartes bancaires et les retraits créateurs via SasPay.'}
                </p>
              </div>
              <span className={paymentStatus.configured ? 'pill-ok' : 'pill-spec'}>
                {paymentStatus.configured ? 'Connecté' : 'Configuration requise'}
              </span>
            </div>
            {paymentTestMsg && <p className="status-box" role="status">{paymentTestMsg}</p>}
            <div className="btns flush">
              <button
                type="button"
                className="btn"
                disabled={ctrlBusy}
                onClick={async () => {
                  setCtrlBusy(true); setPaymentTestMsg('Vérification du service de paiement SasPay…')
                  const cfgRes = await apiGet<{ configured?: boolean; mode?: string; catalog?: Record<string, any> }>('/api/checkout?action=config')
                  setCtrlBusy(false)
                  const count = cfgRes.data?.catalog ? Object.keys(cfgRes.data.catalog).length : 0
                  if (cfgRes.ok && cfgRes.data?.configured) {
                    setPaymentTestMsg(`Service SasPay opérationnel (${cfgRes.data.mode === 'test' ? 'Sandbox' : 'Production'}) : ${count} pays couverts + Carte bancaire.`)
                  } else if (cfgRes.ok) {
                    setPaymentTestMsg(`Passerelle SasPay prête (${count} pays couverts) · en attente des identifiants marchands.`)
                  } else {
                    setPaymentTestMsg('Service de paiement momentanément indisponible.')
                  }
                }}
              >
                <Icon n="card" s={18} />
                Vérifier le service de paiement
              </button>
            </div>
          </div>
        </div>
      </section>

      <dl className="stats">
        {rows.map(([k, v]) => (
          <div key={k}><dt>{k}</dt><dd>{typeof v === 'number' ? num(v) : String(v)}</dd></div>
        ))}
      </dl>

      <section className="panel">
        <h2>Contenus les plus regardés</h2>
        <Table
          head={['Titre', 'Lectures', 'Heures']}
          rows={(s.top_titles || []).map((t: any) => [t.title, num(t.views), t.hours])}
          empty="Aucune lecture enregistrée pour l’instant."
        />
      </section>

      <section className="panel">
        <h2>Derniers comptes inscrits</h2>
        <Table
          head={['Nom', 'Contact', 'Pays', 'Rôle', 'Formule']}
          rows={(s.recent_accounts || []).map((a: any) => [a.name || '—', a.email || a.phone || '—', a.country, a.role, a.plan || 'free'])}
          empty="Aucun compte."
        />
      </section>

      {logs.length > 0 && (
        <section className="panel">
          <h2>Journal d’audit récent</h2>
          <Table
            head={['Date', 'Action', 'Entité', 'ID']}
            rows={logs.map(l => [new Date(l.created_at).toLocaleString('fr-FR'), l.action, l.entity, l.entity_id])}
            empty="Aucune action récente."
          />
        </section>
      )}
    </>
  )
}

function Reports() {
  const { toast } = useApp()
  const [rows, setRows] = useState<any[]>([])
  const [filter, setFilter] = useState<'all' | 'open' | 'closed'>('open')

  const load = () => apiGet<{ rows: any[] }>('/api/admin?action=reports').then(r => { if (r.ok) setRows(r.data.rows || []) })
  useEffect(() => { load() }, [])

  const close = async (id: number) => {
    const r = await apiPost('/api/admin?action=close-report', { id })
    if (!r.ok) { toast(r.data.error || 'Erreur.', 'err'); return }
    toast('Signalement clos.', 'ok')
    load()
  }

  const visible = rows.filter(r => filter === 'all' ? true : filter === 'open' ? r.status !== 'closed' : r.status === 'closed')

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Signalements ({visible.length})</h2>
        <div className="chips">
          {([['open', 'Ouverts'], ['closed', 'Clos'], ['all', 'Tous']] as const).map(([k, t]) => (
            <button key={k} type="button" className={'chip' + (filter === k ? ' on' : '')} onClick={() => setFilter(k)}>{t}</button>
          ))}
        </div>
      </div>
      <Table
        head={['Date', 'Contenu', 'Motif', 'Statut', '']}
        rows={visible.map(r => [
          new Date(r.created_at).toLocaleDateString('fr-FR'),
          r.titles?.title || '—',
          r.reason,
          r.status === 'closed' ? 'Clos' : 'Ouvert',
          r.status !== 'closed' ? <button type="button" className="lnk" onClick={() => close(r.id)}>Clore</button> : ''
        ])}
        empty="Aucun signalement dans cette catégorie."
      />
    </section>
  )
}

function RightsManager() {
  const { toast } = useApp()
  const [titles, setTitles] = useState<any[]>([])
  const [rights, setRights] = useState<any[]>([])
  const [titleId, setTitleId] = useState('')
  const [country, setCountry] = useState('Mali')
  const [access, setAccess] = useState('free')
  const [from, setFrom] = useState('')
  const [until, setUntil] = useState('')

  const load = async () => {
    const r = await apiGet<{ titles: any[]; rights: any[] }>('/api/admin?action=rights')
    if (r.ok) {
      setTitles(r.data.titles || [])
      setRights(r.data.rights || [])
      if (!titleId && r.data.titles?.[0]) setTitleId(String(r.data.titles[0].id))
    }
  }
  useEffect(() => { load() }, [])

  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!titleId) return
    const r = await apiPost('/api/admin?action=add-right', {
      title_id: +titleId,
      country,
      access,
      available_from: from || null,
      available_until: until || null
    })
    if (!r.ok) { toast(r.data.error || 'Erreur.', 'err'); return }
    toast('Droit territorial ajouté.', 'ok')
    load()
  }

  const remove = async (id: number) => {
    const r = await apiPost('/api/admin?action=delete-right', { id })
    if (!r.ok) { toast(r.data.error || 'Erreur.', 'err'); return }
    toast('Règle supprimée.', 'info')
    load()
  }

  return (
    <section className="panel">
      <h2>Droits de diffusion par pays</h2>
      <p className="mu">Définissez les territoires autorisés et le niveau d’accès requis pour chaque œuvre.</p>
      <form className="inline" onSubmit={add}>
        <label>Titre
          <Select value={titleId} onChange={e => setTitleId(e.target.value)}>
            {titles.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}
          </Select>
        </label>
        <label>Pays
          <Select value={country} onChange={e => setCountry(e.target.value)}>
            {COUNTRIES.map(c => <option key={c}>{c}</option>)}
          </Select>
        </label>
        <label>Accès
          <Select value={access} onChange={e => setAccess(e.target.value)}>
            {ACCESS_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </Select>
        </label>
        <label>Du
          <input className="field narrow" type="date" value={from} onChange={e => setFrom(e.target.value)} />
        </label>
        <label>Au
          <input className="field narrow" type="date" value={until} onChange={e => setUntil(e.target.value)} />
        </label>
        <button type="submit" className="btn p">Ajouter</button>
      </form>

      <Table
        head={['Titre', 'Pays', 'Accès', 'Début', 'Fin', '']}
        rows={rights.map(r => [
          r.titles?.title || `#${r.title_id}`,
          r.country,
          ACCESS_KINDS.find(([k]) => k === r.access)?.[1] || r.access,
          r.available_from || '—',
          r.available_until || '—',
          <button type="button" className="lnk" onClick={() => remove(r.id)}>Supprimer</button>
        ])}
        empty="Aucune restriction territoriale spécifique (tous les titres publiés sont accessibles partout par défaut)."
      />
    </section>
  )
}

function VouchersManager() {
  const { toast } = useApp()
  const [rows, setRows] = useState<any[]>([])
  const [planId, setPlanId] = useState('premium')
  const [days, setDays] = useState('30')
  const [count, setCount] = useState('10')
  const [amountXof, setAmountXof] = useState('2500')
  const [batchLabel, setBatchLabel] = useState('Lot kiosques / Campus Bamako')
  const [lastBatch, setLastBatch] = useState<string[]>([])
  const [busy, setBusy] = useState(false)

  const load = async () => {
    const r = await apiGet<{ rows: any[] }>('/api/admin?action=gift-codes')
    if (r.ok) setRows(r.data.rows || [])
  }
  useEffect(() => { load() }, [])

  const generate = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    const r = await apiPost<{ codes?: string[] }>('/api/admin?action=generate-gift-codes', {
      plan_id: planId,
      duration_days: +days || 30,
      count: +count || 5,
      amount_xof: +amountXof || 0,
      batch_label: batchLabel
    })
    setBusy(false)
    if (!r.ok) {
      toast(r.data.error || 'Génération impossible.', 'err')
      return
    }
    const generated = r.data.codes || []
    setLastBatch(generated)
    toast(`${generated.length} code(s) Kora généré(s) !`, 'ok')
    load()
  }

  const revoke = async (id: number) => {
    const r = await apiPost('/api/admin?action=revoke-gift-code', { id })
    if (r.ok) {
      toast('Code désactivé.', 'info')
      load()
    }
  }

  return (
    <div className="admin-dash">
      <section className="panel form" style={{ maxWidth: 'none' }}>
        <div>
          <h2>Générateur de Cartes prépayées & Codes Kora</h2>
          <p className="mu">Créez des lots de codes d’activation (`KORA-XXXX-XXXX`) vendables en boutique, sur les campus ou distribués lors d’événements.</p>
        </div>

        <form className="form" style={{ maxWidth: 'none' }} onSubmit={generate}>
          <div className="inline">
            <label>Formule débloquée
              <Select value={planId} onChange={e => {
                const v = e.target.value
                setPlanId(v)
                if (v === 'pass_24h') { setDays('1'); setAmountXof('200') }
                else if (v === 'pass_weekend') { setDays('3'); setAmountXof('500') }
                else if (v === 'family') { setDays('30'); setAmountXof('4500') }
                else { setDays('30'); setAmountXof('2500') }
              }}>
                <option value="pass_24h">Pass 24h (200 FCFA)</option>
                <option value="pass_weekend">Pass Week-end 72h (500 FCFA)</option>
                <option value="premium">Kora Premium</option>
                <option value="family">Famille & Cinéma</option>
              </Select>
            </label>
            <label>Durée (jours)
              <input className="field narrow" inputMode="numeric" value={days} onChange={e => setDays(e.target.value)} />
            </label>
            <label>Nombre de codes (1 à 50)
              <input className="field narrow" inputMode="numeric" value={count} onChange={e => setCount(e.target.value)} />
            </label>
            <label>Valeur unitaire (FCFA)
              <input className="field narrow" inputMode="numeric" value={amountXof} onChange={e => setAmountXof(e.target.value)} />
            </label>
          </div>
          <label>Nom du lot / partenaire
            <input className="field" value={batchLabel} onChange={e => setBatchLabel(e.target.value)} placeholder="Ex. Partenariat Campus Badalabougou" />
          </label>
          <div className="btns flush">
            <button type="submit" className="btn p" disabled={busy}>
              <Icon n="gift" s={17} />
              {busy ? 'Génération…' : `Générer ${count} code(s)`}
            </button>
            {lastBatch.length > 0 && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  navigator.clipboard?.writeText(lastBatch.join('\n')).then(
                    () => toast('Lot copié dans le presse-papiers !', 'ok'),
                    () => {}
                  )
                }}
              >
                Copier tout le lot ({lastBatch.length})
              </button>
            )}
          </div>
        </form>

        {lastBatch.length > 0 && (
          <pre className="status-box" style={{ whiteSpace: 'pre-wrap', fontFamily: 'monospace' }}>
            {lastBatch.join('   ·   ')}
          </pre>
        )}
      </section>

      <section className="panel">
        <h2>Codes générés & Cartes cadeaux ({rows.length})</h2>
        <Table
          head={['Code', 'Formule', 'Durée', 'Valeur', 'Note / Lot', 'Statut', 'Action']}
          rows={rows.map(r => [
            <code key={r.code}>{r.code}</code>,
            r.plan_id,
            `${r.duration_days} j`,
            `${num(r.amount_xof)} FCFA`,
            r.recipient_note || '—',
            <span className={r.status === 'active' ? 'pill-ok' : r.status === 'redeemed' ? 'pill-spec' : 'pill-accent'}>
              {r.status === 'active' ? 'Actif' : r.status === 'redeemed' ? 'Utilisé' : r.status}
            </span>,
            r.status === 'active'
              ? <button type="button" className="lnk" onClick={() => revoke(r.id)}>Désactiver</button>
              : '—'
          ])}
          empty="Aucun code généré pour le moment."
        />
      </section>
    </div>
  )
}

function UsersManager() {
  const { toast } = useApp()
  const [rows, setRows] = useState<any[]>([])
  const [search, setSearch] = useState('')
  const [err, setErr] = useState('')

  const load = async () => {
    const r = await apiGet<{ rows: any[] }>('/api/admin?action=users')
    if (!r.ok) setErr(r.data.error || 'Erreur de chargement.')
    else { setRows(r.data.rows || []); setErr('') }
  }
  useEffect(() => { load() }, [])

  const changeRole = async (id: string, newRole: string) => {
    const r = await apiPost('/api/admin?action=set-role', { target_id: id, new_role: newRole })
    if (!r.ok) { toast(r.data.error || 'Erreur.', 'err'); return }
    toast('Rôle mis à jour.', 'ok')
    load()
  }

  const filtered = rows.filter(u => !search.trim() || `${u.name || ''} ${u.email || ''} ${u.phone || ''} ${u.country || ''}`.toLowerCase().includes(search.toLowerCase()))

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Comptes & Rôles ({filtered.length})</h2>
        <input className="field narrow" type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Filtrer…" aria-label="Filtrer les comptes" />
      </div>
      {err && <p className="mu">{err}</p>}
      <Table
        head={['Nom', 'Contact', 'Pays', 'Offre', 'Rôle', 'Inscription']}
        rows={filtered.map(u => [
          u.name || '—',
          u.email || u.phone || '—',
          u.country || '—',
          u.plan_id || 'free',
          <Select value={u.role} onChange={e => changeRole(u.id, e.target.value)} aria-label={`Rôle de ${u.name || u.email}`}>
            <option value="user">Utilisateur</option>
            <option value="moderator">Modérateur</option>
            <option value="admin">Administrateur</option>
          </Select>,
          u.created_at ? new Date(u.created_at).toLocaleDateString('fr-FR') : '—'
        ])}
        empty="Aucun compte trouvé."
      />
    </section>
  )
}

function List() {
  const { reloadCatalog, toast } = useApp()
  const [rows, setRows] = useState<any[]>([])
  const [q, setQ] = useState('')
  const [typeFilter, setTypeFilter] = useState('all')

  const load = () => apiGet<{ rows: any[] }>('/api/admin?action=titles').then(r => { if (r.ok) setRows(r.data.rows || []) })
  useEffect(() => { load() }, [])

  const toggle = async (t: any) => {
    const next = t.status === 'published' ? 'unpublished' : 'published'
    const r = await apiPost('/api/admin?action=toggle-title', { id: t.id, status: next })
    if (!r.ok) { toast(r.data.error || 'Erreur.', 'err'); return }
    toast(next === 'published' ? 'Contenu publié.' : 'Contenu dépublié.', 'ok')
    load()
    reloadCatalog()
  }

  const remove = async (t: any) => {
    if (!confirm(`Supprimer définitivement « ${t.title} » ?`)) return
    const r = await apiPost('/api/admin?action=delete-title', { id: t.id })
    if (!r.ok) { toast(r.data.error || 'Erreur.', 'err'); return }
    toast('Contenu supprimé.', 'info')
    load()
    reloadCatalog()
  }

  const visible = rows.filter(t => {
    if (typeFilter !== 'all' && t.type !== typeFilter) return false
    if (q.trim() && !`${t.title} ${t.country} ${t.year}`.toLowerCase().includes(q.toLowerCase())) return false
    return true
  })

  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>Métadonnées du catalogue ({visible.length})</h2>
          <p className="mu">Modifiez les fiches éditoriales, badges et visibilité. La mise en ligne des vidéos se fait dans l’application Kora Studio.</p>
        </div>
        <div className="inline" style={{ margin: 0 }}>
          <Select value={typeFilter} onChange={e => setTypeFilter(e.target.value)} aria-label="Filtrer par type">
            <option value="all">Tous les types</option>
            <option value="series">Séries</option>
            <option value="film">Films</option>
            <option value="doc">Documentaires</option>
            <option value="short">Courts-métrages</option>
          </Select>
          <input className="field narrow" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Filtrer un titre…" aria-label="Filtrer les contenus" />
          <a className="btn p" href="#/admin?t=import"><Icon n="plus" s={16} />Import Express & CC-BY</a>
        </div>
      </div>
      <Table
        head={['Couv.', 'Titre', 'Type', 'Année', 'Origine', 'Statut', 'Actions']}
        rows={visible.map(t => [
          t.poster_url ? <img className="mini-thumb" src={t.poster_url} alt="" /> : <span className="mini-thumb empty" />,
          t.title,
          TYPES.find(x => x[0] === t.type)?.[1],
          t.year,
          t.creator_id ? <span className="pill-spec">Kora Studio</span> : t.country,
          STATUS[t.status],
          <span className="acts">
            <a className="lnk" href={`#/admin?t=titles&id=${t.id}`}>Métadonnées</a>
            <button type="button" className="lnk" onClick={() => toggle(t)}>{t.status === 'published' ? 'Dépublier' : 'Publier'}</button>
            <button type="button" className="lnk" onClick={() => remove(t)}>Supprimer</button>
          </span>
        ])}
        empty="Aucun contenu dans cette catégorie. Les créateurs publient leurs œuvres depuis Kora Studio."
      />
    </section>
  )
}

type F = {
  title: string; type: string; year: string; duration_min: string; country: string; original_language: string; age_rating: string
  synopsis_short: string; synopsis_long: string
  status: string; is_trending: boolean; is_new: boolean; is_exclusive: boolean; available_from: string; available_until: string
  rental_price_xof: string; premiere_at: string; clip_url: string
  poster_url: string; backdrop_url: string
}
const blank = (): F => ({
  title: '', type: 'series', year: String(new Date().getFullYear()), duration_min: '45',
  country: 'Mali', original_language: 'fr', age_rating: 'Tous', synopsis_short: '', synopsis_long: '', status: 'published',
  is_trending: false, is_new: true, is_exclusive: false, available_from: '', available_until: '',
  rental_price_xof: '', premiere_at: '', clip_url: '',
  poster_url: '', backdrop_url: ''
})

function MetadataEditor({ id }: { id: string }) {
  const { reloadCatalog, toast } = useApp()
  const [f, setF] = useState<F>(blank)
  const [genres, setGenres] = useState<any[]>([])
  const [sel, setSel] = useState<number[]>([])
  const [langs, setLangs] = useState<any[]>([])
  const [dir, setDir] = useState('')
  const [cast, setCast] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [pendingPoster, setPendingPoster] = useState<File | null>(null)
  const [pendingPosterPreview, setPendingPosterPreview] = useState('')
  const [pendingBackdrop, setPendingBackdrop] = useState<File | null>(null)
  const [pendingBackdropPreview, setPendingBackdropPreview] = useState('')

  const up = (k: keyof F, v: unknown) => setF(x => ({ ...x, [k]: v }))

  useEffect(() => {
    apiGet<{ genres: any[]; langs: any[]; title: any }>(`/api/admin?action=title-detail&id=${encodeURIComponent(id)}`).then(r => {
      if (!r.ok) { setMsg(r.data.error || 'Impossible de charger les métadonnées.'); return }
      setGenres(r.data.genres || [])
      setLangs(r.data.langs || [])
      const t = r.data.title
      if (!t) { setMsg('Contenu introuvable.'); return }
      setF({
        title: t.title, type: t.type, year: String(t.year ?? ''), duration_min: String(t.duration_min ?? ''), country: t.country, original_language: t.original_language || 'fr', age_rating: t.age_rating,
        synopsis_short: t.synopsis_short || '', synopsis_long: t.synopsis_long || '', status: t.status, is_trending: t.is_trending, is_new: t.is_new, is_exclusive: t.is_exclusive,
        available_from: t.available_from || '', available_until: t.available_until || '',
        rental_price_xof: t.rental_price_xof ? String(t.rental_price_xof) : '',
        premiere_at: t.premiere_at ? new Date(t.premiere_at).toISOString().slice(0, 16) : '',
        clip_url: t.clip_url || '',
        poster_url: t.poster_url || '', backdrop_url: t.backdrop_url || ''
      })
      setSel((t.title_genres || []).map((x: any) => x.genre_id))
      setDir((t.title_people || []).filter((x: any) => x.role === 'director').map((x: any) => x.people?.name).filter(Boolean).join(', '))
      setCast((t.title_people || []).filter((x: any) => x.role === 'actor').sort((a: any, b: any) => a.position - b.position).map((x: any) => x.people?.name).filter(Boolean).join(', '))
    })
  }, [id])

  const uploadImageFile = async (file: File, kind: 'poster' | 'backdrop'): Promise<string | null> => {
    const sign = await apiPost<{ signedUrl: string; publicUrl: string }>('/api/admin?action=sign-upload', {
      bucket: 'posters',
      folder: id,
      kind,
      fileName: file.name,
      mime: file.type,
      sizeBytes: file.size
    })
    if (!sign.ok || !sign.data.signedUrl) { setMsg(sign.data.error || 'Échec préparation envoi.'); return null }
    const upRes = await uploadFileToSignedUrl(sign.data.signedUrl, file)
    if (!upRes.ok) { setMsg(upRes.error || 'Échec envoi image.'); return null }
    return sign.data.publicUrl
  }

  const save = async () => {
    if (!f.title.trim()) return setMsg('Le titre est obligatoire.')
    if (f.status === 'published' && !pendingPoster && !f.poster_url.trim()) {
      return setMsg('Une affiche 2:3 est obligatoire pour publier un contenu sur Kora.')
    }
    setBusy(true); setMsg('')

    let posterUrl = f.poster_url.trim()
    let backdropUrl = f.backdrop_url.trim()

    if (pendingPoster) {
      const url = await uploadImageFile(pendingPoster, 'poster')
      if (!url) { setBusy(false); return }
      posterUrl = url
      up('poster_url', url)
      setPendingPoster(null); setPendingPosterPreview('')
    }
    if (pendingBackdrop) {
      const url = await uploadImageFile(pendingBackdrop, 'backdrop')
      if (!url) { setBusy(false); return }
      backdropUrl = url
      up('backdrop_url', url)
      setPendingBackdrop(null); setPendingBackdropPreview('')
    }

    const r = await apiPost<{ id: number }>('/api/admin?action=save-title', {
      id,
      form: { ...f, poster_url: posterUrl, backdrop_url: backdropUrl },
      genres: sel,
      director: dir,
      cast
    })
    setBusy(false)
    if (!r.ok) return setMsg(r.data.error || 'Impossible d’enregistrer les métadonnées.')
    toast('Métadonnées mises à jour.', 'ok')
    reloadCatalog()
  }

  const del = async () => {
    if (!confirm('Supprimer définitivement ce contenu et ses métadonnées ?')) return
    const r = await apiPost('/api/admin?action=delete-title', { id })
    if (!r.ok) setMsg(r.data.error || 'Erreur de suppression.')
    else {
      toast('Contenu supprimé.', 'info')
      reloadCatalog()
      location.hash = '#/admin?t=titles'
    }
  }

  const pickImage = (file: File | undefined, kind: 'poster' | 'backdrop') => {
    if (!file) return
    const preview = URL.createObjectURL(file)
    if (kind === 'poster') { setPendingPoster(file); setPendingPosterPreview(preview) }
    else { setPendingBackdrop(file); setPendingBackdropPreview(preview) }
  }

  const chk = (k: 'is_trending' | 'is_new' | 'is_exclusive', t: string) => (
    <label className="chk"><input type="checkbox" checked={f[k]} onChange={e => up(k, e.target.checked)} />{t}</label>
  )

  const posterPreview = pendingPosterPreview || f.poster_url
  const backdropPreview = pendingBackdropPreview || f.backdrop_url

  return (
    <div className="panel form">
      <a className="lnk" href="#/admin?t=titles">← Retour aux métadonnées du catalogue</a>
      <h2>Métadonnées · {f.title || `#${id}`}</h2>
      <p className="mu">Modifiez ici les métadonnées éditoriales, les visuels et la fenêtre de disponibilité. Les fichiers vidéo, épisodes et sous-titres sont gérés dans l’application séparée <a className="lnk" href="/studio/" target="_blank" rel="noopener noreferrer">Kora Studio</a>.</p>

      <label>Titre<input className="field" value={f.title} onChange={e => up('title', e.target.value)} /></label>
      <div className="inline">
        <label>Type<Select value={f.type} onChange={e => up('type', e.target.value)}>{TYPES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</Select></label>
        <label>Année<input className="field narrow" inputMode="numeric" value={f.year} onChange={e => up('year', e.target.value)} /></label>
        <label>Durée moy. (min)<input className="field narrow" inputMode="numeric" value={f.duration_min} onChange={e => up('duration_min', e.target.value)} /></label>
        <label>Âge<Select value={f.age_rating} onChange={e => up('age_rating', e.target.value)}>{AGES.map(a => <option key={a}>{a}</option>)}</Select></label>
        <label>Statut<Select value={f.status} onChange={e => up('status', e.target.value)}>{Object.entries(STATUS).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</Select></label>
      </div>

      <div className="cover-upload-grid">
        <div className="cover-box">
          <strong>Affiche 2:3 (Couverture)</strong>
          {posterPreview ? <img className="thumb" src={posterPreview} alt="Aperçu couverture" /> : <div className="thumb placeholder">Aucune affiche</div>}
          <input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={e => pickImage(e.target.files?.[0], 'poster')} />
          <input className="field" value={f.poster_url} onChange={e => up('poster_url', e.target.value)} placeholder="URL de l’affiche" aria-label="URL de la couverture" />
        </div>
        <div className="cover-box">
          <strong>Bannière grand écran 16:9</strong>
          {backdropPreview ? <img className="thumb wide-thumb" src={backdropPreview} alt="Aperçu bannière" /> : <div className="thumb wide-thumb placeholder">Aucune bannière</div>}
          <input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={e => pickImage(e.target.files?.[0], 'backdrop')} />
          <input className="field" value={f.backdrop_url} onChange={e => up('backdrop_url', e.target.value)} placeholder="URL de la bannière" aria-label="URL de la bannière" />
        </div>
      </div>

      <label>Accroche / Synopsis court (max 180 car.)
        <input className="field" maxLength={180} value={f.synopsis_short} onChange={e => up('synopsis_short', e.target.value)} />
      </label>
      <label>Synopsis complet
        <textarea className="field" rows={4} value={f.synopsis_long} onChange={e => up('synopsis_long', e.target.value)} />
      </label>

      <div className="inline">
        <label>Pays<input className="field" value={f.country} onChange={e => up('country', e.target.value)} /></label>
        <label>Langue originale<Select value={f.original_language} onChange={e => up('original_language', e.target.value)}>{langs.map(l => <option key={l.code} value={l.code}>{l.name}</option>)}</Select></label>
      </div>
      <label>Réalisation (noms séparés par des virgules)<input className="field" value={dir} onChange={e => setDir(e.target.value)} /></label>
      <label>Distribution (noms séparés par des virgules)<input className="field" value={cast} onChange={e => setCast(e.target.value)} /></label>
      <div className="chips" role="group" aria-label="Genres">
        {genres.map(g => (
          <button type="button" key={g.id} className={'chip' + (sel.includes(g.id) ? ' on' : '')} onClick={() => setSel(s => s.includes(g.id) ? s.filter(x => x !== g.id) : [...s, g.id])}>{g.name}</button>
        ))}
      </div>
      <div className="inline">
        {chk('is_trending', 'Tendance')}{chk('is_new', 'Nouveau')}{chk('is_exclusive', 'Exclusif')}
        <label>Disponible du<input className="field narrow" type="date" value={f.available_from} onChange={e => up('available_from', e.target.value)} /></label>
        <label>jusqu’au<input className="field narrow" type="date" value={f.available_until} onChange={e => up('available_until', e.target.value)} /></label>
      </div>
      <div className="inline">
        <label>Prix location 48h (FCFA)<input className="field narrow" inputMode="numeric" value={f.rental_price_xof} onChange={e => up('rental_price_xof', e.target.value.replace(/[^\d]/g, ''))} placeholder="Ex. 500" /></label>
        <label>Avant-première programmée<input className="field" type="datetime-local" value={f.premiere_at} onChange={e => up('premiere_at', e.target.value)} /></label>
        <label>URL Extrait vertical (MP4 HTTPS)<input className="field" value={f.clip_url} onChange={e => up('clip_url', e.target.value)} placeholder="https://..." /></label>
      </div>
      <div className="btns">
        <button type="button" className="btn p" disabled={busy} onClick={save}>
          {busy ? 'Enregistrement…' : 'Enregistrer les métadonnées'}
        </button>
        <button type="button" className="btn danger" disabled={busy} onClick={del}>Supprimer du catalogue</button>
      </div>
      {msg && <p role="status">{msg}</p>}
    </div>
  )
}


const EMPTY_CAMPAIGN = {
  id: 0,
  name: '',
  advertiser: '',
  placement: 'preroll',
  media_type: 'video',
  media_url: '',
  storage_path: '',
  click_url: '',
  cta_label: 'En savoir plus',
  duration_sec: '15',
  skip_after_sec: '5',
  target_countries: '',
  cpm_xof: '1500',
  max_impressions: '',
  priority: '10',
  active: true,
  starts_at: '',
  ends_at: ''
}

function AdsManager() {
  const { toast } = useApp()
  const [loading, setLoading] = useState(true)
  const [campaigns, setCampaigns] = useState<any[]>([])
  const [summary, setSummary] = useState({
    activeCampaigns: 0,
    totalImpressions: 0,
    totalClicks: 0,
    totalCompletions: 0,
    vastImpressions: 0,
    ctrPct: 0,
    completionPct: 0,
    estRevenueXof: 0,
    creatorShareXof: 0
  })
  const [cfg, setCfg] = useState({
    ads_enabled: true,
    midroll_enabled: false,
    midroll_interval_min: 20,
    vast_tag_url: ''
  })
  const [cfgBusy, setCfgBusy] = useState(false)
  const [vastTestMsg, setVastTestMsg] = useState('')
  const [f, setF] = useState({ ...EMPTY_CAMPAIGN })
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)

  const load = async () => {
    setLoading(true)
    const r = await apiGet<{ config: any; campaigns: any[]; summary: any }>('/api/ads?action=admin-list')
    setLoading(false)
    if (!r.ok) { toast(r.data.error || 'Impossible de charger les publicités.', 'err'); return }
    if (r.data.config) setCfg(r.data.config)
    setCampaigns(r.data.campaigns || [])
    if (r.data.summary) setSummary(r.data.summary)
  }

  useEffect(() => { load() }, [])

  const saveConfig = async () => {
    setCfgBusy(true)
    const r = await apiPost('/api/ads?action=admin-config', cfg)
    setCfgBusy(false)
    if (!r.ok) { toast(r.data.error || 'Enregistrement impossible.', 'err'); return }
    toast('Réglages publicitaires enregistrés.', 'ok')
  }

  const testVast = async () => {
    if (!cfg.vast_tag_url.trim()) {
      setVastTestMsg('Saisissez d’abord un lien publicitaire de secours (VAST).')
      return
    }
    setCfgBusy(true); setVastTestMsg('Vérification du lien en cours…')
    const r = await apiPost<{ advertiser?: string; name?: string; durationSec?: number }>('/api/ads?action=admin-test-vast', {
      vast_tag_url: cfg.vast_tag_url.trim()
    })
    setCfgBusy(false)
    if (!r.ok) {
      setVastTestMsg(r.data.error || 'Aucune annonce vidéo valide détectée à cette adresse.')
      return
    }
    setVastTestMsg(`Lien opérationnel : « ${r.data.name} » (${r.data.advertiser}) · ${r.data.durationSec} s.`)
  }

  const uploadSpot = async (file?: File) => {
    if (!file) return
    setUploading(true)
    const sign = await apiPost<{ signedUrl: string; path: string; publicUrl: string }>('/api/ads?action=admin-sign-upload', {
      fileName: file.name,
      mime: file.type,
      sizeBytes: file.size
    })
    if (!sign.ok || !sign.data.signedUrl) {
      setUploading(false)
      toast(sign.data.error || 'Impossible de préparer l’envoi du spot.', 'err')
      return
    }
    const up = await uploadFileToSignedUrl(sign.data.signedUrl, file)
    setUploading(false)
    if (!up.ok) { toast(up.error || 'Échec de l’envoi du spot.', 'err'); return }
    const isImage = file.type.startsWith('image/')
    setF(x => ({
      ...x,
      media_type: isImage ? 'image' : 'video',
      media_url: sign.data.publicUrl,
      storage_path: sign.data.path
    }))
    toast('Spot publicitaire importé avec succès.', 'ok')
  }

  const saveCampaign = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    const r = await apiPost('/api/ads?action=admin-save', {
      id: f.id || undefined,
      name: f.name,
      advertiser: f.advertiser,
      placement: f.placement,
      media_type: f.media_type,
      media_url: f.media_url,
      storage_path: f.storage_path || null,
      click_url: f.click_url,
      cta_label: f.cta_label,
      duration_sec: Number(f.duration_sec) || 15,
      skip_after_sec: Math.max(0, Number(f.skip_after_sec) || 0),
      target_countries: f.target_countries,
      cpm_xof: Number(f.cpm_xof) || 0,
      max_impressions: f.max_impressions ? Number(f.max_impressions) : null,
      priority: Number(f.priority) || 10,
      active: f.active,
      starts_at: f.starts_at || null,
      ends_at: f.ends_at || null
    })
    setSaving(false)
    if (!r.ok) { toast(r.data.error || 'Enregistrement impossible.', 'err'); return }
    toast(f.id ? 'Campagne mise à jour.' : 'Campagne publicitaire créée !', 'ok')
    setF({ ...EMPTY_CAMPAIGN })
    load()
  }

  const editCampaign = (c: any) => {
    setF({
      id: c.id,
      name: c.name || '',
      advertiser: c.advertiser || '',
      placement: c.placement || 'preroll',
      media_type: c.media_type || 'video',
      media_url: c.media_url || '',
      storage_path: c.storage_path || '',
      click_url: c.click_url || '',
      cta_label: c.cta_label || 'En savoir plus',
      duration_sec: String(c.duration_sec ?? 15),
      skip_after_sec: String(c.skip_after_sec ?? 5),
      target_countries: Array.isArray(c.target_countries) ? c.target_countries.join(', ') : '',
      cpm_xof: String(c.cpm_xof ?? 1500),
      max_impressions: c.max_impressions ? String(c.max_impressions) : '',
      priority: String(c.priority ?? 10),
      active: Boolean(c.active),
      starts_at: c.starts_at ? String(c.starts_at).slice(0, 10) : '',
      ends_at: c.ends_at ? String(c.ends_at).slice(0, 10) : ''
    })
    window.scrollTo({ top: 320, behavior: 'smooth' })
  }

  const toggleCampaign = async (c: any) => {
    const r = await apiPost('/api/ads?action=admin-toggle', { id: c.id, active: !c.active })
    if (!r.ok) { toast(r.data.error || 'Action impossible.', 'err'); return }
    toast(!c.active ? 'Campagne activée.' : 'Campagne mise en pause.', 'info')
    load()
  }

  const deleteCampaign = async (c: any) => {
    if (!confirm(`Supprimer la campagne « ${c.name} » ?`)) return
    const r = await apiPost('/api/ads?action=admin-delete', { id: c.id })
    if (!r.ok) { toast(r.data.error || 'Suppression impossible.', 'err'); return }
    toast('Campagne supprimée.', 'info')
    if (f.id === c.id) setF({ ...EMPTY_CAMPAIGN })
    load()
  }

  if (loading) return <p className="mu">Chargement de la régie publicitaire…</p>

  const kpis: [string, string][] = [
    ['Campagnes actives', num(summary.activeCampaigns)],
    ['Vues publicitaires', num(summary.totalImpressions + summary.vastImpressions)],
    ['Clics (taux)', `${num(summary.totalClicks)} (${summary.ctrPct} %)`],
    ['Visionnages complets', `${summary.completionPct} %`],
    ['Revenus estimés', `${num(summary.estRevenueXof)} FCFA`],
    ['Part créateurs (70 %)', `${num(summary.creatorShareXof)} FCFA`]
  ]

  return (
    <div className="admin-dash">
      <dl className="stats">
        {kpis.map(([k, v]) => (
          <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
        ))}
      </dl>

      <section className="panel form" style={{ maxWidth: 'none' }}>
        <div>
          <h2>Diffusion hybride (Régie directe + Secours VAST)</h2>
          <p className="mu">
            Kora diffuse en priorité vos campagnes directes vendues aux annonceurs. Si aucune campagne directe ne correspond au pays du spectateur, le lecteur bascule automatiquement sur votre lien de secours (VAST) ou une autopromo Kora Premium.
          </p>
        </div>

        <div className="control-grid">
          <div className="control-card">
            <label className="chk" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <input
                type="checkbox"
                checked={cfg.ads_enabled}
                onChange={e => setCfg(x => ({ ...x, ads_enabled: e.target.checked }))}
              />
              <span><strong>Activer la publicité sur la formule gratuite</strong> (jamais affichée aux abonnés Premium/Famille ni aux profils enfants)</span>
            </label>

            <label className="chk" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <input
                type="checkbox"
                checked={cfg.midroll_enabled}
                onChange={e => setCfg(x => ({ ...x, midroll_enabled: e.target.checked }))}
              />
              <span><strong>Pauses publicitaires en milieu de film</strong> (pour les œuvres longues)</span>
            </label>

            {cfg.midroll_enabled && (
              <label>Intervalle entre deux pauses (minutes)
                <input
                  className="field narrow"
                  type="number"
                  min={5}
                  max={60}
                  value={cfg.midroll_interval_min}
                  onChange={e => setCfg(x => ({ ...x, midroll_interval_min: Number(e.target.value) || 20 }))}
                />
              </label>
            )}
          </div>

          <div className="control-card">
            <label>Lien publicitaire de secours (VAST — optionnel)
              <input
                className="field"
                value={cfg.vast_tag_url}
                onChange={e => setCfg(x => ({ ...x, vast_tag_url: e.target.value }))}
                placeholder="https://pubads.g.doubleclick.net/gampad/ads?..."
              />
            </label>
            <small className="mu">Utile pour monétiser automatiquement les spectateurs de la diaspora ou les pays sans annonceur direct.</small>
            {vastTestMsg && <p className="status-box" role="status">{vastTestMsg}</p>}
            <div className="btns flush">
              <button type="button" className="btn p" disabled={cfgBusy} onClick={saveConfig}>
                {cfgBusy ? 'Enregistrement…' : 'Enregistrer les réglages'}
              </button>
              <button type="button" className="btn" disabled={cfgBusy} onClick={testVast}>
                Tester le lien VAST
              </button>
            </div>
          </div>
        </div>
      </section>

      <section className="panel form" style={{ maxWidth: 'none' }}>
        <div className="panel-head">
          <h2>{f.id ? `Modifier la campagne #${f.id}` : 'Nouvelle campagne directe'}</h2>
          {f.id > 0 && (
            <button type="button" className="lnk" onClick={() => setF({ ...EMPTY_CAMPAIGN })}>Annuler la modification</button>
          )}
        </div>

        <form className="form" style={{ maxWidth: 'none' }} onSubmit={saveCampaign}>
          <div className="inline">
            <label>Nom de la campagne
              <input className="field" required value={f.name} onChange={e => setF(x => ({ ...x, name: e.target.value }))} placeholder="Ex. Lancement Fibre Bamako" />
            </label>
            <label>Annonceur / Marque
              <input className="field" required value={f.advertiser} onChange={e => setF(x => ({ ...x, advertiser: e.target.value }))} placeholder="Ex. Orange Mali, Moov, Banque…" />
            </label>
            <label>Emplacement
              <Select value={f.placement} onChange={e => setF(x => ({ ...x, placement: e.target.value }))}>
                <option value="preroll">Avant la vidéo (Pre-roll)</option>
                <option value="midroll">Pause milieu de film (Mid-roll)</option>
              </Select>
            </label>
          </div>

          <div className="inline">
            <label>Format du spot
              <Select value={f.media_type} onChange={e => setF(x => ({ ...x, media_type: e.target.value }))}>
                <option value="video">Spot vidéo (MP4 / WebM / MOV)</option>
                <option value="image">Visuel fixe (JPG / PNG / WebP)</option>
              </Select>
            </label>
            <label>Importer un fichier spot
              <input
                type="file"
                accept="video/mp4,video/webm,video/quicktime,image/jpeg,image/png,image/webp"
                disabled={uploading}
                onChange={e => uploadSpot(e.target.files?.[0])}
              />
            </label>
            <label>Ou lien direct du spot (HTTPS)
              <input className="field" required value={f.media_url} onChange={e => setF(x => ({ ...x, media_url: e.target.value }))} placeholder="https://…" />
            </label>
          </div>

          <div className="inline">
            <label>Lien du bouton « En savoir plus » (optionnel)
              <input className="field" value={f.click_url} onChange={e => setF(x => ({ ...x, click_url: e.target.value }))} placeholder="https://site-annonceur.com" />
            </label>
            <label>Texte du bouton
              <input className="field narrow" value={f.cta_label} onChange={e => setF(x => ({ ...x, cta_label: e.target.value }))} placeholder="En savoir plus" />
            </label>
            <label>Pays ciblés (codes ex. ML, CI, SN ou vide = tous)
              <input className="field" value={f.target_countries} onChange={e => setF(x => ({ ...x, target_countries: e.target.value }))} placeholder="Tous les pays" />
            </label>
          </div>

          <div className="inline">
            <label>Durée (s)
              <input className="field narrow" type="number" min={3} max={120} value={f.duration_sec} onChange={e => setF(x => ({ ...x, duration_sec: e.target.value }))} />
            </label>
            <label>Ignorable après (s, 0 = obligatoire)
              <input className="field narrow" type="number" min={0} max={60} value={f.skip_after_sec} onChange={e => setF(x => ({ ...x, skip_after_sec: e.target.value }))} />
            </label>
            <label>Tarif / 1 000 vues (FCFA)
              <input className="field narrow" type="number" min={0} value={f.cpm_xof} onChange={e => setF(x => ({ ...x, cpm_xof: e.target.value }))} />
            </label>
            <label>Plafond de vues (optionnel)
              <input className="field narrow" type="number" min={1} value={f.max_impressions} onChange={e => setF(x => ({ ...x, max_impressions: e.target.value }))} placeholder="Illimité" />
            </label>
            <label>Priorité (1–100)
              <input className="field narrow" type="number" min={1} max={100} value={f.priority} onChange={e => setF(x => ({ ...x, priority: e.target.value }))} />
            </label>
          </div>

          <div className="inline">
            <label>Date de début
              <input className="field narrow" type="date" value={f.starts_at} onChange={e => setF(x => ({ ...x, starts_at: e.target.value }))} />
            </label>
            <label>Date de fin
              <input className="field narrow" type="date" value={f.ends_at} onChange={e => setF(x => ({ ...x, ends_at: e.target.value }))} />
            </label>
            <label className="chk" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <input type="checkbox" checked={f.active} onChange={e => setF(x => ({ ...x, active: e.target.checked }))} />
              <span>Campagne active</span>
            </label>
          </div>

          <div className="btns">
            <button type="submit" className="btn p" disabled={saving || uploading}>
              {uploading ? 'Envoi du spot…' : saving ? 'Enregistrement…' : f.id ? 'Enregistrer la campagne' : 'Créer la campagne'}
            </button>
          </div>
        </form>
      </section>

      <section className="panel">
        <h2>Campagnes directes ({campaigns.length})</h2>
        <Table
          head={['Campagne', 'Emplacement', 'Pays', 'Vues', 'Clics', 'Tarif', 'Statut', 'Actions']}
          empty="Aucune campagne directe enregistrée. Ajoutez votre premier annonceur ci-dessus."
          rows={campaigns.map(c => [
            <span key={`n-${c.id}`}><strong>{c.name}</strong><br /><small className="mu">{c.advertiser}</small></span>,
            c.placement === 'midroll' ? 'Milieu (Mid-roll)' : 'Avant (Pre-roll)',
            Array.isArray(c.target_countries) && c.target_countries.length ? c.target_countries.join(', ') : 'Tous',
            c.max_impressions ? `${num(c.impressions_count)} / ${num(c.max_impressions)}` : num(c.impressions_count),
            num(c.clicks_count),
            `${num(c.cpm_xof)} FCFA`,
            <span key={`s-${c.id}`} className={c.active ? 'pill-ok' : 'pill-spec'}>{c.active ? 'Active' : 'En pause'}</span>,
            <span key={`a-${c.id}`} className="table-actions">
              <button type="button" className="lnk" onClick={() => editCampaign(c)}>Modifier</button>
              <button type="button" className="lnk" onClick={() => toggleCampaign(c)}>{c.active ? 'Pause' : 'Activer'}</button>
              <button type="button" className="lnk danger-lnk" onClick={() => deleteCampaign(c)}>Supprimer</button>
            </span>
          ])}
        />
      </section>
    </div>
  )
}

type ImportedEpisodeDraft = {
  videoId: string
  season: number
  number: number
  title: string
  synopsis: string
  duration_min: number
  thumbnail_url: string
  selected: boolean
  file?: File
  uploadedStoragePath?: string
  sizeBytes?: number
  dlState?: 'idle' | 'downloading' | 'done' | 'fallback'
  dlPct?: number
  dlQuality?: string
}

type ImportedPreview = {
  kind: 'video' | 'playlist' | 'channel'
  videoId?: string
  playlistId?: string
  channelId?: string
  title: string
  type: string
  year: number
  duration_min: number
  country: string
  original_language: string
  director: string
  synopsis_short: string
  synopsis_long: string
  poster_url: string
  backdrop_url: string
  isCreativeCommons?: boolean
  licenseLabel?: string
  episodes: ImportedEpisodeDraft[]
}

function CatalogImporter() {
  const { reloadCatalog, toast } = useApp()
  const [subTab, setSubTab] = useState<'torrent' | 'youtube' | 'cc'>('torrent')

  // État Import Express YouTube
  const [ytUrl, setYtUrl] = useState('')
  const [ytBusy, setYtBusy] = useState(false)
  const [ytErr, setYtErr] = useState('')
  const [preview, setPreview] = useState<ImportedPreview | null>(null)
  const [importMode, setImportMode] = useState<'single_title' | 'separate_items'>('single_title')
  const [initStatus, setInitStatus] = useState<'draft' | 'published'>('published')
  const [ytDeliveryMode, setYtDeliveryMode] = useState<'embed' | 'download_r2'>('embed')
  const [ytRightsBasis, setYtRightsBasis] = useState<YoutubeRightsBasis>('own_channel')
  const [ytRightsConfirmed, setYtRightsConfirmed] = useState(false)
  const [singleUploadedAsset, setSingleUploadedAsset] = useState<{ storagePath: string; sizeBytes: number; qualityLabel: string } | null>(null)
  const [ccDownloadR2, setCcDownloadR2] = useState(false)
  const [ageRating, setAgeRating] = useState('Tous')
  const [genres, setGenres] = useState<any[]>([])
  const [langs, setLangs] = useState<any[]>([])
  const [selGenres, setSelGenres] = useState<number[]>([])
  const [commitResult, setCommitResult] = useState<{ count: number; status: string; uploadedVideos?: number } | null>(null)
  const [singleVideoFile, setSingleVideoFile] = useState<File | null>(null)
  const [batchDrag, setBatchDrag] = useState(false)
  const [batchMatchMsg, setBatchMatchMsg] = useState('')
  const [uploadProgressText, setUploadProgressText] = useState('')

  // État Explorateur Catalogue Libre (CC-BY & Domaine public)
  const [ccSource, setCcSource] = useState<'archive' | 'youtube_cc'>('archive')
  const [ccPreset, setCcPreset] = useState<'africa' | 'docs' | 'shorts' | 'classics'>('africa')
  const [ccQuery, setCcQuery] = useState('')
  const [ccItems, setCcItems] = useState<any[]>([])
  const [ccLoading, setCcLoading] = useState(false)
  const [ccErr, setCcErr] = useState('')
  const [ccCountry, setCcCountry] = useState('Afrique')
  const [ccType, setCcType] = useState('auto')
  const [ccStatus, setCcStatus] = useState<'published' | 'draft'>('published')
  const [importingIds, setImportingIds] = useState<Record<string, boolean>>({})
  const [importedMap, setImportedMap] = useState<Record<string, { id: number; playable: boolean; status: string }>>({})

  useEffect(() => {
    apiGet<{ genres: any[]; langs: any[] }>('/api/admin?action=title-detail&id=new').then(r => {
      if (r.ok) {
        setGenres(r.data.genres || [])
        setLangs(r.data.langs || [])
      }
    })
  }, [])

  const runCcSearch = async (nextSource = ccSource, nextPreset = ccPreset, nextQuery = ccQuery) => {
    setCcLoading(true); setCcErr('')
    const qs = new URLSearchParams({
      action: 'cc-search',
      source: nextSource,
      preset: nextPreset,
      q: nextQuery.trim()
    })
    const r = await apiGet<{ items: any[]; error?: string }>(`/api/admin?${qs.toString()}`)
    setCcLoading(false)
    if (!r.ok) {
      setCcErr(r.data.error || 'Recherche temporairement indisponible.')
      setCcItems([])
      return
    }
    setCcItems(r.data.items || [])
  }

  useEffect(() => {
    if (subTab === 'cc' && ccItems.length === 0 && !ccLoading) {
      runCcSearch('archive', 'africa', '')
    }
  }, [subTab])

  const analyzeUrl = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!ytUrl.trim()) return
    setYtBusy(true); setYtErr(''); setCommitResult(null); setSingleVideoFile(null); setSingleUploadedAsset(null); setBatchMatchMsg(''); setUploadProgressText('')
    const r = await apiPost<{ preview: any; error?: string }>('/api/admin?action=import-preview', { url: ytUrl.trim() })
    setYtBusy(false)
    if (!r.ok || !r.data.preview) {
      setYtErr(r.data.error || 'Impossible d’analyser ce lien YouTube.')
      return
    }
    const p = r.data.preview
    const eps: ImportedEpisodeDraft[] = Array.isArray(p.episodes)
      ? p.episodes.map((ep: any) => ({ ...ep, selected: true, dlState: 'idle', dlPct: 0 }))
      : []
    setPreview({ ...p, episodes: eps })
    setImportMode(p.kind === 'channel' ? 'separate_items' : 'single_title')
    setInitStatus('published')
    setYtDeliveryMode('embed')
    setYtRightsBasis(p.isCreativeCommons ? 'cc_by' : 'own_channel')
    setYtRightsConfirmed(Boolean(p.isCreativeCommons))
  }

  const handleAdminBatchFiles = (fileList: FileList | File[] | null | undefined) => {
    if (!preview || !preview.episodes.length) return
    const incoming = Array.from(fileList || []).filter(isVideoFile)
    if (!incoming.length) return

    const unassigned = preview.episodes.map((ep, idx) => ({ ep, idx })).filter(x => x.ep.selected && !x.ep.file)
    const pool = unassigned.length ? unassigned : preview.episodes.map((ep, idx) => ({ ep, idx })).filter(x => x.ep.selected)
    if (!pool.length) return

    const assignments = matchFilesToEpisodes(
      incoming,
      pool.map(x => ({ idKey: String(x.idx), season: x.ep.season, number: x.ep.number, title: x.ep.title })),
      { allowCreateExtra: false }
    )

    const matchedByIdx = new Map<number, File>()
    assignments.forEach(a => {
      if (a.targetIdKey !== null) {
        matchedByIdx.set(Number(a.targetIdKey), a.file)
      }
    })
    if (!matchedByIdx.size) return

    setPreview(prev => {
      if (!prev) return prev
      return {
        ...prev,
        episodes: prev.episodes.map((ep, idx) => {
          const f = matchedByIdx.get(idx)
          return f ? { ...ep, file: f } : ep
        })
      }
    })
    setInitStatus('published')
    setBatchMatchMsg(`✓ ${matchedByIdx.size} vidéo${matchedByIdx.size > 1 ? 's' : ''} triée${matchedByIdx.size > 1 ? 's' : ''} et associée${matchedByIdx.size > 1 ? 's' : ''} automatiquement aux épisodes.`)

    matchedByIdx.forEach((file, idx) => {
      probeVideoDurationMin(file).then(mins => {
        if (!mins) return
        setPreview(prev => prev ? {
          ...prev,
          episodes: prev.episodes.map((ep, i) => i === idx ? { ...ep, duration_min: mins } : ep)
        } : prev)
      })
    })
  }

  const commitImport = async () => {
    if (!preview) return
    if (ytDeliveryMode === 'download_r2' && !ytRightsConfirmed) {
      setYtErr('Cochez la confirmation des droits (licence CC-BY ou votre propre chaîne) pour télécharger et héberger sur Kora.')
      return
    }

    setYtBusy(true); setYtErr(''); setCommitResult(null); setUploadProgressText('')

    let activeSingleAsset = singleUploadedAsset
    let workingEpisodes = preview.episodes
    let hostedFromYoutubeCount = 0

    // Si le mode Téléchargement & hébergement sur Kora est choisi, on télécharge depuis YouTube et on téléverse directement vers R2
    if (ytDeliveryMode === 'download_r2') {
      if (preview.episodes.length === 0 && preview.videoId && !singleVideoFile && !activeSingleAsset) {
        setUploadProgressText(`Téléchargement & hébergement sur Kora de « ${preview.title} »…`)
        const tr = await transferYoutubeVideoToKora(
          '/api/admin',
          {
            videoId: preview.videoId,
            title: preview.title,
            rightsBasis: ytRightsBasis,
            rightsConfirmed: true
          },
          (pct, _spd, q) => {
            setUploadProgressText(`Téléchargement & envoi sur Kora (${q}) : ${pct}%…`)
          }
        )
        if (tr.ok) {
          activeSingleAsset = { storagePath: tr.storagePath, sizeBytes: tr.sizeBytes, qualityLabel: tr.qualityLabel }
          setSingleUploadedAsset(activeSingleAsset)
          hostedFromYoutubeCount++
        } else {
          toast(`${tr.error} Bascule automatique en lecture intégrée YouTube.`, 'info')
        }
      } else if (preview.episodes.length > 0) {
        const nextEps = [...workingEpisodes]
        const targets = nextEps.map((e, i) => ({ e, i })).filter(x => x.e.selected && !x.e.file && !x.e.uploadedStoragePath && x.e.videoId)
        for (let tIdx = 0; tIdx < targets.length; tIdx++) {
          const { e: ep, i: realIdx } = targets[tIdx]
          nextEps[realIdx] = { ...nextEps[realIdx], dlState: 'downloading', dlPct: 4 }
          setPreview(p => p ? { ...p, episodes: [...nextEps] } : p)
          setUploadProgressText(`Téléchargement épisode ${tIdx + 1} / ${targets.length} (S${ep.season}·E${ep.number} — ${ep.title})…`)

          const tr = await transferYoutubeVideoToKora(
            '/api/admin',
            {
              videoId: ep.videoId,
              title: `S${ep.season}E${ep.number}-${ep.title}`,
              rightsBasis: ytRightsBasis,
              rightsConfirmed: true
            },
            (pct, _spd, q) => {
              nextEps[realIdx] = { ...nextEps[realIdx], dlState: 'downloading', dlPct: pct, dlQuality: q }
              setPreview(p => p ? { ...p, episodes: [...nextEps] } : p)
              setUploadProgressText(`Épisode ${tIdx + 1} / ${targets.length} (${q}) : ${pct}% transféré sur Kora…`)
            }
          )

          if (tr.ok) {
            nextEps[realIdx] = {
              ...nextEps[realIdx],
              uploadedStoragePath: tr.storagePath,
              sizeBytes: tr.sizeBytes,
              dlState: 'done',
              dlPct: 100,
              dlQuality: tr.qualityLabel
            }
            hostedFromYoutubeCount++
          } else {
            nextEps[realIdx] = { ...nextEps[realIdx], dlState: 'fallback', dlPct: 0 }
          }
          setPreview(p => p ? { ...p, episodes: [...nextEps] } : p)
        }
        workingEpisodes = nextEps
      }
    }

    setUploadProgressText('Création de la fiche et enregistrement des épisodes sur Kora…')
    const selectedEpisodes = workingEpisodes.filter(e => e.selected)
    const modeToUse = workingEpisodes.length ? importMode : 'single_title'
    const r = await apiPost<{
      createdCount: number
      id?: number
      createdEpisodes?: { sourceIndex: number; episodeId: number; season: number; number: number }[]
      createdItems?: { sourceIndex: number; titleId: number }[]
      error?: string
    }>('/api/admin?action=import-commit', {
      mode: modeToUse,
      status: initStatus,
      country: preview.country,
      original_language: preview.original_language,
      age_rating: ageRating,
      genres: selGenres,
      item: {
        ...preview,
        hasLocalFile: Boolean(singleVideoFile),
        uploadedStoragePath: activeSingleAsset?.storagePath || undefined,
        sizeBytes: activeSingleAsset?.sizeBytes || 0,
        mime: 'video/mp4'
      },
      selectedEpisodes: selectedEpisodes.map(({ file, ...rest }) => ({
        ...rest,
        hasLocalFile: Boolean(file),
        mime: 'video/mp4'
      }))
    })

    if (!r.ok) {
      setYtBusy(false)
      setYtErr(r.data.error || 'Impossible de finaliser l’import.')
      return
    }

    const uploads: { file: File; folderId: number; titleId?: number; episodeId?: number; label: string }[] = []
    if (preview.episodes.length === 0 && singleVideoFile && r.data.id) {
      uploads.push({ file: singleVideoFile, folderId: r.data.id, titleId: r.data.id, label: preview.title })
    } else if (modeToUse === 'separate_items' && Array.isArray(r.data.createdItems)) {
      for (const ci of r.data.createdItems) {
        const ep = selectedEpisodes[ci.sourceIndex]
        if (ep?.file && ci.titleId) {
          uploads.push({ file: ep.file, folderId: ci.titleId, titleId: ci.titleId, label: ep.title })
        }
      }
    } else if (r.data.id && Array.isArray(r.data.createdEpisodes)) {
      for (const ce of r.data.createdEpisodes) {
        const ep = selectedEpisodes[ce.sourceIndex]
        if (ep?.file && ce.episodeId) {
          uploads.push({
            file: ep.file,
            folderId: r.data.id,
            episodeId: ce.episodeId,
            label: `S${ce.season}·E${ce.number}`
          })
        }
      }
    }

    let uploadedVideos = 0
    for (let i = 0; i < uploads.length; i++) {
      const u = uploads[i]
      setUploadProgressText(`Envoi vidéo ${i + 1} / ${uploads.length} (${u.label})…`)
      const sign = await apiPost<{ signedUrl: string; path: string; error?: string }>('/api/admin?action=sign-upload', {
        bucket: 'videos',
        folder: String(u.folderId),
        kind: u.episodeId ? `ep-${u.episodeId}` : 'video',
        fileName: u.file.name,
        mime: u.file.type,
        sizeBytes: u.file.size
      })
      if (!sign.ok || !sign.data.signedUrl) {
        setYtBusy(false)
        setUploadProgressText('')
        setYtErr(sign.data.error || `Échec lors de la préparation de l’envoi pour ${u.label}.`)
        return
      }
      const up = await uploadFileToSignedUrl(sign.data.signedUrl, u.file)
      if (!up.ok) {
        setYtBusy(false)
        setUploadProgressText('')
        setYtErr(up.error || `Échec du téléversement pour ${u.label}.`)
        return
      }
      const reg = await apiPost<{ ok?: boolean; error?: string }>('/api/admin?action=register-video', {
        ...(u.titleId ? { title_id: u.titleId } : { episode_id: u.episodeId }),
        storage_path: sign.data.path,
        size_bytes: u.file.size,
        mime: u.file.type || 'video/mp4'
      })
      if (!reg.ok) {
        setYtBusy(false)
        setUploadProgressText('')
        setYtErr(reg.data.error || `Impossible d’associer la vidéo pour ${u.label}.`)
        return
      }
      uploadedVideos++
    }

    setUploadProgressText('')
    setYtBusy(false)
    const count = r.data.createdCount || 1
    const totalHosted = uploadedVideos + hostedFromYoutubeCount
    setCommitResult({ count, status: initStatus, uploadedVideos: totalHosted })
    toast(
      totalHosted > 0
        ? `${count} fiche${count > 1 ? 's' : ''} et ${totalHosted} vidéo${totalHosted > 1 ? 's' : ''} hébergée${totalHosted > 1 ? 's' : ''} sur Kora !`
        : `${count} œuvre${count > 1 ? 's' : ''} importée${count > 1 ? 's' : ''} avec lecture intégrée immédiate !`,
      'ok'
    )
    reloadCatalog()
  }

  const importCcItem = async (item: any) => {
    const key = `${item.source}:${item.externalId}`
    setImportingIds(m => ({ ...m, [key]: true }))

    let hostedPath: string | undefined
    let hostedBytes = 0
    if (item.source === 'youtube_cc' && ccDownloadR2 && item.externalId) {
      const tr = await transferYoutubeVideoToKora('/api/admin', {
        videoId: item.externalId,
        title: item.title,
        rightsBasis: 'cc_by',
        rightsConfirmed: true
      })
      if (tr.ok) {
        hostedPath = tr.storagePath
        hostedBytes = tr.sizeBytes
      }
    }

    const r = await apiPost<{ ok: boolean; id: number; playable: boolean; status: string; error?: string }>('/api/admin?action=cc-import', {
      source: item.source,
      externalId: item.externalId,
      title: item.title,
      director: item.director,
      year: item.year,
      duration_min: item.duration_min,
      synopsis: item.synopsis,
      poster_url: item.poster_url,
      backdrop_url: item.backdrop_url,
      licenseLabel: item.licenseLabel,
      country: ccCountry,
      type: ccType,
      status: ccStatus,
      storagePath: hostedPath,
      sizeBytes: hostedBytes
    })
    setImportingIds(m => ({ ...m, [key]: false }))
    if (!r.ok) {
      toast(r.data.error || 'Importation impossible.', 'err')
      return
    }
    setImportedMap(m => ({ ...m, [key]: { id: r.data.id, playable: r.data.playable, status: r.data.status } }))
    toast(
      r.data.playable
        ? `« ${item.title} » ajouté avec lecture immédiate !`
        : `Fiche « ${item.title} » ajoutée au catalogue.`,
      'ok'
    )
    reloadCatalog()
  }

  const selectedCount = preview ? preview.episodes.filter(e => e.selected).length : 0

  return (
    <div className="admin-dash">
      <div className="chips" role="tablist" aria-label="Outils d’import catalogue">
        <button type="button" role="tab" aria-selected={subTab === 'torrent'} className={'chip' + (subTab === 'torrent' ? ' on' : '')} onClick={() => setSubTab('torrent')}>
          Fichier .torrent & Recherche auto (Couverture + Synopsis)
        </button>
        <button type="button" role="tab" aria-selected={subTab === 'youtube'} className={'chip' + (subTab === 'youtube' ? ' on' : '')} onClick={() => setSubTab('youtube')}>
          Import Express (Lien YouTube)
        </button>
        <button type="button" role="tab" aria-selected={subTab === 'cc'} className={'chip' + (subTab === 'cc' ? ' on' : '')} onClick={() => setSubTab('cc')}>
          Catalogue Libre (CC-BY & Domaine public)
        </button>
      </div>

      {subTab === 'torrent' && (
        <section className="panel form" style={{ maxWidth: 'none' }}>
          <div>
            <h2>Ajouter un film ou une série depuis un fichier .torrent</h2>
            <p className="mu">
              Chargez un fichier <code>.torrent</code> : Kora extrait le titre et les épisodes, recherche automatiquement la page de couverture haute résolution, le synopsis et les métadonnées en ligne, puis téléverse vos fichiers vidéo sur la plateforme.
            </p>
          </div>
          <TorrentAndMetadataImporter
            mode="admin"
            availableGenres={genres}
            onAdminImported={msg => {
              toast(msg, 'ok')
              reloadCatalog()
            }}
          />
        </section>
      )}

      {subTab === 'youtube' && (
        <section className="panel form" style={{ maxWidth: 'none' }}>
          <div>
            <h2>Import Express depuis YouTube (Vidéo ou Playlist)</h2>
            <p className="mu">
              Collez le lien d’une vidéo, d’une playlist (série) ou d’une chaîne YouTube : Kora récupère le titre, l’affiche HD, le synopsis et tous les épisodes, avec <strong>lecture intégrée immédiate par défaut</strong> ou <strong>téléchargement & hébergement direct sur Kora</strong> (réservé aux vidéos CC-BY ou à votre propre chaîne).
            </p>
          </div>

          <form className="inline" onSubmit={analyzeUrl}>
            <label style={{ flex: 3, minWidth: 260 }}>Lien YouTube (vidéo, playlist ou chaîne @…)
              <input
                className="field"
                required
                value={ytUrl}
                onChange={e => setYtUrl(e.target.value)}
                placeholder="https://www.youtube.com/playlist?list=... ou https://www.youtube.com/@chaine"
              />
            </label>
            <button type="submit" className="btn p" disabled={ytBusy}>
              <Icon n="search" s={17} />
              {ytBusy ? 'Analyse en cours…' : 'Analyser le lien'}
            </button>
          </form>

          {ytErr && <p className="err-msg" role="alert">{ytErr}</p>}
          {commitResult && (
            <div className="status-box" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <span>
                <strong>{commitResult.count} œuvre{commitResult.count > 1 ? 's' : ''} importée{commitResult.count > 1 ? 's' : ''}</strong>{' '}
                {commitResult.uploadedVideos ? `· ${commitResult.uploadedVideos} vidéo${commitResult.uploadedVideos > 1 ? 's' : ''} prête${commitResult.uploadedVideos > 1 ? 's' : ''} en lecture ` : ''}
                ({commitResult.status === 'published' ? 'publiée(s) dans le catalogue' : 'enregistrée(s) en brouillon privé'}).
              </span>
              <a className="btn p" href="#/admin?t=titles">Voir dans Métadonnées catalogue →</a>
            </div>
          )}

          {preview && (
            <div className="form" style={{ marginTop: 10 }}>
              <div className="import-preview-head">
                {preview.poster_url
                  ? <img className="thumb" src={preview.poster_url} alt={preview.title} />
                  : <div className="thumb placeholder">Aucune affiche</div>}
                <div className="form">
                  <label>Titre sur Kora
                    <input className="field" value={preview.title} onChange={e => setPreview(p => p ? { ...p, title: e.target.value } : p)} />
                  </label>
                  <div className="inline">
                    <label>Format
                      <Select value={preview.type} onChange={e => setPreview(p => p ? { ...p, type: e.target.value } : p)}>
                        {TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                      </Select>
                    </label>
                    <label>Pays
                      <Select value={preview.country} onChange={e => setPreview(p => p ? { ...p, country: e.target.value } : p)}>
                        {COUNTRIES.map(c => <option key={c} value={c}>{c}</option>)}
                      </Select>
                    </label>
                    <label>Langue
                      <Select value={preview.original_language} onChange={e => setPreview(p => p ? { ...p, original_language: e.target.value } : p)}>
                        {langs.length ? langs.map(l => <option key={l.code} value={l.code}>{l.name}</option>) : <option value="fr">Français</option>}
                      </Select>
                    </label>
                    <label>Âge
                      <Select value={ageRating} onChange={e => setAgeRating(e.target.value)}>
                        {AGES.map(a => <option key={a} value={a}>{a}</option>)}
                      </Select>
                    </label>
                  </div>
                  <div className="inline">
                    <label>Réalisation / Chaîne
                      <input className="field" value={preview.director} onChange={e => setPreview(p => p ? { ...p, director: e.target.value } : p)} />
                    </label>
                    <label>Statut à la création
                      <Select value={initStatus} onChange={e => setInitStatus(e.target.value === 'published' ? 'published' : 'draft')}>
                        <option value="draft">Brouillon (recommandé avant ajout vidéo)</option>
                        <option value="published">Publié dans le catalogue</option>
                      </Select>
                    </label>
                  </div>
                </div>
              </div>

              <label>Synopsis
                <textarea className="field" rows={3} value={preview.synopsis_long} onChange={e => setPreview(p => p ? { ...p, synopsis_long: e.target.value, synopsis_short: e.target.value.slice(0, 175) } : p)} />
              </label>

              {genres.length > 0 && (
                <div>
                  <small className="mu" style={{ display: 'block', marginBottom: 6 }}>Genres Kora</small>
                  <div className="chips">
                    {genres.map(g => (
                      <button
                        type="button"
                        key={g.id}
                        className={'chip' + (selGenres.includes(g.id) ? ' on' : '')}
                        onClick={() => setSelGenres(s => s.includes(g.id) ? s.filter(x => x !== g.id) : [...s, g.id])}
                      >
                        {g.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="panel" style={{ margin: 0, padding: 14 }}>
                <div className="row-between" style={{ flexWrap: 'wrap', gap: 10 }}>
                  <div>
                    <strong>Mode de diffusion vidéo sur Kora</strong>
                    <p className="mu" style={{ fontSize: '0.84rem' }}>
                      Choisissez la lecture intégrée immédiate ou le téléchargement direct vers le stockage vidéo Kora.
                    </p>
                  </div>
                  {preview.isCreativeCommons && (
                    <span className="pill-ok">Licence Creative Commons CC-BY détectée</span>
                  )}
                </div>

                <div className="chips" role="radiogroup" aria-label="Mode de diffusion YouTube" style={{ marginTop: 10 }}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={ytDeliveryMode === 'embed'}
                    className={'chip' + (ytDeliveryMode === 'embed' ? ' on' : '')}
                    onClick={() => setYtDeliveryMode('embed')}
                  >
                    Lecture intégrée dans Kora (par défaut · instantané)
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={ytDeliveryMode === 'download_r2'}
                    className={'chip' + (ytDeliveryMode === 'download_r2' ? ' on' : '')}
                    onClick={() => setYtDeliveryMode('download_r2')}
                  >
                    Télécharger & héberger sur Kora (CC-BY ou ma chaîne)
                  </button>
                </div>

                {ytDeliveryMode === 'embed' ? (
                  <p className="status-box" style={{ marginTop: 10 }}>
                    La vidéo ou tous les épisodes de la playlist seront immédiatement lisibles dans le lecteur Kora dès l’import, sans téléchargement serveur.
                  </p>
                ) : (
                  <div className="form" style={{ maxWidth: 'none', marginTop: 10 }}>
                    <label>Cadre d’autorisation des droits
                      <Select value={ytRightsBasis} onChange={e => setYtRightsBasis(e.target.value === 'cc_by' ? 'cc_by' : 'own_channel')}>
                        <option value="own_channel">Ma propre chaîne YouTube / catalogue partenaire autorisé</option>
                        <option value="cc_by">Vidéo ou playlist sous licence Creative Commons (CC-BY)</option>
                      </Select>
                    </label>
                    <label className="chk" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <input
                        type="checkbox"
                        checked={ytRightsConfirmed}
                        onChange={e => setYtRightsConfirmed(e.target.checked)}
                      />
                      <span>
                        Je certifie détenir les droits de diffusion de cette chaîne ou que l’œuvre est publiée sous licence Creative Commons (CC-BY) autorisant le réhébergement sur Kora.
                      </span>
                    </label>
                  </div>
                )}
              </div>

              {preview.episodes.length === 0 ? (
                <div
                  className={'batch-dropzone' + (batchDrag ? ' drag' : '')}
                  onDragOver={e => { e.preventDefault(); setBatchDrag(true) }}
                  onDragLeave={() => setBatchDrag(false)}
                  onDrop={e => {
                    e.preventDefault(); setBatchDrag(false)
                    const f = e.dataTransfer.files?.[0]
                    if (f && isVideoFile(f)) { setSingleVideoFile(f); setInitStatus('published') }
                  }}
                >
                  <input
                    type="file"
                    accept="video/mp4,video/webm,video/quicktime"
                    onChange={e => {
                      const f = e.target.files?.[0]
                      if (f) { setSingleVideoFile(f); setInitStatus('published') }
                    }}
                    aria-label="Joindre le fichier vidéo"
                  />
                  <Icon n="upload" s={22} />
                  <strong>{singleVideoFile ? `✓ ${singleVideoFile.name} (${Math.max(1, Math.round(singleVideoFile.size / 1048576))} Mo)` : 'Joindre directement le fichier vidéo (facultatif)'}</strong>
                  <span className="mu">Glissez votre fichier MP4, WebM ou MOV pour le publier en même temps que la fiche</span>
                </div>
              ) : (
                <div className="panel" style={{ margin: 0, padding: 14 }}>
                  <div className="panel-head">
                    <div>
                      <strong>Épisodes / Vidéos détectés ({selectedCount} / {preview.episodes.length} sélectionnés)</strong>
                      <p className="mu" style={{ fontSize: '0.84rem' }}>Déposez toutes vos vidéos d’un coup : le système les trie et les associe automatiquement.</p>
                    </div>
                    <div className="btns flush">
                      <button type="button" className="btn" onClick={() => setPreview(p => p ? { ...p, episodes: p.episodes.map(e => ({ ...e, selected: true })) } : p)}>Tout cocher</button>
                      <button type="button" className="btn" onClick={() => setPreview(p => p ? { ...p, episodes: p.episodes.map(e => ({ ...e, selected: false })) } : p)}>Tout décocher</button>
                    </div>
                  </div>

                  <div className="inline" style={{ marginTop: 10 }}>
                    <label>Mode d’importation
                      <Select value={importMode} onChange={e => setImportMode(e.target.value === 'separate_items' ? 'separate_items' : 'single_title')}>
                        <option value="single_title">Créer une Série (avec épisodes numérotés)</option>
                        <option value="separate_items">Créer une fiche séparée par vidéo (courts-métrages)</option>
                      </Select>
                    </label>
                  </div>

                  <div
                    className={'batch-dropzone' + (batchDrag ? ' drag' : '')}
                    onDragOver={e => { e.preventDefault(); setBatchDrag(true) }}
                    onDragLeave={() => setBatchDrag(false)}
                    onDrop={e => { e.preventDefault(); setBatchDrag(false); handleAdminBatchFiles(e.dataTransfer.files) }}
                  >
                    <input
                      type="file"
                      multiple
                      accept="video/mp4,video/webm,video/quicktime"
                      onChange={e => { handleAdminBatchFiles(e.target.files); e.target.value = '' }}
                      aria-label="Joindre toutes les vidéos des épisodes d’un coup"
                    />
                    <Icon n="upload" s={22} />
                    <strong>Joindre toutes les vidéos des épisodes d’un coup (tri automatique)</strong>
                    <span className="mu">Sélectionnez ou déposez tous vos MP4/WebM/MOV ensemble — associés automatiquement à chaque épisode</span>
                  </div>

                  {batchMatchMsg && <p className="status-box" role="status" style={{ marginTop: 10 }}>{batchMatchMsg}</p>}

                  <div className="import-ep-list">
                    {preview.episodes.map((ep, idx) => (
                      <div key={`${ep.videoId}-${idx}`} className="import-ep-row">
                        <input
                          type="checkbox"
                          checked={ep.selected}
                          onChange={e => setPreview(p => p ? { ...p, episodes: p.episodes.map((x, i) => i === idx ? { ...x, selected: e.target.checked } : x) } : p)}
                          aria-label={`Sélectionner ${ep.title}`}
                        />
                        <span className="pill-accent">S{ep.season}·E{ep.number}</span>
                        <input
                          className="field"
                          value={ep.title}
                          onChange={e => setPreview(p => p ? { ...p, episodes: p.episodes.map((x, i) => i === idx ? { ...x, title: e.target.value } : x) } : p)}
                          aria-label={`Titre épisode ${idx + 1}`}
                        />
                        <input
                          className="field narrow"
                          type="number"
                          min={1}
                          max={300}
                          value={ep.duration_min}
                          onChange={e => setPreview(p => p ? { ...p, episodes: p.episodes.map((x, i) => i === idx ? { ...x, duration_min: Number(e.target.value) || 15 } : x) } : p)}
                          aria-label={`Durée épisode ${idx + 1} en minutes`}
                        />
                        {ep.uploadedStoragePath ? (
                          <span className="batch-match-pill">
                            <span>✓ Hébergé Kora ({ep.dlQuality || 'MP4'})</span>
                          </span>
                        ) : ep.dlState === 'downloading' ? (
                          <span className="pill-spec">Envoi {ep.dlPct || 0}%</span>
                        ) : ep.file ? (
                          <span className="batch-match-pill">
                            <span>✓ {ep.file.name}</span>
                            <button
                              type="button"
                              className="lnk"
                              aria-label={`Retirer ${ep.file.name}`}
                              onClick={() => setPreview(p => p ? { ...p, episodes: p.episodes.map((x, i) => i === idx ? { ...x, file: undefined } : x) } : p)}
                            >
                              ×
                            </button>
                          </span>
                        ) : (
                          <label className="btn" style={{ minHeight: 36, padding: '6px 10px', fontSize: '0.8rem', cursor: 'pointer' }}>
                            {ytDeliveryMode === 'embed' ? '✓ Lecture intégrée (+ MP4)' : '+ MP4 local'}
                            <input
                              type="file"
                              accept="video/mp4,video/webm,video/quicktime"
                              style={{ display: 'none' }}
                              onChange={e => {
                                const f = e.target.files?.[0]
                                if (!f) return
                                setPreview(p => p ? { ...p, episodes: p.episodes.map((x, i) => i === idx ? { ...x, file: f } : x) } : p)
                                setInitStatus('published')
                              }}
                            />
                          </label>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {uploadProgressText && <p className="status-box" role="status">{uploadProgressText}</p>}

              <div className="btns">
                <button type="button" className="btn p" disabled={ytBusy} onClick={commitImport}>
                  <Icon n="check" s={17} />
                  {ytBusy
                    ? (uploadProgressText || 'Importation en cours…')
                    : ytDeliveryMode === 'download_r2'
                      ? 'Télécharger, héberger & publier sur Kora'
                      : 'Importer & publier sur Kora'}
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {subTab === 'cc' && (
        <section className="panel form" style={{ maxWidth: 'none' }}>
          <div>
            <h2>Catalogue Libre de droits (CC-BY & Domaine public)</h2>
            <p className="mu">
              Enrichissez Kora dès le lancement avec des films, courts-métrages et documentaires libres de droits, avec crédit créateur automatique et lecture directe dans le lecteur cinéma Kora lorsque le flux est disponible.
            </p>
          </div>

          <div className="inline">
            <label>Source du catalogue
              <Select value={ccSource} onChange={e => {
                const s = e.target.value === 'youtube_cc' ? 'youtube_cc' : 'archive'
                setCcSource(s)
                runCcSearch(s, ccPreset, ccQuery)
              }}>
                <option value="archive">Films & Courts libres avec lecture immédiate</option>
                <option value="youtube_cc">Courts-métrages & Documentaires YouTube (Licence CC-BY)</option>
              </Select>
            </label>
            <label>Pays attribué sur Kora
              <Select value={ccCountry} onChange={e => setCcCountry(e.target.value)}>
                {['Afrique', ...COUNTRIES].map(c => <option key={c} value={c}>{c}</option>)}
              </Select>
            </label>
            <label>Format
              <Select value={ccType} onChange={e => setCcType(e.target.value)}>
                <option value="auto">Automatique (selon durée)</option>
                <option value="short">Court-métrage</option>
                <option value="doc">Documentaire</option>
                <option value="film">Film</option>
              </Select>
            </label>
            <label>Statut à l’import
              <Select value={ccStatus} onChange={e => setCcStatus(e.target.value === 'draft' ? 'draft' : 'published')}>
                <option value="published">Publier directement</option>
                <option value="draft">Enregistrer en brouillon</option>
              </Select>
            </label>
          </div>

          {ccSource === 'youtube_cc' && (
            <label className="chk" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <input type="checkbox" checked={ccDownloadR2} onChange={e => setCcDownloadR2(e.target.checked)} />
              <span>Télécharger et héberger directement une copie MP4 sur Kora lors de l’import CC-BY (avec repli automatique en lecture intégrée)</span>
            </label>
          )}

          <div className="chips" role="group" aria-label="Thématiques catalogue libre">
            {([
              ['africa', 'Cinéma & Afrique'],
              ['docs', 'Documentaires'],
              ['shorts', 'Courts-métrages & Animation'],
              ['classics', 'Classiques libres']
            ] as const).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={'chip' + (ccPreset === k && !ccQuery.trim() ? ' on' : '')}
                onClick={() => { setCcPreset(k); setCcQuery(''); runCcSearch(ccSource, k, '') }}
              >
                {label}
              </button>
            ))}
          </div>

          <form className="inline" onSubmit={e => { e.preventDefault(); runCcSearch(ccSource, ccPreset, ccQuery) }}>
            <label style={{ flex: 3, minWidth: 240 }}>Recherche par mot-clé
              <input className="field" value={ccQuery} onChange={e => setCcQuery(e.target.value)} placeholder="Ex. Bamako, Afrique, conte, documentaire, animation…" />
            </label>
            <button type="submit" className="btn p" disabled={ccLoading}>
              <Icon n="search" s={17} />
              {ccLoading ? 'Recherche…' : 'Rechercher'}
            </button>
          </form>

          {ccErr && <p className="err-msg" role="alert">{ccErr}</p>}

          {ccLoading ? (
            <p className="mu">Recherche des œuvres libres de droits en cours…</p>
          ) : ccItems.length === 0 ? (
            <p className="mu">Aucun résultat trouvé pour cette recherche. Essayez un autre mot-clé ou une thématique ci-dessus.</p>
          ) : (
            <div className="cc-grid">
              {ccItems.map(item => {
                const key = `${item.source}:${item.externalId}`
                const isBusy = Boolean(importingIds[key])
                const done = importedMap[key]
                return (
                  <article key={key} className="cc-card">
                    <div className="cc-thumb">
                      <img src={item.poster_url} alt={item.title} loading="lazy" />
                      <span className="cc-thumb-badge">
                        {item.playableImmediately ? 'Lecture immédiate incluse' : 'Fiche + Affiche'}
                      </span>
                    </div>
                    <div className="cc-body">
                      <h3>{item.title}</h3>
                      <div className="cc-meta">
                        <span>{item.director}</span>
                        <span>· {item.year}</span>
                        <span>· {item.duration_min} min</span>
                      </div>
                      <span className="pill-spec" style={{ alignSelf: 'flex-start' }}>{item.licenseLabel}</span>
                      <p className="cc-syn">{item.synopsis}</p>
                      <button
                        type="button"
                        className={'btn ' + (done ? '' : 'p')}
                        disabled={isBusy || Boolean(done)}
                        onClick={() => importCcItem(item)}
                      >
                        <Icon n={done ? 'check' : 'plus'} s={16} />
                        {done ? '✓ Ajouté au catalogue' : isBusy ? 'Importation…' : 'Importer dans Kora'}
                      </button>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </section>
      )}
    </div>
  )
}

/* ============================================================================
   AXE 6 : TABLEAU DE BORD FINANCIER UNIFIÉ & SUIVI DES RETRAITS CRÉATEURS
   ============================================================================ */
function FinanceDashboard() {
  const { toast } = useApp()
  const [fin, setFin] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [verifyingTx, setVerifyingTx] = useState('')

  const loadFinance = async () => {
    setLoading(true)
    const r = await apiGet<{ finance?: any; error?: string }>('/api/admin?action=finance')
    setLoading(false)
    if (!r.ok) {
      toast(r.data?.error || 'Impossible de charger les données financières.', 'err')
      return
    }
    setFin(r.data.finance || {})
  }

  useEffect(() => { loadFinance() }, [])

  const verifyPayout = async (payoutId: string) => {
    if (!payoutId) return
    setVerifyingTx(payoutId)
    const r = await apiPost<{ status?: string; error?: string }>('/api/checkout?action=payout-verify', { payoutId })
    setVerifyingTx('')
    if (!r.ok) {
      toast(r.data?.error || 'Vérification indisponible pour ce virement.', 'err')
      return
    }
    toast(`Statut du virement ${payoutId} : ${r.data?.status || 'Vérifié'}`, 'ok')
    loadFinance()
  }

  if (loading) return <p className="mu">Chargement du bilan financier consolidé…</p>
  if (!fin) return <p className="mu">Aucune donnée financière disponible.</p>

  const kindLabel = (k: string) =>
    k === 'pass' ? 'Micro-Pass (24h/WE)' : k === 'rental' ? 'Location 48h' : k === 'gift' ? 'Carte cadeau' : 'Abonnement'

  const kpis: [string, string][] = [
    ['Recettes totales encaissées', `${num(fin.total_revenue_xof)} FCFA`],
    ['Solde net plateforme', `${num(fin.net_platform_xof)} FCFA`],
    [`Abonnements (${num(fin.active_subscriptions)} actifs)`, `${num(fin.subscription_revenue_xof)} FCFA`],
    [`Micro-Pass (${num(fin.active_passes)} actifs)`, `${num(fin.pass_revenue_xof)} FCFA`],
    [`Locations 48h (${num(fin.active_rentals)} en cours)`, `${num(fin.rental_revenue_xof)} FCFA`],
    [`Cartes prépayées (${num(fin.gifts_redeemed)}/${num(Number(fin.gifts_active || 0) + Number(fin.gifts_redeemed || 0))})`, `${num(fin.gift_revenue_xof)} FCFA`],
    ['Reversements créateurs payés', `${num(fin.payout_completed_xof)} FCFA`],
    ['Retraits créateurs en attente', `${num(fin.payout_pending_xof)} FCFA`]
  ]

  const recentPayments: any[] = Array.isArray(fin.recent_payments) ? fin.recent_payments : []
  const recentPayouts: any[] = Array.isArray(fin.recent_payouts) ? fin.recent_payouts : []

  return (
    <div className="admin-dash">
      <div className="row-between" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h2>Bilan financier consolidé (FCFA)</h2>
          <p className="mu">Suivi unifié des abonnements, Pass 24h/Week-end, locations à la séance, cartes cadeaux et virements créateurs.</p>
        </div>
        <button type="button" className="btn" onClick={loadFinance}>Actualiser</button>
      </div>

      <dl className="stats">
        {kpis.map(([label, val]) => (
          <div key={label}><dt>{label}</dt><dd>{val}</dd></div>
        ))}
      </dl>

      <section className="panel">
        <h2>Virements & Retraits Créateurs Mobile Money ({recentPayouts.length})</h2>
        <Table
          head={['Créateur / Chaîne', 'Montant', 'Destinataire', 'Opérateur', 'Statut', 'Date', 'Action']}
          empty="Aucune demande de retrait créateur enregistrée pour le moment."
          rows={recentPayouts.map(w => {
            const st = String(w.status || '').toUpperCase()
            const isPaid = st === 'SUCCESS' || st === 'COMPLETED' || st === 'APPROVED'
            const isFailed = st === 'FAILED' || st === 'CANCELLED'
            const refId = w.payout_id || w.tx_id || ''
            return [
              <strong key={`c-${w.id}`}>{w.creator_name || 'Créateur'}</strong>,
              `${num(w.amount)} ${w.currency || 'FCFA'}`,
              `${w.recipient_phone || '—'} (${w.country || 'ML'})`,
              w.operator_name || w.payout_mode || 'Mobile Money',
              <span
                key={`st-${w.id}`}
                className={isPaid ? 'pill-ok' : isFailed ? 'pill-accent' : 'pill-spec'}
              >
                {isPaid ? 'Versé' : isFailed ? 'Échec' : 'En cours'}
              </span>,
              w.created_at ? new Date(w.created_at).toLocaleDateString('fr-FR') : '—',
              refId && !isPaid && !isFailed ? (
                <button
                  key={`v-${w.id}`}
                  type="button"
                  className="btn"
                  disabled={verifyingTx === refId}
                  onClick={() => verifyPayout(refId)}
                >
                  {verifyingTx === refId ? 'Vérif…' : 'Vérifier'}
                </button>
              ) : '—'
            ]
          })}
        />
      </section>

      <section className="panel">
        <h2>Journal des derniers encaissements ({recentPayments.length})</h2>
        <Table
          head={['Client', 'Type d’achat', 'Formule', 'Montant', 'Opérateur', 'Statut', 'Date']}
          empty="Aucun paiement enregistré pour le moment."
          rows={recentPayments.map(p => [
            p.account_name || 'Spectateur',
            kindLabel(p.purchase_kind),
            p.plan_id || '—',
            `${num(p.amount_xof)} FCFA`,
            p.operator_name || p.provider || 'Mobile Money',
            <span key={`ps-${p.id}`} className={p.status === 'paid' ? 'pill-ok' : 'pill-spec'}>
              {p.status === 'paid' ? 'Payé' : p.status}
            </span>,
            p.created_at ? new Date(p.created_at).toLocaleDateString('fr-FR') : '—'
          ])}
        />
      </section>
    </div>
  )
}

/* ============================================================================
   AXE 5 : GESTIONNAIRE DE COLLECTIONS ÉDITORIALES & FESTIVALS (ACCUEIL)
   ============================================================================ */
function CollectionsManager() {
  const { reloadCatalog, toast } = useApp()
  const [collections, setCollections] = useState<any[]>([])
  const [allTitles, setAllTitles] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  const [editId, setEditId] = useState<number | null>(null)
  const [colTitle, setColTitle] = useState('')
  const [colBadge, setColBadge] = useState('Sélection FESPACO')
  const [colSubtitle, setColSubtitle] = useState('')
  const [colPos, setColPos] = useState(0)
  const [colActive, setColActive] = useState(true)
  const [selectedTitleIds, setSelectedTitleIds] = useState<number[]>([])

  const load = async () => {
    setLoading(true)
    const r = await apiGet<{ collections?: any[]; titles?: any[] }>('/api/admin?action=collections')
    setLoading(false)
    if (r.ok) {
      setCollections(r.data.collections || [])
      setAllTitles((r.data.titles || []).filter((t: any) => t.status === 'published'))
    }
  }

  useEffect(() => { load() }, [])

  const resetForm = () => {
    setEditId(null)
    setColTitle('')
    setColBadge('Sélection FESPACO')
    setColSubtitle('')
    setColPos(0)
    setColActive(true)
    setSelectedTitleIds([])
  }

  const startEdit = (c: any) => {
    setEditId(c.id)
    setColTitle(c.title || '')
    setColBadge(c.badge || 'Sélection Kora')
    setColSubtitle(c.subtitle || '')
    setColPos(Number(c.position) || 0)
    setColActive(c.active !== false)
    setSelectedTitleIds(Array.isArray(c.title_ids) ? c.title_ids.map(Number) : [])
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!colTitle.trim()) return
    setSaving(true)
    const r = await apiPost('/api/admin?action=save-collection', {
      id: editId,
      title: colTitle.trim(),
      badge: colBadge.trim() || 'Sélection Kora',
      subtitle: colSubtitle.trim(),
      position: colPos,
      active: colActive,
      title_ids: selectedTitleIds
    })
    setSaving(false)
    if (!r.ok) {
      toast(r.data?.error || 'Impossible d’enregistrer la collection.', 'err')
      return
    }
    toast(editId ? 'Collection mise à jour sur l’accueil !' : 'Nouvelle collection publiée sur l’accueil !', 'ok')
    resetForm()
    load()
    reloadCatalog()
  }

  const remove = async (id: number) => {
    const r = await apiPost('/api/admin?action=delete-collection', { id })
    if (r.ok) {
      toast('Collection supprimée.', 'info')
      load()
      reloadCatalog()
    }
  }

  const togglePickTitle = (tid: number) => {
    setSelectedTitleIds(prev => prev.includes(tid) ? prev.filter(x => x !== tid) : [...prev, tid])
  }

  if (loading) return <p className="mu">Chargement des collections éditoriales…</p>

  return (
    <div className="admin-dash">
      <section className="panel form" style={{ maxWidth: 'none' }}>
        <div className="panel-head">
          <div>
            <h2>{editId ? 'Modifier la collection' : 'Créer une collection éditoriale ou sélection festival'}</h2>
            <p className="mu">Mettez en avant une thématique sur la page d’accueil (ex. Sélection FESPACO, Nuits de Bamako, Spécial Ramadan, Humour d’Afrique).</p>
          </div>
          {editId && <button type="button" className="btn" onClick={resetForm}>Nouvelle collection</button>}
        </div>

        <form className="form" onSubmit={save}>
          <div className="inline">
            <label>Titre de la rangée sur l’accueil
              <input className="field" required value={colTitle} onChange={e => setColTitle(e.target.value)} placeholder="Ex. Les Pépites du FESPACO" />
            </label>
            <label>Badge doré
              <input className="field" value={colBadge} onChange={e => setColBadge(e.target.value)} placeholder="Ex. Sélection Festival" />
            </label>
            <label>Ordre d’affichage
              <input className="field narrow" type="number" value={colPos} onChange={e => setColPos(Number(e.target.value) || 0)} />
            </label>
          </div>

          <label>Sous-titre éditorial (facultatif)
            <input className="field" value={colSubtitle} onChange={e => setColSubtitle(e.target.value)} placeholder="Ex. Grandes œuvres primées du cinéma africain" />
          </label>

          <div>
            <small className="mu">Œuvres publiées à inclure ({selectedTitleIds.length} sélectionnée{selectedTitleIds.length > 1 ? 's' : ''})</small>
            {allTitles.length === 0 ? (
              <p className="mu" style={{ marginTop: 6 }}>Publiez d’abord des œuvres dans le catalogue pour les ajouter à une collection.</p>
            ) : (
              <div className="chips" style={{ marginTop: 8 }}>
                {allTitles.map(t => (
                  <button
                    key={t.id}
                    type="button"
                    className={'chip' + (selectedTitleIds.includes(t.id) ? ' on' : '')}
                    onClick={() => togglePickTitle(t.id)}
                  >
                    {t.title} ({t.year})
                  </button>
                ))}
              </div>
            )}
          </div>

          <label className="check-inline">
            <input type="checkbox" checked={colActive} onChange={e => setColActive(e.target.checked)} />
            <span>Afficher cette collection sur la page d’accueil Kora</span>
          </label>

          <div className="btns">
            <button type="submit" className="btn p" disabled={saving}>
              <Icon n="sparkles" s={17} />
              {saving ? 'Enregistrement…' : editId ? 'Mettre à jour la collection' : 'Publier la collection'}
            </button>
          </div>
        </form>
      </section>

      <section className="panel">
        <h2>Collections configurées ({collections.length})</h2>
        <Table
          head={['Collection', 'Badge', 'Œuvres', 'Ordre', 'Statut', 'Actions']}
          empty="Aucune collection éditoriale créée pour le moment."
          rows={collections.map(c => [
            <div key={`ct-${c.id}`}>
              <strong>{c.title}</strong>
              {c.subtitle && <div className="mu" style={{ fontSize: 12 }}>{c.subtitle}</div>}
            </div>,
            <span key={`cb-${c.id}`} className="pill-accent">{c.badge}</span>,
            `${Array.isArray(c.title_ids) ? c.title_ids.length : 0} œuvre(s)`,
            String(c.position ?? 0),
            <span key={`cs-${c.id}`} className={c.active ? 'pill-ok' : 'pill-spec'}>{c.active ? 'Visible' : 'Masquée'}</span>,
            <div key={`ca-${c.id}`} className="btns flush">
              <button type="button" className="btn" onClick={() => startEdit(c)}>Modifier</button>
              <button type="button" className="btn danger" onClick={() => remove(c.id)}>Supprimer</button>
            </div>
          ])}
        />
      </section>
    </div>
  )
}
