import { catalog as fallbackCatalog } from '../server/catalog.js'
import { buildCatalogPayload, createAnonClient, getOrigin, getQuery, sendJson } from '../server/supabaseServer.js'

const esc = s => String(s || '').replace(/[&"'<>]/g, c => ({
  '&': '&amp;',
  '"': '&quot;',
  "'": '&#39;',
  '<': '&lt;',
  '>': '&gt;'
}[c]))

export default async function handler(req, res) {
  const q = getQuery(req)
  const action = q.get('action') || ''
  const sb = createAnonClient()

  // Aperçu riche Open Graph pour WhatsApp / réseaux sociaux (/s/:id -> /api/catalog?action=share&id=:id)
  if (action === 'share') {
    const id = Number(q.get('id'))
    const origin = getOrigin(req)
    let item = null
    if (sb && Number.isInteger(id) && id > 0) {
      const { data } = await sb
        .from('titles')
        .select('id,title,type,year,country,duration_min,synopsis_short,synopsis_long,poster_url,backdrop_url')
        .eq('id', id)
        .eq('status', 'published')
        .maybeSingle()
      item = data
    }
    if (!item && Number.isInteger(id) && id > 0) {
      item = (fallbackCatalog.items || []).find(x => x.id === id) || null
    }

    const targetHash = item ? `/#/titre/${item.id}` : '/#/'
    const title = item ? `${item.title} (${item.year || ''}) — Regarder sur Kora` : 'Kora — Cinéma & Séries d’Afrique'
    const desc = item
      ? (item.synopsis_short || item.synopsis_long || item.synopsis || 'Découvrez cette œuvre africaine en streaming et hors connexion sur Kora.').slice(0, 200)
      : 'Films, séries et documentaires maliens et africains en streaming et hors connexion.'
    const rawImg = item ? (item.backdrop_url || item.poster_url || item.backdrop || item.poster || '') : ''
    const img = rawImg && /^https?:\/\//i.test(rawImg) ? rawImg : `${origin}/icon-512.png`
    const canonicalShare = item ? `${origin}/s/${item.id}` : origin

    const html = `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(desc)}" />
  <meta property="og:site_name" content="Kora" />
  <meta property="og:type" content="video.movie" />
  <meta property="og:locale" content="fr_FR" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(desc)}" />
  <meta property="og:image" content="${esc(img)}" />
  <meta property="og:url" content="${esc(canonicalShare)}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${esc(title)}" />
  <meta name="twitter:description" content="${esc(desc)}" />
  <meta name="twitter:image" content="${esc(img)}" />
  <meta http-equiv="refresh" content="0;url=${esc(targetHash)}" />
</head>
<body style="background:#16140F;color:#EDEBE4;font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;text-align:center">
  <div>
    <p style="font-size:1.1rem;margin-bottom:14px">Ouverture sur <strong>Kora</strong>…</p>
    <a href="${esc(targetHash)}" style="color:#F2C334;font-weight:700">Cliquez ici si la page ne s’ouvre pas automatiquement</a>
  </div>
  <script>location.replace(${JSON.stringify(targetHash)});</script>
</body>
</html>`

    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600')
    return res.status(200).send(html)
  }

  // Lecture publique de la salle virtuelle d'avant-première (réactions & compteur de rappels)
  if (action === 'premiere-room') {
    const id = Number(q.get('id'))
    if (!Number.isInteger(id) || id <= 0) return sendJson(res, 400, { error: 'Titre invalide.' })
    if (!sb) return sendJson(res, 200, { reactions: [], remindersCount: 0 })
    const [reac, rem] = await Promise.all([
      sb.from('premiere_reactions')
        .select('id,author_name,message,emoji,created_at')
        .eq('title_id', id)
        .order('id', { ascending: false })
        .limit(35),
      sb.from('premiere_reminders')
        .select('title_id', { count: 'exact', head: true })
        .eq('title_id', id)
    ])
    res.setHeader('Cache-Control', 'no-store')
    return sendJson(res, 200, {
      reactions: (reac.data || []).reverse(),
      remindersCount: rem.count || 0
    })
  }

  // Page publique d'une chaîne créateur / réalisateur (#/chaine/:id)
  if (action === 'channel') {
    const id = String(q.get('id') || '').trim()
    if (!/^[0-9a-f-]{36}$/i.test(id)) return sendJson(res, 400, { error: 'Chaîne introuvable.' })
    if (!sb) return sendJson(res, 404, { error: 'Service momentanément indisponible.' })

    const [chRes, folRes, tiRes] = await Promise.all([
      sb.from('creator_channels').select('account_id,channel_name,bio,country,avatar_url,verified,created_at').eq('account_id', id).maybeSingle(),
      sb.from('creator_follows').select('creator_id', { count: 'exact', head: true }).eq('creator_id', id),
      sb.from('titles')
        .select('id')
        .eq('creator_id', id)
        .eq('status', 'published')
        .not('poster_url', 'is', null)
        .neq('poster_url', '')
        .order('id', { ascending: false })
    ])

    res.setHeader('Cache-Control', 'no-store')
    return sendJson(res, 200, {
      channel: chRes.data || {
        account_id: id,
        channel_name: 'Studio Créateur Kora',
        bio: 'Créateur et producteur partenaire sur Kora.',
        country: 'Mali',
        verified: false
      },
      followerCount: folRes.count || 0,
      titleIds: (tiRes.data || []).map(t => t.id)
    })
  }

  if (sb) {
    const [tiRes, chRes, colRes] = await Promise.all([
      sb.from('titles')
        .select('id,creator_id,type,title,synopsis_short,synopsis_long,year,duration_min,country,age_rating,poster_url,backdrop_url,trailer_url,clip_url,rental_price_xof,premiere_at,is_trending,is_new,is_exclusive,title_genres(genres(name)),title_people(role,position,people(name)),title_languages(kind,languages(name)),seasons(number,episodes(id,number,title,synopsis,duration_min,intro_end_sec))')
        .eq('status', 'published')
        .not('poster_url', 'is', null)
        .neq('poster_url', '')
        .order('id', { ascending: false }),
      sb.from('creator_channels').select('account_id,channel_name,verified').then(r => r, () => ({ data: [] })),
      sb.from('editorial_collections')
        .select('id,title,subtitle,badge,title_ids,position')
        .eq('active', true)
        .order('position', { ascending: true })
        .order('id', { ascending: false })
        .then(r => r, () => ({ data: [] }))
    ])

    if (!tiRes.error) {
      const chMap = new Map((chRes?.data || []).map(c => [c.account_id, c]))
      const enrichedRows = (tiRes.data || []).map(t => {
        const ch = t.creator_id ? chMap.get(t.creator_id) : null
        return {
          ...t,
          creator_name: ch?.channel_name || undefined,
          creator_verified: Boolean(ch?.verified)
        }
      })
      res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=120')
      return res.status(200).json(buildCatalogPayload(enrichedRows, colRes?.data || []))
    }
  }
  res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=120')
  res.status(200).json(fallbackCatalog)
}
