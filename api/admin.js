import crypto from 'node:crypto'
import {
  assertCsrf,
  enforceRateLimit,
  getPlatformSettings,
  getQuery,
  getSessionContext,
  getSupabaseConfig,
  isSafeMediaUrl,
  isSafeStoragePath,
  readJsonBody,
  safeError,
  safeName,
  sendJson,
  validateUploadMeta
} from '../server/supabaseServer.js'
import { createR2UploadUrl, getR2Config, isR2Configured } from '../server/r2Storage.js'
import { ensureSaspayConfig } from '../server/saspay.js'
import {
  fetchYoutubeImportPreview,
  mirrorExternalImageToSupabase,
  parseTorrentBuffer,
  resolveInternetArchiveStream,
  searchCreativeCommonsCatalog,
  searchOnlineMetadata
} from '../server/catalogImporter.js'
import { handleTorrentSeedAction } from '../server/torrentSeedDownloader.js'
import {
  buildYoutubeEmbedUrl,
  handleYoutubeTransferAction,
  isValidYoutubeId
} from '../server/youtubeTransfer.js'

const UUID_RE = /^[0-9a-f-]{36}$/i
const VALID_ROLES = new Set(['user', 'moderator', 'admin'])
const GIFT_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

function makeAdminGiftCode() {
  const bytes = crypto.randomBytes(8)
  let a = ''
  let b = ''
  for (let i = 0; i < 4; i++) a += GIFT_ALPHABET[bytes[i] % GIFT_ALPHABET.length]
  for (let i = 4; i < 8; i++) b += GIFT_ALPHABET[bytes[i] % GIFT_ALPHABET.length]
  return `KORA-${a}-${b}`
}
const names = s => [...new Set(String(s || '').split(',').map(x => x.trim().slice(0, 80)).filter(Boolean))].slice(0, 20)

async function peopleIds(db, list) {
  if (!list.length) return []
  const { data } = await db.from('people').select('id,name').in('name', list)
  const have = new Map((data || []).map(p => [p.name, p.id]))
  const missing = list.filter(n => !have.has(n))
  if (missing.length) {
    const { data: ins } = await db.from('people').insert(missing.map(name => ({ name }))).select('id,name')
    ;(ins || []).forEach(p => have.set(p.name, p.id))
  }
  return list.map(n => have.get(n)).filter(Boolean)
}

async function logAudit(db, actorId, action, entity, entityId) {
  try {
    await db.from('audit_log').insert({ actor_id: actorId, action, entity, entity_id: String(entityId) })
  } catch { /* optionnel */ }
}

export default async function handler(req, res) {
  const ctx = await getSessionContext(req, res)
  if (!ctx.configured) return sendJson(res, 503, { error: 'Base de données non configurée.' })
  if (!ctx.user || !ctx.sb) return sendJson(res, 401, { error: 'Connexion requise.' })
  if (ctx.role !== 'admin' && ctx.role !== 'moderator') return sendJson(res, 403, { error: 'Accès réservé aux administrateurs et modérateurs.' })

  const db = ctx.sb
  const uid = ctx.user.id
  const q = getQuery(req)
  const action = q.get('action') || ''

  const modActions = new Set(['reports', 'close-report'])
  if (ctx.role !== 'admin' && !modActions.has(action)) {
    return sendJson(res, 403, { error: 'Action réservée aux administrateurs.' })
  }

  if (req.method === 'GET') {
    if (action === 'stats') {
      const [stats, logs, ps] = await Promise.all([
        db.rpc('admin_stats'),
        db.from('audit_log').select('id,action,entity,entity_id,created_at').order('created_at', { ascending: false }).limit(15),
        getPlatformSettings()
      ])
      if (stats.error) return safeError(res, 400, 'Impossible de charger les statistiques.', stats.error)
      const r2 = getR2Config()
      const r2Active = r2.configured || Boolean(ps?.r2Enabled)
      const sp = await ensureSaspayConfig()
      return sendJson(res, 200, {
        stats: stats.data,
        logs: logs.data || [],
        platformSettings: ps,
        r2Status: {
          configured: r2Active,
          accountId: r2.accountId,
          bucket: r2.bucket,
          maxVideoMb: r2Active ? 5120 : 50
        },
        paymentStatus: {
          configured: sp.configured,
          webhookConfigured: sp.webhookConfigured,
          mode: sp.mode
        }
      })
    }

    if (action === 'reports') {
      const { data, error } = await db.from('reports').select('id,reason,status,created_at,titles(title)').order('created_at', { ascending: false })
      if (error) return safeError(res, 400, 'Impossible de charger les signalements.', error)
      return sendJson(res, 200, { rows: data || [] })
    }

    if (action === 'rights') {
      const [t, r] = await Promise.all([
        db.from('titles').select('id,title').order('title'),
        db.from('rights').select('id,title_id,country,access,available_from,available_until,titles(title)').order('id', { ascending: false })
      ])
      return sendJson(res, 200, { titles: t.data || [], rights: r.data || [] })
    }

    if (action === 'users') {
      const rpc = await db.rpc('admin_list_accounts')
      if (!rpc.error && rpc.data) return sendJson(res, 200, { rows: rpc.data })
      const fb = await db.from('accounts').select('id,name,phone,country,role,created_at').order('created_at', { ascending: false }).limit(100)
      if (fb.error) return safeError(res, 400, 'Impossible de charger les comptes.', fb.error)
      return sendJson(res, 200, { rows: fb.data || [] })
    }

    if (action === 'titles') {
      const { data, error } = await db.from('titles').select('id,title,type,year,country,status,poster_url,creator_id').order('id', { ascending: false })
      if (error) return safeError(res, 400, 'Impossible de charger les contenus.', error)
      return sendJson(res, 200, { rows: data || [] })
    }

    if (action === 'title-detail') {
      const id = q.get('id')
      const [g, l] = await Promise.all([
        db.from('genres').select('id,name').order('name'),
        db.from('languages').select('code,name').order('name')
      ])
      if (!id || id === 'new') {
        return sendJson(res, 200, { genres: g.data || [], langs: l.data || [], title: null })
      }
      const numId = Number(id)
      if (!Number.isInteger(numId) || numId <= 0) return sendJson(res, 400, { error: 'Identifiant invalide.' })
      const { data: t, error } = await db.from('titles')
        .select('*, title_genres(genre_id), title_people(role,position,people(name)), video_assets(id,size_bytes), seasons(id,number, episodes(id,number,title,synopsis,duration_min,intro_end_sec,video_assets(id)))')
        .eq('id', numId)
        .maybeSingle()
      if (error) return safeError(res, 400, 'Impossible de charger la fiche.', error)
      return sendJson(res, 200, { genres: g.data || [], langs: l.data || [], title: t })
    }

    if (action === 'cc-search') {
      if (!enforceRateLimit(req, res, 'admin_cc_search', 30, 60_000, uid)) return
      const source = q.get('source') === 'youtube_cc' ? 'youtube_cc' : 'archive'
      const preset = q.get('preset') || 'africa'
      const query = q.get('q') || ''
      try {
        const items = await searchCreativeCommonsCatalog({ query, source, preset })
        return sendJson(res, 200, { items })
      } catch (e) {
        return sendJson(res, 400, { error: e?.message || 'Recherche temporairement indisponible.' })
      }
    }

    if (action === 'gift-codes') {
      const { data, error } = await db
        .from('gift_codes')
        .select('id,code,plan_id,duration_days,amount_xof,recipient_note,status,redeemed_at,created_at')
        .order('id', { ascending: false })
        .limit(100)
      if (error) return safeError(res, 400, 'Impossible de charger les codes prépayés.', error)
      return sendJson(res, 200, { rows: data || [] })
    }

    if (action === 'finance') {
      const { data, error } = await db.rpc('admin_finance_overview')
      if (error) return safeError(res, 400, 'Impossible de charger le tableau financier.', error)
      return sendJson(res, 200, { finance: data })
    }

    if (action === 'collections') {
      const [cols, tis] = await Promise.all([
        db.from('editorial_collections').select('*').order('position', { ascending: true }).order('id', { ascending: false }),
        db.from('titles').select('id,title,type,year,country,status').order('title')
      ])
      if (cols.error) return safeError(res, 400, 'Impossible de charger les collections.', cols.error)
      return sendJson(res, 200, { collections: cols.data || [], titles: tis.data || [] })
    }

    return sendJson(res, 400, { error: 'Action inconnue.' })
  }

  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Méthode non autorisée.' })
  if (!assertCsrf(req, res)) return

  let body
  try { body = await readJsonBody(req) } catch (e) { return safeError(res, e.status || 400, 'Requête invalide.', e) }

  if (action.startsWith('torrent-')) {
    return await handleTorrentSeedAction({ req, res, action, body, ctx, isAdmin: true })
  }
  if (action.startsWith('youtube-transfer-')) {
    return await handleYoutubeTransferAction({ req, res, action, body, ctx, useAdminFolder: true })
  }

  if (!enforceRateLimit(req, res, 'admin_write', 180, 5 * 60_000, uid)) return

  if (action === 'platform-settings') {
    const patch = { id: 1, updated_at: new Date().toISOString() }
    if (typeof body.billingSimulation === 'boolean') patch.billing_simulation = body.billingSimulation
    if (typeof body.maintenanceMode === 'boolean') patch.maintenance_mode = body.maintenanceMode
    if (typeof body.maintenanceMessage === 'string') {
      patch.maintenance_message = body.maintenanceMessage.trim().slice(0, 400) || 'Nous effectuons une mise à jour pour améliorer votre expérience cinéma sur Kora. Le service sera de retour très bientôt.'
    }
    const { error } = await db.from('platform_settings').upsert(patch)
    if (error) return safeError(res, 400, 'Impossible de mettre à jour les réglages de la plateforme.', error)
    await logAudit(db, uid, `platform_settings:sim=${patch.billing_simulation ?? 'unchanged'}:maint=${patch.maintenance_mode ?? 'unchanged'}`, 'platform_settings', 1)
    const ps = await getPlatformSettings()
    return sendJson(res, 200, { ok: true, platformSettings: ps })
  }

  if (action === 'generate-gift-codes') {
    const planId = ['pass_24h', 'pass_weekend', 'premium', 'family'].includes(body.plan_id) ? body.plan_id : 'premium'
    const durationDays = Math.max(1, Math.min(365, Number(body.duration_days) || 30))
    const count = Math.max(1, Math.min(50, Number(body.count) || 5))
    const amountXof = Math.max(0, Math.round(Number(body.amount_xof) || 0))
    const batchLabel = String(body.batch_label || 'Carte prépayée Kora').trim().slice(0, 120)

    const rows = []
    const used = new Set()
    while (rows.length < count) {
      const code = makeAdminGiftCode()
      if (used.has(code)) continue
      used.add(code)
      rows.push({
        code,
        plan_id: planId,
        duration_days: durationDays,
        amount_xof: amountXof,
        purchaser_id: uid,
        recipient_note: batchLabel,
        status: 'active'
      })
    }

    const { data, error } = await db.from('gift_codes').insert(rows).select('code,plan_id,duration_days')
    if (error) return safeError(res, 400, 'Impossible de générer ce lot de codes.', error)
    await logAudit(db, uid, `gen_gift_codes:${count}:${planId}`, 'gift_codes', count)
    return sendJson(res, 200, { ok: true, codes: (data || []).map(x => x.code) })
  }

  if (action === 'revoke-gift-code') {
    const id = Number(body.id)
    if (!Number.isInteger(id) || id <= 0) return sendJson(res, 400, { error: 'Identifiant invalide.' })
    const { error } = await db.from('gift_codes').update({ status: 'revoked' }).eq('id', id).eq('status', 'active')
    if (error) return safeError(res, 400, 'Impossible de révoquer ce code.', error)
    return sendJson(res, 200, { ok: true })
  }

  if (action === 'save-collection') {
    const title = String(body.title || '').trim().slice(0, 120)
    if (!title) return sendJson(res, 400, { error: 'Donnez un titre à cette collection.' })
    const subtitle = String(body.subtitle || '').trim().slice(0, 240) || null
    const badge = String(body.badge || 'Sélection Kora').trim().slice(0, 60) || 'Sélection Kora'
    const titleIds = Array.isArray(body.title_ids)
      ? [...new Set(body.title_ids.map(Number).filter(n => Number.isInteger(n) && n > 0))]
      : []
    const position = Math.max(0, Math.min(999, Number(body.position) || 0))
    const active = body.active !== false
    const editId = body.id ? Number(body.id) : null

    const payload = {
      title,
      subtitle,
      badge,
      title_ids: titleIds,
      position,
      active,
      updated_at: new Date().toISOString()
    }
    const r = editId
      ? await db.from('editorial_collections').update(payload).eq('id', editId)
      : await db.from('editorial_collections').insert(payload)
    if (r.error) return safeError(res, 400, 'Impossible d’enregistrer la collection.', r.error)
    await logAudit(db, uid, `save_collection:${title}`, 'editorial_collections', editId || 0)
    return sendJson(res, 200, { ok: true })
  }

  if (action === 'delete-collection') {
    const id = Number(body.id)
    if (!Number.isInteger(id) || id <= 0) return sendJson(res, 400, { error: 'Identifiant invalide.' })
    const { error } = await db.from('editorial_collections').delete().eq('id', id)
    if (error) return safeError(res, 400, 'Impossible de supprimer cette collection.', error)
    return sendJson(res, 200, { ok: true })
  }

  if (action === 'parse-torrent') {
    try {
      const b64 = String(body.torrentBase64 || '').trim()
      if (!b64) return sendJson(res, 400, { error: 'Fichier .torrent manquant.' })
      const torrent = parseTorrentBuffer(Buffer.from(b64, 'base64'))
      const search = await searchOnlineMetadata(torrent.cleanTitle, torrent.inferredType)
      const mirroredPoster = search.best.poster_url
        ? await mirrorExternalImageToSupabase(db, search.best.poster_url, 'imports')
        : ''
      return sendJson(res, 200, {
        torrent,
        metadata: {
          ...search.best,
          poster_url: mirroredPoster || search.best.poster_url
        },
        posters: search.posters,
        candidates: search.candidates
      })
    } catch (e) {
      return sendJson(res, 400, { error: e?.message || 'Impossible d’analyser ce fichier .torrent.' })
    }
  }

  if (action === 'search-metadata') {
    try {
      const query = String(body.query || '').trim()
      const typeHint = String(body.typeHint || 'auto')
      const search = await searchOnlineMetadata(query, typeHint)
      const mirroredPoster = search.best.poster_url
        ? await mirrorExternalImageToSupabase(db, search.best.poster_url, 'imports')
        : ''
      return sendJson(res, 200, {
        metadata: {
          ...search.best,
          poster_url: mirroredPoster || search.best.poster_url
        },
        posters: search.posters,
        candidates: search.candidates
      })
    } catch (e) {
      return sendJson(res, 400, { error: e?.message || 'Recherche de couverture et synopsis indisponible.' })
    }
  }

  if (action === 'mirror-poster') {
    const rawUrl = String(body.url || '').trim()
    if (!rawUrl) return sendJson(res, 400, { error: 'URL d’affiche manquante.' })
    const mirrored = await mirrorExternalImageToSupabase(db, rawUrl, 'imports')
    if (!mirrored) return sendJson(res, 400, { error: 'Impossible d’importer cette image de couverture.' })
    return sendJson(res, 200, { poster_url: mirrored })
  }

  if (action === 'close-report') {
    const id = Number(body.id)
    if (!Number.isInteger(id) || id <= 0) return sendJson(res, 400, { error: 'Identifiant invalide.' })
    const { error } = await db.from('reports').update({ status: 'closed' }).eq('id', id)
    if (error) return safeError(res, 400, 'Impossible de clore le signalement.', error)
    await logAudit(db, uid, 'close_report', 'reports', id)
    return sendJson(res, 200, { ok: true })
  }

  if (action === 'add-right') {
    const titleId = Number(body.title_id)
    if (!Number.isInteger(titleId) || titleId <= 0) return sendJson(res, 400, { error: 'Titre invalide.' })
    const access = ['free', 'premium', 'rent', 'buy'].includes(body.access) ? body.access : 'free'
    const country = String(body.country || 'Mali').trim().slice(0, 60)
    const { error } = await db.from('rights').insert({
      title_id: titleId,
      country,
      access,
      available_from: body.available_from || null,
      available_until: body.available_until || null
    })
    if (error) return safeError(res, 400, 'Impossible d’ajouter ce droit.', error)
    await logAudit(db, uid, `add_right:${country}:${access}`, 'rights', titleId)
    return sendJson(res, 200, { ok: true })
  }

  if (action === 'delete-right') {
    const id = Number(body.id)
    if (!Number.isInteger(id) || id <= 0) return sendJson(res, 400, { error: 'Identifiant invalide.' })
    const { error } = await db.from('rights').delete().eq('id', id)
    if (error) return safeError(res, 400, 'Impossible de supprimer ce droit.', error)
    return sendJson(res, 200, { ok: true })
  }

  if (action === 'set-role') {
    const targetId = String(body.target_id || '')
    const newRole = String(body.new_role || '')
    if (!UUID_RE.test(targetId) || !VALID_ROLES.has(newRole)) {
      return sendJson(res, 400, { error: 'Compte ou rôle invalide.' })
    }
    const { error } = await db.rpc('admin_set_role', { target_id: targetId, new_role: newRole })
    if (error) return safeError(res, 400, 'Impossible de modifier ce rôle.', error)
    await logAudit(db, uid, `set_role:${newRole}`, 'accounts', targetId)
    return sendJson(res, 200, { ok: true })
  }

  if (action === 'toggle-title') {
    const id = Number(body.id)
    if (!Number.isInteger(id) || id <= 0) return sendJson(res, 400, { error: 'Identifiant invalide.' })
    const next = body.status === 'published' ? 'published' : 'unpublished'
    if (next === 'published') {
      const { data: row } = await db.from('titles').select('poster_url').eq('id', id).maybeSingle()
      if (!row?.poster_url || !row.poster_url.trim()) {
        return sendJson(res, 400, { error: 'Ajoutez une page de couverture (affiche 2:3) avant de publier ce contenu.' })
      }
    }
    const { error } = await db.from('titles').update({ status: next, updated_at: new Date().toISOString() }).eq('id', id)
    if (error) return safeError(res, 400, 'Impossible de changer le statut.', error)
    if (next === 'published') {
      try { await db.rpc('notify_release_followers', { p_title_id: id, p_episode_label: null }) } catch { /* optionnel */ }
    }
    await logAudit(db, uid, `set_status:${next}`, 'titles', id)
    return sendJson(res, 200, { ok: true })
  }

  if (action === 'delete-title') {
    const id = Number(body.id)
    if (!Number.isInteger(id) || id <= 0) return sendJson(res, 400, { error: 'Identifiant invalide.' })
    const { error } = await db.from('titles').delete().eq('id', id)
    if (error) return safeError(res, 400, 'Impossible de supprimer ce contenu.', error)
    await logAudit(db, uid, 'delete_title', 'titles', id)
    return sendJson(res, 200, { ok: true })
  }

  if (action === 'sign-upload') {
    const bucket = body.bucket === 'videos' ? 'videos' : 'posters'
    const ps = bucket === 'videos' && !isR2Configured() ? await getPlatformSettings() : null
    const useR2 = bucket === 'videos' && (isR2Configured() || Boolean(ps?.r2Enabled))
    const meta = validateUploadMeta(bucket, body.fileName, body.mime, body.sizeBytes, { useR2 })
    if (!meta.ok) return sendJson(res, 400, { error: meta.error })

    const folderRaw = String(body.folder || 'admin').trim()
    const folder = /^[a-zA-Z0-9_-]{1,64}$/.test(folderRaw) ? folderRaw : 'admin'
    const kind = safeName(body.kind || (bucket === 'videos' ? 'video' : 'poster')).replace(/\./g, '')
    const path = `${folder}/${kind}-${Date.now()}-${meta.cleanName}`

    if (useR2) {
      if (isR2Configured()) {
        const r2 = createR2UploadUrl(path, 7200)
        if (r2?.signedUrl) {
          return sendJson(res, 200, { signedUrl: r2.signedUrl, path: r2.storagePath, publicUrl: null, provider: 'r2' })
        }
      }
      const cfg = getSupabaseConfig()
      const efResp = await fetch(`${cfg.url}/functions/v1/play`, {
        method: 'POST',
        headers: {
          apikey: cfg.key,
          Authorization: `Bearer ${ctx.accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ action: 'sign-r2-upload', objectKey: path })
      })
      const efData = await efResp.json().catch(() => ({}))
      if (efResp.ok && efData?.signedUrl) {
        return sendJson(res, 200, { signedUrl: efData.signedUrl, path: efData.storagePath, publicUrl: null, provider: 'r2' })
      }
      return sendJson(res, 500, { error: efData?.error || 'Impossible de préparer l’envoi du fichier.' })
    }

    const { data, error } = await db.storage.from(bucket).createSignedUploadUrl(path)
    if (error || !data?.signedUrl) {
      return safeError(res, 400, 'Impossible de préparer le téléversement.', error)
    }
    const publicUrl = bucket === 'posters' ? db.storage.from('posters').getPublicUrl(path).data.publicUrl : null
    return sendJson(res, 200, { signedUrl: data.signedUrl, path, publicUrl, provider: 'supabase' })
  }

  if (action === 'save-title') {
    const f = body.form || {}
    const isNew = !body.id || body.id === 'new'
    const title = String(f.title || '').trim().slice(0, 160)
    const posterUrl = String(f.poster_url || '').trim()
    const backdropUrl = String(f.backdrop_url || '').trim()

    if (!title) return sendJson(res, 400, { error: 'Le titre est obligatoire.' })
    if (f.status === 'published' && !posterUrl) {
      return sendJson(res, 400, { error: 'Une page de couverture (affiche 2:3) est obligatoire pour publier un contenu sur Kora.' })
    }
    if (posterUrl && !isSafeMediaUrl(posterUrl)) {
      return sendJson(res, 400, { error: 'L’URL de couverture doit être une URL HTTPS valide.' })
    }
    if (backdropUrl && !isSafeMediaUrl(backdropUrl)) {
      return sendJson(res, 400, { error: 'L’URL de bannière doit être une URL HTTPS valide.' })
    }

    const row = {
      title,
      type: ['series', 'film', 'doc', 'short'].includes(f.type) ? f.type : 'series',
      year: f.year ? Math.max(1900, Math.min(2100, Number(f.year))) : null,
      duration_min: f.duration_min ? Math.max(1, Math.min(600, Number(f.duration_min))) : null,
      country: String(f.country || 'Mali').trim().slice(0, 60) || 'Mali',
      original_language: f.original_language ? String(f.original_language).slice(0, 8) : null,
      age_rating: ['Tous', '7+', '12+', '16+', '18+'].includes(f.age_rating) ? f.age_rating : 'Tous',
      synopsis_short: (String(f.synopsis_short || '').trim() || String(f.synopsis_long || '').trim()).slice(0, 180),
      synopsis_long: String(f.synopsis_long || '').trim().slice(0, 4000),
      status: ['draft', 'published', 'unpublished'].includes(f.status) ? f.status : 'published',
      is_trending: !!f.is_trending,
      is_new: !!f.is_new,
      is_exclusive: !!f.is_exclusive,
      available_from: f.available_from || null,
      available_until: f.available_until || null,
      rental_price_xof: f.rental_price_xof && Number(f.rental_price_xof) > 0 ? Math.round(Number(f.rental_price_xof)) : null,
      premiere_at: f.premiere_at ? new Date(String(f.premiere_at)).toISOString() : null,
      clip_url: f.clip_url && isSafeMediaUrl(f.clip_url) ? String(f.clip_url).trim() : null,
      poster_url: posterUrl || null,
      backdrop_url: backdropUrl || null,
      updated_at: new Date().toISOString()
    }

    const editId = isNew ? null : Number(body.id)
    if (!isNew && (!Number.isInteger(editId) || editId <= 0)) return sendJson(res, 400, { error: 'Identifiant invalide.' })

    const r = isNew
      ? await db.from('titles').insert(row).select('id').single()
      : await db.from('titles').update(row).eq('id', editId).select('id').single()
    if (r.error) return safeError(res, 400, 'Impossible d’enregistrer cette œuvre.', r.error)
    const tid = r.data.id

    const sel = Array.isArray(body.genres) ? body.genres.filter(x => Number.isInteger(Number(x))).slice(0, 15) : []
    await db.from('title_genres').delete().eq('title_id', tid)
    if (sel.length) await db.from('title_genres').insert(sel.map(genre_id => ({ title_id: tid, genre_id: Number(genre_id) })))

    await db.from('title_people').delete().eq('title_id', tid)
    const [di, ci] = await Promise.all([peopleIds(db, names(body.director)), peopleIds(db, names(body.cast))])
    const links = [
      ...di.map(person_id => ({ title_id: tid, person_id, role: 'director', position: 0 })),
      ...ci.map((person_id, i) => ({ title_id: tid, person_id, role: 'actor', position: i + 1 }))
    ]
    if (links.length) await db.from('title_people').insert(links)

    await logAudit(db, uid, isNew ? 'create_title' : 'update_title', 'titles', tid)
    return sendJson(res, 200, { id: tid })
  }

  if (action === 'add-episode') {
    const titleId = Number(body.titleId)
    const seasonNum = Math.max(1, Math.min(99, Number(body.season) || 1))
    const epTitle = String(body.title || '').trim().slice(0, 120)
    if (!Number.isInteger(titleId) || titleId <= 0 || !epTitle) return sendJson(res, 400, { error: 'Titre d’épisode requis.' })

    let { data: sRow } = await db.from('seasons').select('id,number').eq('title_id', titleId).eq('number', seasonNum).maybeSingle()
    if (!sRow) {
      const ins = await db.from('seasons').insert({ title_id: titleId, number: seasonNum }).select('id,number').single()
      if (ins.error) return safeError(res, 400, 'Impossible de créer la saison.', ins.error)
      sRow = ins.data
    }
    const { data: existingEps } = await db.from('episodes').select('number').eq('season_id', sRow.id)
    const nextNum = (existingEps || []).length + 1
    const { error } = await db.from('episodes').insert({
      season_id: sRow.id,
      number: nextNum,
      title: epTitle,
      synopsis: String(body.synopsis || '').trim().slice(0, 1000) || null,
      duration_min: Math.max(1, Math.min(300, Number(body.duration_min) || 45)),
      intro_end_sec: Math.max(0, Math.min(600, Number(body.intro_end_sec) || 75))
    })
    if (error) return safeError(res, 400, 'Impossible d’ajouter l’épisode.', error)
    return sendJson(res, 200, { ok: true, season: seasonNum, number: nextNum })
  }

  if (action === 'delete-episode') {
    const id = Number(body.id)
    if (!Number.isInteger(id) || id <= 0) return sendJson(res, 400, { error: 'Identifiant invalide.' })
    const { error } = await db.from('episodes').delete().eq('id', id)
    if (error) return safeError(res, 400, 'Impossible de supprimer cet épisode.', error)
    return sendJson(res, 200, { ok: true })
  }

  if (action === 'register-video') {
    const { title_id, episode_id, storage_path, size_bytes, mime } = body
    if (!isSafeStoragePath(storage_path) || (!title_id && !episode_id)) {
      return sendJson(res, 400, { error: 'Paramètres vidéo invalides.' })
    }
    const col = title_id ? 'title_id' : 'episode_id'
    const val = Number(title_id || episode_id)
    if (!Number.isInteger(val) || val <= 0) return sendJson(res, 400, { error: 'Cible vidéo invalide.' })
    await db.from('video_assets').delete().eq(col, val)
    const { error } = await db.from('video_assets').insert({
      ...(title_id ? { title_id: val } : { episode_id: val }),
      storage_path: String(storage_path),
      size_bytes: Math.max(0, Number(size_bytes) || 0),
      mime: String(mime || 'video/mp4').slice(0, 40),
      status: 'ready'
    })
    if (error) return safeError(res, 400, 'Impossible d’enregistrer la vidéo.', error)
    return sendJson(res, 200, { ok: true })
  }

  if (action === 'import-preview') {
    const rawUrl = String(body.url || '').trim()
    if (!rawUrl) return sendJson(res, 400, { error: 'Collez un lien YouTube (vidéo, playlist ou chaîne).' })
    try {
      const preview = await fetchYoutubeImportPreview(rawUrl)
      return sendJson(res, 200, { preview })
    } catch (e) {
      return sendJson(res, 400, { error: e?.message || 'Impossible d’analyser ce lien YouTube.' })
    }
  }

  if (action === 'import-commit') {
    const mode = body.mode === 'separate_items' ? 'separate_items' : 'single_title'
    const requestedStatus = body.status === 'published' ? 'published' : 'draft'
    const item = body.item && typeof body.item === 'object' ? body.item : {}
    const selectedEps = Array.isArray(body.selectedEpisodes) ? body.selectedEpisodes.slice(0, 60) : []
    const country = String(body.country || item.country || 'Mali').trim().slice(0, 60) || 'Mali'
    const origLang = String(body.original_language || item.original_language || 'fr').trim().slice(0, 8) || 'fr'
    const ageRating = ['Tous', '7+', '12+', '16+', '18+'].includes(body.age_rating) ? body.age_rating : 'Tous'
    const genreIds = Array.isArray(body.genres) ? body.genres.map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 15) : []
    const dirIds = await peopleIds(db, names(item.director))

    if (mode === 'separate_items') {
      if (!selectedEps.length) return sendJson(res, 400, { error: 'Sélectionnez au moins une vidéo à importer.' })
      const batch = selectedEps.slice(0, 25)
      const baseType = ['film', 'doc', 'short'].includes(item.type) ? item.type : 'short'
      const createdIds = []
      const createdItems = []

      for (let i = 0; i < batch.length; i++) {
        const ep = batch[i]
        const epTitle = String(ep.title || '').trim().slice(0, 160)
        if (!epTitle) continue
        const rawThumb = String(ep.thumbnail_url || item.poster_url || '').trim()
        const mirroredPoster = rawThumb ? await mirrorExternalImageToSupabase(db, rawThumb, 'imports') : ''
        const finalStatus = requestedStatus === 'published' && mirroredPoster ? 'published' : 'draft'
        const synLong = String(ep.synopsis || item.synopsis_long || `Œuvre réalisée par ${item.director || 'un créateur partenaire'}.`).trim().slice(0, 4000)
        const synShort = synLong.replace(/\s+/g, ' ').slice(0, 175)

        const ins = await db.from('titles').insert({
          title: epTitle,
          type: baseType,
          year: item.year ? Math.max(1900, Math.min(2100, Number(item.year))) : new Date().getFullYear(),
          duration_min: Math.max(1, Math.min(600, Number(ep.duration_min) || 15)),
          country,
          original_language: origLang,
          age_rating: ageRating,
          synopsis_short: synShort,
          synopsis_long: synLong,
          status: finalStatus,
          is_new: true,
          poster_url: mirroredPoster || null,
          backdrop_url: mirroredPoster || null,
          updated_at: new Date().toISOString()
        }).select('id').single()

        if (ins.data?.id) {
          const tid = ins.data.id
          createdIds.push(tid)
          createdItems.push({ sourceIndex: i, titleId: tid })
          if (genreIds.length) await db.from('title_genres').insert(genreIds.map(genre_id => ({ title_id: tid, genre_id })))
          if (dirIds.length) await db.from('title_people').insert(dirIds.map(person_id => ({ title_id: tid, person_id, role: 'director', position: 0 })))
          await db.from('title_languages').insert({ title_id: tid, language_code: origLang, kind: 'audio' })

          if (ep.uploadedStoragePath && isSafeStoragePath(ep.uploadedStoragePath)) {
            await db.from('video_assets').insert({
              title_id: tid,
              storage_path: String(ep.uploadedStoragePath),
              size_bytes: Math.max(0, Number(ep.sizeBytes) || 0),
              mime: String(ep.mime || 'video/mp4').slice(0, 40),
              status: 'ready'
            })
          } else if (!ep.hasLocalFile && isValidYoutubeId(ep.videoId)) {
            await db.from('video_assets').insert({
              title_id: tid,
              hls_url: buildYoutubeEmbedUrl(ep.videoId),
              size_bytes: 0,
              mime: 'video/youtube',
              status: 'ready'
            })
          }
        }
      }

      if (!createdIds.length) return sendJson(res, 400, { error: 'Aucune fiche n’a pu être créée.' })
      await logAudit(db, uid, `import_express_batch:${createdIds.length}`, 'titles', createdIds[0])
      return sendJson(res, 200, { createdCount: createdIds.length, ids: createdIds, createdItems })
    }

    const title = String(item.title || '').trim().slice(0, 160)
    if (!title) return sendJson(res, 400, { error: 'Le titre est obligatoire.' })
    const posterRaw = String(item.poster_url || '').trim()
    const backdropRaw = String(item.backdrop_url || '').trim()
    const mirroredPoster = posterRaw ? await mirrorExternalImageToSupabase(db, posterRaw, 'imports') : ''
    const mirroredBackdrop = backdropRaw
      ? (backdropRaw === posterRaw ? mirroredPoster : await mirrorExternalImageToSupabase(db, backdropRaw, 'imports'))
      : mirroredPoster

    const finalType = ['series', 'film', 'doc', 'short'].includes(item.type) ? item.type : (selectedEps.length > 1 ? 'series' : 'short')
    const finalStatus = requestedStatus === 'published' && mirroredPoster ? 'published' : 'draft'
    const synLong = String(item.synopsis_long || '').trim().slice(0, 4000)
    const synShort = (String(item.synopsis_short || '').trim() || synLong).slice(0, 180)

    const ins = await db.from('titles').insert({
      title,
      type: finalType,
      year: item.year ? Math.max(1900, Math.min(2100, Number(item.year))) : new Date().getFullYear(),
      duration_min: Math.max(1, Math.min(600, Number(item.duration_min) || 20)),
      country,
      original_language: origLang,
      age_rating: ageRating,
      synopsis_short: synShort,
      synopsis_long: synLong,
      status: finalStatus,
      is_new: true,
      poster_url: mirroredPoster || null,
      backdrop_url: mirroredBackdrop || null,
      updated_at: new Date().toISOString()
    }).select('id').single()
    if (ins.error) return safeError(res, 400, 'Impossible d’enregistrer cette œuvre importée.', ins.error)

    const tid = ins.data.id
    if (genreIds.length) await db.from('title_genres').insert(genreIds.map(genre_id => ({ title_id: tid, genre_id })))
    if (dirIds.length) await db.from('title_people').insert(dirIds.map(person_id => ({ title_id: tid, person_id, role: 'director', position: 0 })))
    await db.from('title_languages').insert({ title_id: tid, language_code: origLang, kind: 'audio' })

    let episodesCount = 0
    const createdEpisodes = []
    if (finalType === 'series' && selectedEps.length > 0) {
      const seasonNums = [...new Set(selectedEps.map(e => Math.max(1, Math.min(99, Number(e.season) || 1))))].sort((a, b) => a - b)
      const sMap = new Map()
      for (const sn of seasonNums) {
        const sIns = await db.from('seasons').insert({ title_id: tid, number: sn }).select('id,number').single()
        if (sIns.data?.id) sMap.set(sn, sIns.data.id)
      }
      const usedPerSeason = new Map()
      for (let i = 0; i < selectedEps.length; i++) {
        const ep = selectedEps[i]
        const sn = Math.max(1, Math.min(99, Number(ep.season) || 1))
        const sid = sMap.get(sn)
        if (!sid) continue
        const used = usedPerSeason.get(sn) || new Set()
        let epNumber = Math.max(1, Number(ep.number) || 1)
        while (used.has(epNumber)) epNumber++
        used.add(epNumber)
        usedPerSeason.set(sn, used)

        const epIns = await db.from('episodes').insert({
          season_id: sid,
          number: epNumber,
          title: String(ep.title || `Épisode ${epNumber}`).trim().slice(0, 120),
          synopsis: String(ep.synopsis || '').trim().slice(0, 1000) || null,
          duration_min: Math.max(1, Math.min(300, Number(ep.duration_min) || 20)),
          intro_end_sec: 0
        }).select('id').single()
        if (epIns.data?.id) {
          episodesCount++
          createdEpisodes.push({ sourceIndex: i, episodeId: epIns.data.id, season: sn, number: epNumber })
          if (ep.uploadedStoragePath && isSafeStoragePath(ep.uploadedStoragePath)) {
            await db.from('video_assets').insert({
              episode_id: epIns.data.id,
              storage_path: String(ep.uploadedStoragePath),
              size_bytes: Math.max(0, Number(ep.sizeBytes) || 0),
              mime: String(ep.mime || 'video/mp4').slice(0, 40),
              status: 'ready'
            })
          } else if (ep.webSeedUrl && isSafeMediaUrl(ep.webSeedUrl)) {
            await db.from('video_assets').insert({
              episode_id: epIns.data.id,
              hls_url: String(ep.webSeedUrl).trim(),
              size_bytes: Math.max(0, Number(ep.sizeBytes) || 0),
              mime: 'video/mp4',
              status: 'ready'
            })
          } else if (!ep.hasLocalFile && isValidYoutubeId(ep.videoId)) {
            await db.from('video_assets').insert({
              episode_id: epIns.data.id,
              hls_url: buildYoutubeEmbedUrl(ep.videoId),
              size_bytes: 0,
              mime: 'video/youtube',
              status: 'ready'
            })
          }
        }
      }
    } else if (item.uploadedStoragePath && isSafeStoragePath(item.uploadedStoragePath)) {
      await db.from('video_assets').insert({
        title_id: tid,
        storage_path: String(item.uploadedStoragePath),
        size_bytes: Math.max(0, Number(item.sizeBytes) || 0),
        mime: String(item.mime || 'video/mp4').slice(0, 40),
        status: 'ready'
      })
    } else if (item.mainWebSeedUrl && isSafeMediaUrl(item.mainWebSeedUrl)) {
      await db.from('video_assets').insert({
        title_id: tid,
        hls_url: String(item.mainWebSeedUrl).trim(),
        size_bytes: 0,
        mime: 'video/mp4',
        status: 'ready'
      })
    } else if (!item.hasLocalFile && isValidYoutubeId(item.videoId || selectedEps[0]?.videoId)) {
      const singleVid = item.videoId || selectedEps[0]?.videoId
      await db.from('video_assets').insert({
        title_id: tid,
        hls_url: buildYoutubeEmbedUrl(singleVid),
        size_bytes: 0,
        mime: 'video/youtube',
        status: 'ready'
      })
    }

    if (finalStatus === 'published') {
      try { await db.rpc('notify_release_followers', { p_title_id: tid, p_episode_label: null }) } catch { /* optionnel */ }
    }

    await logAudit(db, uid, `import_express:${finalType}:eps=${episodesCount}`, 'titles', tid)
    return sendJson(res, 200, { createdCount: 1, id: tid, episodesCount, createdEpisodes })
  }

  if (action === 'cc-import') {
    const source = body.source === 'youtube_cc' ? 'youtube_cc' : 'archive'
    const externalId = String(body.externalId || '').trim()
    if (!externalId) return sendJson(res, 400, { error: 'Identifiant de l’œuvre manquant.' })

    const country = String(body.country || 'Afrique').trim().slice(0, 60) || 'Afrique'
    const reqType = String(body.type || 'auto').trim()
    const requestedStatus = body.status === 'draft' ? 'draft' : 'published'

    if (source === 'archive') {
      let resolved
      try {
        resolved = await resolveInternetArchiveStream(externalId)
      } catch (e) {
        return sendJson(res, 400, { error: e?.message || 'Impossible de récupérer le flux vidéo de cette œuvre.' })
      }

      const rawMetaTitle = Array.isArray(resolved.metadata?.title) ? resolved.metadata.title[0] : resolved.metadata?.title
      const rawMetaCreator = Array.isArray(resolved.metadata?.creator) ? resolved.metadata.creator.join(', ') : resolved.metadata?.creator
      const title = String(body.title || rawMetaTitle || externalId).trim().slice(0, 160)
      const director = String(body.director || rawMetaCreator || 'Domaine public / Libre').trim().slice(0, 120)
      const durationMin = Math.max(1, Math.min(600, Number(resolved.duration_min || body.duration_min) || 25))
      const year = Math.max(1900, Math.min(2100, Number(body.year) || new Date().getFullYear()))
      const licenseText = String(body.licenseLabel || 'Licence libre vérifiée').trim()
      const baseSyn = String(body.synopsis || `Film en licence libre (${licenseText}).`).trim().slice(0, 3600)
      const synLong = `${baseSyn}\n\nCrédit & Licence : ${director} (${licenseText}).`.slice(0, 4000)
      const synShort = baseSyn.replace(/\s+/g, ' ').slice(0, 175)

      const posterUrl = await mirrorExternalImageToSupabase(db, String(body.poster_url || `https://archive.org/services/img/${encodeURIComponent(externalId)}`), 'cc')
      const playable = Boolean(resolved.streamUrl)
      const inferredType = ['series', 'film', 'doc', 'short'].includes(reqType)
        ? reqType
        : (/documentaire|documentary|history/i.test(`${title} ${baseSyn}`) ? 'doc' : durationMin <= 30 ? 'short' : 'film')
      const finalStatus = playable && requestedStatus === 'published' && posterUrl ? 'published' : 'draft'

      const ins = await db.from('titles').insert({
        title,
        type: inferredType,
        year,
        duration_min: durationMin,
        country,
        original_language: 'fr',
        age_rating: 'Tous',
        synopsis_short: synShort,
        synopsis_long: synLong,
        status: finalStatus,
        is_new: true,
        poster_url: posterUrl || null,
        backdrop_url: posterUrl || null,
        updated_at: new Date().toISOString()
      }).select('id').single()
      if (ins.error) return safeError(res, 400, 'Impossible d’importer cette œuvre libre.', ins.error)

      const tid = ins.data.id
      const dirIds = await peopleIds(db, names(director))
      if (dirIds.length) await db.from('title_people').insert(dirIds.map(person_id => ({ title_id: tid, person_id, role: 'director', position: 0 })))
      await db.from('title_languages').insert({ title_id: tid, language_code: 'fr', kind: 'audio' })

      if (playable && resolved.streamUrl) {
        const vidIns = await db.from('video_assets').insert({
          title_id: tid,
          hls_url: resolved.streamUrl,
          size_bytes: resolved.sizeBytes || 0,
          mime: 'video/mp4',
          status: 'ready'
        })
        if (vidIns.error) {
          console.error('[cc-import video_assets]', vidIns.error.message)
        }
      }

      await logAudit(db, uid, `cc_import_archive:${playable ? 'playable' : 'draft'}`, 'titles', tid)
      return sendJson(res, 200, { ok: true, id: tid, playable, status: finalStatus })
    }

    if (!/^[A-Za-z0-9_-]{11}$/.test(externalId)) {
      return sendJson(res, 400, { error: 'Identifiant vidéo CC-BY invalide.' })
    }

    let preview = null
    try {
      preview = await fetchYoutubeImportPreview(`https://www.youtube.com/watch?v=${externalId}`)
    } catch { /* fallback champs fournis */ }

    const title = String(preview?.title || body.title || '').trim().slice(0, 160)
    if (!title) return sendJson(res, 400, { error: 'Titre manquant.' })
    const director = String(preview?.director || body.director || 'Créateur CC-BY').trim().slice(0, 120)
    const durationMin = Math.max(1, Math.min(600, Number(preview?.duration_min || body.duration_min) || 12))
    const year = Math.max(1900, Math.min(2100, Number(preview?.year || body.year) || new Date().getFullYear()))
    const licenseText = String(body.licenseLabel || 'Creative Commons CC-BY').trim()
    const baseSyn = String(preview?.synopsis_long || body.synopsis || `Œuvre sous licence ${licenseText} par ${director}.`).trim().slice(0, 3600)
    const synLong = `${baseSyn}\n\nCrédit & Licence : ${director} (${licenseText}).`.slice(0, 4000)
    const synShort = (preview?.synopsis_short || baseSyn).replace(/\s+/g, ' ').slice(0, 175)

    const posterRaw = String(preview?.poster_url || body.poster_url || `https://i.ytimg.com/vi/${externalId}/hqdefault.jpg`).trim()
    const backdropRaw = String(preview?.backdrop_url || posterRaw).trim()
    const posterUrl = await mirrorExternalImageToSupabase(db, posterRaw, 'cc')
    const backdropUrl = backdropRaw === posterRaw ? posterUrl : await mirrorExternalImageToSupabase(db, backdropRaw, 'cc')

    const inferredType = ['series', 'film', 'doc', 'short'].includes(reqType)
      ? reqType
      : (preview?.type || (durationMin <= 30 ? 'short' : 'film'))
    const finalStatus = requestedStatus === 'published' && posterUrl ? 'published' : 'draft'

    const ins = await db.from('titles').insert({
      title,
      type: inferredType,
      year,
      duration_min: durationMin,
      country,
      original_language: 'fr',
      age_rating: 'Tous',
      synopsis_short: synShort,
      synopsis_long: synLong,
      status: finalStatus,
      is_new: true,
      poster_url: posterUrl || null,
      backdrop_url: backdropUrl || null,
      updated_at: new Date().toISOString()
    }).select('id').single()
    if (ins.error) return safeError(res, 400, 'Impossible d’importer cette œuvre CC-BY.', ins.error)

    const tid = ins.data.id
    const dirIds = await peopleIds(db, names(director))
    if (dirIds.length) await db.from('title_people').insert(dirIds.map(person_id => ({ title_id: tid, person_id, role: 'director', position: 0 })))
    await db.from('title_languages').insert({ title_id: tid, language_code: 'fr', kind: 'audio' })

    if (body.storagePath && isSafeStoragePath(body.storagePath)) {
      await db.from('video_assets').insert({
        title_id: tid,
        storage_path: String(body.storagePath),
        size_bytes: Math.max(0, Number(body.sizeBytes) || 0),
        mime: 'video/mp4',
        status: 'ready'
      })
    } else {
      await db.from('video_assets').insert({
        title_id: tid,
        hls_url: buildYoutubeEmbedUrl(externalId),
        size_bytes: 0,
        mime: 'video/youtube',
        status: 'ready'
      })
    }

    await logAudit(db, uid, `cc_import_youtube:${finalStatus}`, 'titles', tid)
    return sendJson(res, 200, { ok: true, id: tid, playable: true, status: finalStatus })
  }

  return sendJson(res, 400, { error: 'Action inconnue.' })
}
