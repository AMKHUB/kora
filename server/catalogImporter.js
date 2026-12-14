import crypto from 'node:crypto'

// Module serveur dédié à l'Import Express YouTube et au Catalogue Libre de droits (CC-BY & Domaine public).
// Protégé contre SSRF : seuls les domaines officiels YouTube et Archive.org sont interrogés côté serveur.

const YT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8',
  Cookie: 'CONSENT=YES+cb.20240101-00-p0.fr+FX+999'
}

const TRUSTED_IMAGE_HOST_RE = /^(i\.ytimg\.com|img\.youtube\.com|([a-z0-9-]+\.)?archive\.org|is\d+-ssl\.mzstatic\.com|static\.tvmaze\.com|upload\.wikimedia\.org)$/i
const SAFE_YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be'
])

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
}

function stripHtml(raw) {
  return decodeXmlEntities(String(raw || ''))
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function cleanText(val) {
  if (Array.isArray(val)) return val.map(cleanText).filter(Boolean).join(', ')
  return stripHtml(val).replace(/\s+/g, ' ').trim()
}

function makeShortSynopsis(longText, fallbackTitle = '') {
  const clean = String(longText || '').replace(/\s+/g, ' ').trim()
  if (!clean) return fallbackTitle ? `Découvrez « ${fallbackTitle} » sur Kora.` : ''
  if (clean.length <= 175) return clean
  const cut = clean.slice(0, 172)
  const lastSpace = cut.lastIndexOf(' ')
  return (lastSpace > 90 ? cut.slice(0, lastSpace) : cut).trim() + '…'
}

function parseYear(raw) {
  const m = String(raw || '').match(/\b(19\d{2}|20\d{2})\b/)
  return m ? Number(m[1]) : new Date().getFullYear()
}

function parseDurationTextToMin(text) {
  const s = String(text || '').trim()
  if (!s) return 0
  if (/^\d+(\.\d+)?$/.test(s)) {
    const secs = Number(s)
    return secs > 120 ? Math.max(1, Math.round(secs / 60)) : Math.max(1, Math.round(secs))
  }
  const parts = s.split(':').map(p => Number(p.replace(/[^\d]/g, '')))
  if (parts.some(Number.isNaN)) return 0
  if (parts.length === 3) return Math.max(1, Math.round(parts[0] * 60 + parts[1] + parts[2] / 60))
  if (parts.length === 2) return Math.max(1, Math.round(parts[0] + parts[1] / 60))
  return 0
}

function parseIsoDurationToMin(iso) {
  const m = String(iso || '').match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i)
  if (!m) return 0
  const h = Number(m[1] || 0)
  const min = Number(m[2] || 0)
  const sec = Number(m[3] || 0)
  return Math.max(1, Math.round(h * 60 + min + sec / 60))
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

export function extractJsonVar(html, varName) {
  const src = String(html || '')
  const rx = new RegExp(`(?:var\\s+|window\\[\\s*["'])${varName}(?:["']\\s*\\])?\\s*=\\s*`, 'g')
  const match = rx.exec(src)
  if (!match) return null

  let start = src.indexOf('{', match.index + match[0].length)
  if (start < 0) return null

  let depth = 0
  let inString = false
  let escape = false
  for (let i = start; i < src.length; i++) {
    const ch = src[i]
    if (inString) {
      if (escape) {
        escape = false
      } else if (ch === '\\') {
        escape = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
    } else if (ch === '{') {
      depth++
    } else if (ch === '}') {
      depth--
      if (depth === 0) {
        try {
          return JSON.parse(src.slice(start, i + 1))
        } catch {
          return null
        }
      }
    }
  }
  return null
}

function walkRenderers(root, keyName, out = [], limit = 60) {
  if (!root || typeof root !== 'object' || out.length >= limit) return out
  if (Array.isArray(root)) {
    for (const item of root) {
      walkRenderers(item, keyName, out, limit)
      if (out.length >= limit) break
    }
    return out
  }
  if (Object.prototype.hasOwnProperty.call(root, keyName) && root[keyName] && typeof root[keyName] === 'object') {
    out.push(root[keyName])
    if (out.length >= limit) return out
  }
  for (const val of Object.values(root)) {
    if (val && typeof val === 'object') {
      walkRenderers(val, keyName, out, limit)
      if (out.length >= limit) break
    }
  }
  return out
}

function readRunsText(node) {
  if (!node) return ''
  if (typeof node.simpleText === 'string') return node.simpleText
  if (Array.isArray(node.runs)) return node.runs.map(r => r?.text || '').join('')
  return ''
}

export function parseXmlFeed(xmlText) {
  const xml = String(xmlText || '')
  const headPart = xml.split('<entry>')[0] || ''
  const feedTitleMatch = headPart.match(/<title>([\s\S]*?)<\/title>/i)
  const feedAuthorMatch = headPart.match(/<author>\s*<name>([\s\S]*?)<\/name>/i)
  const feedTitle = feedTitleMatch ? decodeXmlEntities(feedTitleMatch[1]).trim() : ''
  const feedAuthor = feedAuthorMatch ? decodeXmlEntities(feedAuthorMatch[1]).trim() : ''

  const entries = []
  const entryRx = /<entry>([\s\S]*?)<\/entry>/gi
  let m
  while ((m = entryRx.exec(xml)) !== null) {
    const block = m[1]
    const vid = (block.match(/<yt:videoId>([^<]+)<\/yt:videoId>/i) || [])[1]?.trim() || ''
    const title = decodeXmlEntities((block.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '').trim()
    const published = (block.match(/<published>([^<]+)<\/published>/i) || [])[1]?.trim() || ''
    const desc = decodeXmlEntities((block.match(/<media:description>([\s\S]*?)<\/media:description>/i) || [])[1] || '').trim()
    const thumb = (block.match(/<media:thumbnail[^>]+url="([^"]+)"/i) || [])[1]?.trim() || ''
    const author = decodeXmlEntities((block.match(/<author>\s*<name>([\s\S]*?)<\/name>/i) || [])[1] || feedAuthor || '').trim()
    if (/^[A-Za-z0-9_-]{11}$/.test(vid)) {
      entries.push({ videoId: vid, title, published, description: desc, thumbnailUrl: thumb, author })
    }
  }
  return { feedTitle, feedAuthor, entries }
}

export function parseYoutubeTarget(rawInput) {
  const raw = String(rawInput || '').trim()
  if (!raw) return null

  if (/^[A-Za-z0-9_-]{11}$/.test(raw)) {
    return { kind: 'video', videoId: raw }
  }
  if (/^(PL|OL|UU|FL|LL)[A-Za-z0-9_-]{10,64}$/.test(raw)) {
    return { kind: 'playlist', playlistId: raw, videoId: '' }
  }

  let u
  try {
    u = new URL(raw.startsWith('http://') || raw.startsWith('https://') ? raw : `https://${raw}`)
  } catch {
    return null
  }
  const host = u.hostname.toLowerCase()
  if (!SAFE_YOUTUBE_HOSTS.has(host)) return null

  const listParam = String(u.searchParams.get('list') || '').trim()
  const vParam = String(u.searchParams.get('v') || '').trim()
  const validVideoParam = /^[A-Za-z0-9_-]{11}$/.test(vParam) ? vParam : ''

  if (/^(PL|OL|UU|FL|LL)[A-Za-z0-9_-]{10,64}$/.test(listParam)) {
    return { kind: 'playlist', playlistId: listParam, videoId: validVideoParam }
  }

  if (host === 'youtu.be') {
    const seg = u.pathname.replace(/^\/+/, '').split('/')[0] || ''
    if (/^[A-Za-z0-9_-]{11}$/.test(seg)) return { kind: 'video', videoId: seg }
    return null
  }

  if (validVideoParam) {
    return { kind: 'video', videoId: validVideoParam }
  }

  const shortsMatch = u.pathname.match(/^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})(?:\/|$)/)
  if (shortsMatch) {
    return { kind: 'video', videoId: shortsMatch[1] }
  }

  const chMatch = u.pathname.match(/^\/channel\/(UC[A-Za-z0-9_-]{20,30})(?:\/|$)/)
  if (chMatch) {
    return { kind: 'channel', channelId: chMatch[1] }
  }

  const handleMatch = u.pathname.match(/^\/@([A-Za-z0-9._-]{2,60})(?:\/|$)/)
  if (handleMatch) {
    return { kind: 'channel', handle: `@${handleMatch[1]}`, pathPrefix: `/@${handleMatch[1]}` }
  }

  const customMatch = u.pathname.match(/^\/(c|user)\/([A-Za-z0-9._-]{2,60})(?:\/|$)/)
  if (customMatch) {
    return { kind: 'channel', handle: customMatch[2], pathPrefix: `/${customMatch[1]}/${customMatch[2]}` }
  }

  return null
}

async function bestYoutubeThumbs(videoId) {
  const hq = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
  const maxres = `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`
  try {
    const r = await fetchWithTimeout(maxres, { method: 'HEAD' }, 2500)
    if (r.ok) return { posterUrl: hq, backdropUrl: maxres }
  } catch { /* fallback hq */ }
  return { posterUrl: hq, backdropUrl: hq }
}

function cleanEpisodeMeta(rawTitle, seriesTitle, fallbackNumber) {
  let title = String(rawTitle || '').replace(/#[A-Za-z0-9_À-ÿ-]+/g, '').replace(/\s+/g, ' ').trim()
  let season = 1
  let number = fallbackNumber
  let hasExplicitNumber = false

  const sxe = title.match(/\bS0?(\d{1,2})\s*[-–—._ ]*[xXeE]\s*[-–—._ ]*0?(\d{1,3})\b/)
  const frSxE = title.match(/\bSaison\s*0?(\d{1,2})\s*[-–—:|/.,\s]{0,12}(?:[ÉE]pisode|[ÉE]p\.?)\s*[-–—:#N°\s]*0?(\d{1,3})\b/i)
  const epOnly = title.match(/\b(?:[ÉE]pisode|[ÉE]p\.?|Partie|Part)\s*[-–—:#N°\s]*0?(\d{1,3})\b/i)
  const hashNum = title.match(/(?:^|\s)#0?(\d{1,3})\b/)

  if (sxe) {
    season = Math.max(1, Number(sxe[1]))
    number = Math.max(1, Number(sxe[2]))
    hasExplicitNumber = true
  } else if (frSxE) {
    season = Math.max(1, Number(frSxE[1]))
    number = Math.max(1, Number(frSxE[2]))
    hasExplicitNumber = true
  } else if (epOnly) {
    number = Math.max(1, Number(epOnly[1]))
    hasExplicitNumber = true
  } else if (hashNum) {
    number = Math.max(1, Number(hashNum[1]))
    hasExplicitNumber = true
  }

  if (seriesTitle) {
    const escapedSeries = seriesTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const leadRx = new RegExp(`^${escapedSeries}\\s*[-|:–—]+\\s*`, 'i')
    title = title.replace(leadRx, '').trim()
  }

  if (!title) title = `Épisode ${number}`
  return { season, number, hasExplicitNumber, title: title.slice(0, 120) }
}

function inferKoraType(title, description, durationMin, isMultiEpisode) {
  if (isMultiEpisode) return 'series'
  const hay = `${title || ''} ${description || ''}`
  if (/documentaire|reportage|portrait|histoire vraie/i.test(hay)) return 'doc'
  if (durationMin <= 30 || /court[- ]m[ée]trage|short film|sketch/i.test(hay)) return 'short'
  return 'film'
}

export async function fetchYoutubeImportPreview(rawUrl) {
  const target = parseYoutubeTarget(rawUrl)
  if (!target) {
    throw new Error('Lien YouTube non reconnu. Collez un lien de vidéo, playlist ou chaîne YouTube.')
  }

  if (target.kind === 'video') {
    const vid = target.videoId
    let title = ''
    let description = ''
    let durationMin = 15
    let author = ''
    let year = new Date().getFullYear()
    let isCreativeCommons = false

    try {
      const htmlRes = await fetchWithTimeout(`https://www.youtube.com/watch?v=${encodeURIComponent(vid)}&hl=fr`, { headers: YT_HEADERS }, 8000)
      if (htmlRes.ok) {
        const html = await htmlRes.text()
        if (/Creative Commons|r[ée]utilisation autoris[ée]e|reuse allowed|creativecommons\.org\/licenses\/by/i.test(html)) {
          isCreativeCommons = true
        }
        const pr = extractJsonVar(html, 'ytInitialPlayerResponse')
        const vd = pr?.videoDetails
        if (vd) {
          title = String(vd.title || '').trim()
          description = String(vd.shortDescription || '').trim()
          durationMin = Math.max(1, Math.round((Number(vd.lengthSeconds) || 600) / 60))
          author = String(vd.author || '').trim()
        }
        const pubDate = pr?.microformat?.playerMicroformatRenderer?.publishDate || pr?.microformat?.playerMicroformatRenderer?.uploadDate
        if (pubDate) year = parseYear(pubDate)
      }
    } catch { /* fallback oEmbed */ }

    if (!title) {
      const oeRes = await fetchWithTimeout(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${encodeURIComponent(vid)}&format=json`, {}, 6000)
      if (!oeRes.ok) {
        throw new Error('Impossible de lire les informations de cette vidéo YouTube.')
      }
      const oe = await oeRes.json()
      title = String(oe.title || '').trim()
      author = String(oe.author_name || '').trim()
    }

    const cleanTitle = title.replace(/#[A-Za-z0-9_À-ÿ-]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 160) || 'Œuvre importée'
    const thumbs = await bestYoutubeThumbs(vid)
    const synopsisLong = description.slice(0, 3800) || `Œuvre réalisée par ${author || 'un créateur partenaire'}.`
    const type = inferKoraType(cleanTitle, synopsisLong, durationMin, false)

    return {
      source: 'youtube',
      kind: 'video',
      videoId: vid,
      title: cleanTitle,
      type,
      year,
      duration_min: durationMin,
      country: 'Mali',
      original_language: 'fr',
      director: author,
      synopsis_short: makeShortSynopsis(synopsisLong, cleanTitle),
      synopsis_long: synopsisLong,
      poster_url: thumbs.posterUrl,
      backdrop_url: thumbs.backdropUrl,
      isCreativeCommons,
      licenseLabel: isCreativeCommons ? 'Creative Commons CC-BY' : 'YouTube Standard',
      episodes: []
    }
  }

  if (target.kind === 'playlist') {
    const pid = target.playlistId
    const [htmlRes, xmlRes] = await Promise.all([
      fetchWithTimeout(`https://www.youtube.com/playlist?list=${encodeURIComponent(pid)}&hl=fr`, { headers: YT_HEADERS }, 8000).catch(() => null),
      fetchWithTimeout(`https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(pid)}`, { headers: YT_HEADERS }, 8000).catch(() => null)
    ])

    const xmlParsed = xmlRes && xmlRes.ok ? parseXmlFeed(await xmlRes.text()) : { feedTitle: '', feedAuthor: '', entries: [] }
    const xmlByVid = new Map(xmlParsed.entries.map(e => [e.videoId, e]))

    let playlistTitle = xmlParsed.feedTitle || ''
    let author = xmlParsed.feedAuthor || ''
    let synopsisLong = ''
    const collected = []

    if (htmlRes && htmlRes.ok) {
      const html = await htmlRes.text()
      const data = extractJsonVar(html, 'ytInitialData')
      const meta = data?.metadata?.playlistMetadataRenderer
      if (meta?.title) playlistTitle = String(meta.title).trim()
      if (meta?.description) synopsisLong = String(meta.description).trim()
      const ownerHeader = data?.header?.playlistHeaderRenderer?.ownerText
      if (!author && ownerHeader) author = readRunsText(ownerHeader).trim()

      const renderers = walkRenderers(data, 'playlistVideoRenderer', [], 100)
      for (let i = 0; i < renderers.length; i++) {
        const r = renderers[i]
        const vid = String(r.videoId || '').trim()
        if (!/^[A-Za-z0-9_-]{11}$/.test(vid)) continue
        const rawT = readRunsText(r.title)
        const sec = Number(r.lengthSeconds || 0)
        const durMin = sec > 0 ? Math.max(1, Math.round(sec / 60)) : (parseDurationTextToMin(readRunsText(r.lengthText)) || 20)
        const xmlItem = xmlByVid.get(vid)
        if (!author && r.shortBylineText) author = readRunsText(r.shortBylineText).trim()
        collected.push({
          videoId: vid,
          rawTitle: rawT || xmlItem?.title || `Épisode ${collected.length + 1}`,
          description: xmlItem?.description || '',
          published: xmlItem?.published || '',
          duration_min: durMin,
          thumbnail_url: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`
        })
      }
    }

    if (!collected.length && xmlParsed.entries.length) {
      for (const e of xmlParsed.entries) {
        collected.push({
          videoId: e.videoId,
          rawTitle: e.title,
          description: e.description,
          published: e.published,
          duration_min: 20,
          thumbnail_url: e.thumbnailUrl || `https://i.ytimg.com/vi/${e.videoId}/hqdefault.jpg`
        })
      }
    }

    if (!collected.length) {
      throw new Error('Aucune vidéo trouvée dans cette playlist (vérifiez qu’elle est publique).')
    }

    const cleanSeriesTitle = (playlistTitle || collected[0].rawTitle || 'Nouvelle série').slice(0, 160)
    const rawEpisodes = collected.slice(0, 100).map((item, idx) => {
      const epMeta = cleanEpisodeMeta(item.rawTitle, cleanSeriesTitle, idx + 1)
      return {
        videoId: item.videoId,
        season: epMeta.season,
        number: epMeta.number,
        hasExplicitNumber: epMeta.hasExplicitNumber,
        origIdx: idx,
        title: epMeta.title,
        synopsis: item.description.slice(0, 950),
        duration_min: item.duration_min || 20,
        thumbnail_url: item.thumbnail_url
      }
    })
    // Si la playlist YouTube est triée du plus récent au plus ancien (ex. Ép. 35 -> Ép. 1), remettre dans l'ordre chronologique S1·E1, S1·E2...
    const explicitCount = rawEpisodes.filter(e => e.hasExplicitNumber).length
    if (explicitCount >= 2) {
      rawEpisodes.sort((a, b) => (a.season - b.season) || (a.number - b.number) || (a.origIdx - b.origIdx))
    }
    const episodes = rawEpisodes.map(({ hasExplicitNumber: _h, origIdx: _o, ...rest }) => rest)

    const thumbs = await bestYoutubeThumbs(episodes[0].videoId)
    const avgDur = Math.max(1, Math.round(episodes.reduce((s, e) => s + (e.duration_min || 20), 0) / episodes.length))
    const finalSynopsis = synopsisLong || collected[0].description || `Série créée par ${author || 'un créateur partenaire'} (${episodes.length} épisodes).`
    const year = parseYear(collected[0].published)

    const isPlaylistCc = /\b(creative\s*commons|cc[- ]?by)\b/i.test(`${cleanSeriesTitle} ${finalSynopsis}`)

    return {
      source: 'youtube',
      kind: 'playlist',
      playlistId: pid,
      title: cleanSeriesTitle,
      type: episodes.length > 1 ? 'series' : inferKoraType(cleanSeriesTitle, finalSynopsis, avgDur, false),
      year,
      duration_min: avgDur,
      country: 'Mali',
      original_language: 'fr',
      director: author,
      synopsis_short: makeShortSynopsis(finalSynopsis, cleanSeriesTitle),
      synopsis_long: finalSynopsis.slice(0, 3800),
      poster_url: thumbs.posterUrl,
      backdrop_url: thumbs.backdropUrl,
      isCreativeCommons: isPlaylistCc,
      licenseLabel: isPlaylistCc ? 'Creative Commons CC-BY' : 'YouTube Standard',
      episodes
    }
  }

  // Cas 3 : Chaîne YouTube (channelId UC... ou @handle / /c/ / /user/)
  let channelId = target.channelId || ''
  let htmlData = null
  const channelPageUrl = channelId
    ? `https://www.youtube.com/channel/${encodeURIComponent(channelId)}/videos?hl=fr`
    : `https://www.youtube.com${target.pathPrefix}/videos?hl=fr`

  try {
    const chRes = await fetchWithTimeout(channelPageUrl, { headers: YT_HEADERS }, 8000)
    if (chRes.ok) {
      const chHtml = await chRes.text()
      htmlData = extractJsonVar(chHtml, 'ytInitialData')
      if (!channelId) {
        channelId = htmlData?.metadata?.channelMetadataRenderer?.externalId
          || (chHtml.match(/"externalId"\s*:\s*"(UC[A-Za-z0-9_-]{20,30})"/) || [])[1]
          || ''
      }
    }
  } catch { /* fallback feed si channelId présent */ }

  if (!channelId) {
    throw new Error('Impossible d’identifier cette chaîne YouTube. Vérifiez le lien ou utilisez le lien de la playlist.')
  }

  const xmlRes = await fetchWithTimeout(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`, { headers: YT_HEADERS }, 8000).catch(() => null)
  const xmlParsed = xmlRes && xmlRes.ok ? parseXmlFeed(await xmlRes.text()) : { feedTitle: '', feedAuthor: '', entries: [] }
  const xmlByVid = new Map(xmlParsed.entries.map(e => [e.videoId, e]))

  const chMeta = htmlData?.metadata?.channelMetadataRenderer || {}
  const channelName = String(chMeta.title || xmlParsed.feedTitle || xmlParsed.feedAuthor || 'Chaîne partenaire').trim()
  const channelDesc = String(chMeta.description || '').trim()

  const collected = []
  const seen = new Set()
  if (htmlData) {
    const vids = walkRenderers(htmlData, 'videoRenderer', [], 40)
    for (const v of vids) {
      const vid = String(v.videoId || '').trim()
      if (!/^[A-Za-z0-9_-]{11}$/.test(vid) || seen.has(vid)) continue
      seen.add(vid)
      const xmlItem = xmlByVid.get(vid)
      const durMin = parseDurationTextToMin(readRunsText(v.lengthText)) || 15
      collected.push({
        videoId: vid,
        rawTitle: readRunsText(v.title) || xmlItem?.title || `Vidéo ${collected.length + 1}`,
        description: xmlItem?.description || readRunsText(v.descriptionSnippet) || '',
        published: xmlItem?.published || '',
        duration_min: durMin,
        thumbnail_url: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`
      })
    }
  }
  for (const e of xmlParsed.entries) {
    if (collected.length >= 40) break
    if (seen.has(e.videoId)) continue
    seen.add(e.videoId)
    collected.push({
      videoId: e.videoId,
      rawTitle: e.title,
      description: e.description,
      published: e.published,
      duration_min: 15,
      thumbnail_url: e.thumbnailUrl || `https://i.ytimg.com/vi/${e.videoId}/hqdefault.jpg`
    })
  }

  if (!collected.length) {
    throw new Error('Aucune vidéo publique trouvée sur cette chaîne YouTube.')
  }

  const episodes = collected.slice(0, 40).map((item, idx) => {
    const epMeta = cleanEpisodeMeta(item.rawTitle, channelName, idx + 1)
    return {
      videoId: item.videoId,
      season: epMeta.season,
      number: epMeta.number,
      title: epMeta.title,
      synopsis: item.description.slice(0, 950),
      duration_min: item.duration_min || 15,
      thumbnail_url: item.thumbnail_url
    }
  })

  const thumbs = await bestYoutubeThumbs(episodes[0].videoId)
  const avgDur = Math.max(1, Math.round(episodes.reduce((s, e) => s + (e.duration_min || 15), 0) / episodes.length))
  const finalSynopsis = channelDesc || collected[0].description || `Sélection issue de la chaîne ${channelName}.`

  return {
    source: 'youtube',
    kind: 'channel',
    channelId,
    title: channelName.slice(0, 160),
    type: 'series',
    year: parseYear(collected[0].published),
    duration_min: avgDur,
    country: 'Mali',
    original_language: 'fr',
    director: channelName,
    synopsis_short: makeShortSynopsis(finalSynopsis, channelName),
    synopsis_long: finalSynopsis.slice(0, 3800),
    poster_url: thumbs.posterUrl,
    backdrop_url: thumbs.backdropUrl,
    episodes
  }
}

function formatLicenseBadge(rawLicenseUrl) {
  const s = String(rawLicenseUrl || '').toLowerCase()
  if (!s) return 'Domaine public / Libre'
  if (s.includes('publicdomain/zero') || s.includes('cc0')) return 'CC0 · Domaine public'
  if (s.includes('publicdomain/mark')) return 'Domaine public'
  if (s.includes('licenses/by-sa')) return 'Creative Commons CC-BY-SA'
  if (s.includes('licenses/by-nd')) return 'Creative Commons CC-BY-ND'
  if (s.includes('licenses/by/')) return 'Creative Commons CC-BY'
  return 'Licence libre vérifiée'
}

export async function searchCreativeCommonsCatalog({ query = '', source = 'archive', preset = 'africa' } = {}) {
  const cleanQuery = String(query || '').replace(/[()"{}[\]^~*:?!\\/]+/g, ' ').trim().slice(0, 100)
  const safePreset = ['africa', 'docs', 'shorts', 'classics'].includes(preset) ? preset : 'africa'

  if (source === 'youtube_cc') {
    const presetTerms = {
      africa: 'court métrage africain film complet',
      docs: 'documentaire afrique histoire culture',
      shorts: 'court métrage fiction francophone',
      classics: 'cinéma africain film complet'
    }
    const qTerm = cleanQuery || presetTerms[safePreset]

    const ytKey = (process.env.YOUTUBE_API_KEY || '').trim()
    if (ytKey) {
      const apiUrl = new URL('https://www.googleapis.com/youtube/v3/search')
      apiUrl.searchParams.set('part', 'snippet')
      apiUrl.searchParams.set('type', 'video')
      apiUrl.searchParams.set('videoLicense', 'creativeCommon')
      apiUrl.searchParams.set('maxResults', '18')
      apiUrl.searchParams.set('q', qTerm)
      apiUrl.searchParams.set('key', ytKey)

      const r = await fetchWithTimeout(apiUrl.toString(), {}, 8000)
      if (r.ok) {
        const j = await r.json()
        const items = Array.isArray(j.items) ? j.items : []
        const ids = items.map(it => it?.id?.videoId).filter(id => /^[A-Za-z0-9_-]{11}$/.test(id))
        const durMap = new Map()
        if (ids.length) {
          const detUrl = new URL('https://www.googleapis.com/youtube/v3/videos')
          detUrl.searchParams.set('part', 'contentDetails,snippet')
          detUrl.searchParams.set('id', ids.join(','))
          detUrl.searchParams.set('key', ytKey)
          const dr = await fetchWithTimeout(detUrl.toString(), {}, 8000).catch(() => null)
          if (dr && dr.ok) {
            const dj = await dr.json()
            for (const v of (dj.items || [])) {
              durMap.set(v.id, {
                duration_min: parseIsoDurationToMin(v.contentDetails?.duration) || 12,
                fullDesc: v.snippet?.description || ''
              })
            }
          }
        }
        return items
          .filter(it => /^[A-Za-z0-9_-]{11}$/.test(it?.id?.videoId || ''))
          .map(it => {
            const vid = it.id.videoId
            const sn = it.snippet || {}
            const extra = durMap.get(vid)
            return {
              externalId: vid,
              source: 'youtube_cc',
              playableImmediately: false,
              title: String(sn.title || '').trim(),
              director: String(sn.channelTitle || 'Créateur CC-BY').trim(),
              year: parseYear(sn.publishedAt),
              duration_min: extra?.duration_min || 12,
              synopsis: String(extra?.fullDesc || sn.description || '').trim().slice(0, 1200),
              poster_url: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
              backdrop_url: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
              licenseLabel: 'Creative Commons CC-BY'
            }
          })
      }
    }

    // Recherche publique YouTube filtrée officiellement Creative Commons (sp=EgIwAQ%3D%3D)
    const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(qTerm)}&sp=EgIwAQ%253D%253D&hl=fr`
    const res = await fetchWithTimeout(searchUrl, { headers: YT_HEADERS }, 8000)
    if (!res.ok) throw new Error('Recherche temporairement indisponible.')
    const html = await res.text()
    const data = extractJsonVar(html, 'ytInitialData')
    const renderers = walkRenderers(data, 'videoRenderer', [], 18)

    return renderers
      .filter(v => /^[A-Za-z0-9_-]{11}$/.test(String(v.videoId || '')))
      .map(v => {
        const vid = String(v.videoId)
        const title = readRunsText(v.title).trim()
        const director = readRunsText(v.ownerText || v.longBylineText).trim() || 'Créateur CC-BY'
        const durMin = parseDurationTextToMin(readRunsText(v.lengthText)) || 12
        const snippetRuns = v.detailedMetadataSnippets?.[0]?.snippetText
        const desc = readRunsText(snippetRuns || v.descriptionSnippet).trim()
        return {
          externalId: vid,
          source: 'youtube_cc',
          playableImmediately: false,
          title,
          director,
          year: new Date().getFullYear(),
          duration_min: durMin,
          synopsis: desc.slice(0, 1200) || `Œuvre sous licence Creative Commons CC-BY par ${director}.`,
          poster_url: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
          backdrop_url: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
          licenseLabel: 'Creative Commons CC-BY'
        }
      })
  }

  // Source par défaut : Archive.org (œuvres libres de droits avec flux vidéo MP4 direct)
  const baseExclude = 'AND NOT collection:(opensource_movies_spam OR speed_demos_archive OR gamevideos OR twitch OR television_archive_news OR audio_sermons OR audio_religion OR spiritualityandreligion) AND NOT (nude OR erotic OR porn OR xxx OR sex OR speedrun OR gameplay OR longplay OR walkthrough OR y2mate OR y-2-mate)'
  const presetQueries = {
    africa: '(subject:(africa OR african OR mali OR senegal OR burkina OR nigeria OR congo) OR title:(africa OR african OR mali OR senegal OR bamako)) AND (collection:(feature_films OR short_films OR documentary OR prelinger OR animationandcartoons OR opensource_movies) OR licenseurl:*creativecommons*)',
    docs: '(collection:documentary OR subject:(documentary AND (africa OR history OR culture OR music)))',
    shorts: '(collection:(short_films OR animationandcartoons OR more_animation)) AND licenseurl:*creativecommons*',
    classics: 'collection:feature_films'
  }

  let lucene = `mediatype:movies ${baseExclude}`
  if (cleanQuery) {
    const terms = cleanQuery.split(/\s+/).filter(Boolean).slice(0, 6).map(t => `"${t}"`).join(' AND ')
    lucene += ` AND (${terms})`
  } else {
    lucene += ` AND ${presetQueries[safePreset]}`
  }

  const iaUrl = new URL('https://archive.org/advancedsearch.php')
  iaUrl.searchParams.set('q', lucene)
  iaUrl.searchParams.append('fl[]', 'identifier')
  iaUrl.searchParams.append('fl[]', 'title')
  iaUrl.searchParams.append('fl[]', 'creator')
  iaUrl.searchParams.append('fl[]', 'year')
  iaUrl.searchParams.append('fl[]', 'description')
  iaUrl.searchParams.append('fl[]', 'licenseurl')
  iaUrl.searchParams.append('fl[]', 'runtime')
  iaUrl.searchParams.set('sort[]', 'downloads desc')
  iaUrl.searchParams.set('rows', '18')
  iaUrl.searchParams.set('page', '1')
  iaUrl.searchParams.set('output', 'json')

  const res = await fetchWithTimeout(iaUrl.toString(), {}, 8000)
  if (!res.ok) throw new Error('Le catalogue libre est momentanément indisponible.')
  const json = await res.json()
  const docs = Array.isArray(json?.response?.docs) ? json.response.docs : []

  return docs
    .filter(d => /^[A-Za-z0-9._-]{2,120}$/.test(String(d?.identifier || '')))
    .map(d => {
      const id = String(d.identifier)
      const title = cleanText(d.title) || id
      const creator = cleanText(d.creator) || 'Domaine public / Libre'
      const desc = stripHtml(Array.isArray(d.description) ? d.description.join('\n') : d.description)
      const durMin = parseDurationTextToMin(d.runtime) || 25
      return {
        externalId: id,
        source: 'archive',
        playableImmediately: true,
        title: title.slice(0, 160),
        director: creator.slice(0, 120),
        year: parseYear(d.year),
        duration_min: durMin,
        synopsis: desc.slice(0, 1200) || `Film en licence libre (${formatLicenseBadge(d.licenseurl)}).`,
        poster_url: `https://archive.org/services/img/${encodeURIComponent(id)}`,
        backdrop_url: `https://archive.org/services/img/${encodeURIComponent(id)}`,
        licenseLabel: formatLicenseBadge(d.licenseurl)
      }
    })
}

export async function resolveInternetArchiveStream(identifier) {
  const id = String(identifier || '').trim()
  if (!/^[A-Za-z0-9._-]{2,120}$/.test(id)) {
    throw new Error('Identifiant d’archive invalide.')
  }

  const res = await fetchWithTimeout(`https://archive.org/metadata/${encodeURIComponent(id)}`, {}, 8000)
  if (!res.ok) {
    throw new Error('Impossible de lire les fichiers vidéo de cette œuvre.')
  }
  const meta = await res.json()
  const files = Array.isArray(meta?.files) ? meta.files : []

  const mp4Candidates = files.filter(f => {
    const name = String(f?.name || '')
    return /\.mp4$/i.test(name) && !name.startsWith('__')
  })

  if (!mp4Candidates.length) {
    return { streamUrl: null, sizeBytes: 0, duration_min: 0, metadata: meta?.metadata || {} }
  }

  // Préfère un MP4 natif (pas .ia.mp4 ni _512kb.mp4) de taille raisonnable pour le streaming web
  mp4Candidates.sort((a, b) => {
    const nameA = String(a.name || '').toLowerCase()
    const nameB = String(b.name || '').toLowerCase()
    const score = (n, sz) => {
      let s = 0
      if (!n.endsWith('.ia.mp4')) s += 30
      if (!n.includes('512kb')) s += 20
      const mb = Number(sz || 0) / (1024 * 1024)
      if (mb >= 5 && mb <= 1800) s += 15
      else if (mb > 1800) s -= 10
      return s
    }
    const diff = score(nameB, b.size) - score(nameA, a.size)
    if (diff !== 0) return diff
    return Number(b.size || 0) - Number(a.size || 0)
  })

  const chosen = mp4Candidates[0]
  const safePath = String(chosen.name).split('/').map(seg => encodeURIComponent(seg)).join('/')
  const streamUrl = `https://archive.org/download/${encodeURIComponent(id)}/${safePath}`
  const durationMin = parseDurationTextToMin(chosen.length) || 0

  return {
    streamUrl,
    sizeBytes: Math.max(0, Number(chosen.size) || 0),
    duration_min: durationMin,
    metadata: meta?.metadata || {}
  }
}

export async function mirrorExternalImageToSupabase(db, imageUrl, folder = 'imports') {
  const raw = String(imageUrl || '').trim()
  if (!raw) return ''

  let u
  try {
    u = new URL(raw)
  } catch {
    return ''
  }
  if (u.protocol !== 'https:') return ''

  // Affiche déjà hébergée sur Kora (importée à l'étape précédente) : on la conserve telle quelle
  try {
    const sbUrl = String(process.env.SUPABASE_URL || '').trim().replace(/\/$/, '')
    if (sbUrl && u.origin === new URL(sbUrl).origin && u.pathname.startsWith('/storage/v1/object/public/posters/')) {
      return raw
    }
  } catch { /* ignoré */ }

  if (!TRUSTED_IMAGE_HOST_RE.test(u.hostname)) {
    return ''
  }

  try {
    const imgRes = await fetchWithTimeout(u.toString(), { headers: YT_HEADERS }, 5000)
    if (!imgRes.ok) return raw
    const ct = String(imgRes.headers.get('content-type') || '').toLowerCase().split(';')[0].trim()
    if (!ct.startsWith('image/')) return raw

    const buf = Buffer.from(await imgRes.arrayBuffer())
    if (!buf.byteLength || buf.byteLength > 5 * 1024 * 1024) return raw

    const ext = ct.includes('png') ? 'png' : ct.includes('webp') ? 'webp' : 'jpg'
    const cleanFolder = String(folder || 'imports').replace(/[^a-zA-Z0-9/_-]/g, '').replace(/^\/+|\/+$/g, '') || 'imports'
    const objectPath = `${cleanFolder}/cover-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`

    const { error } = await db.storage.from('posters').upload(objectPath, buf, {
      contentType: ct,
      upsert: true
    })
    if (error) return raw
    const pub = db.storage.from('posters').getPublicUrl(objectPath)?.data?.publicUrl
    return pub || raw
  } catch {
    return raw
  }
}

/* ============================================================================
   DÉCODEUR BENCODE (.TORRENT) & EXTRACTION DE MÉTADONNÉES EN LIGNE
   ============================================================================ */
function decodeBencodeNode(buf, pos = 0) {
  const byte = buf[pos]
  if (byte === 0x69) { // 'i' -> integer
    const end = buf.indexOf(0x65, pos + 1)
    if (end < 0) throw new Error('Entier Bencode invalide.')
    const num = Number(buf.subarray(pos + 1, end).toString('ascii'))
    return { value: num, next: end + 1 }
  }
  if (byte === 0x6c) { // 'l' -> list
    const list = []
    let cur = pos + 1
    while (cur < buf.length && buf[cur] !== 0x65) {
      const item = decodeBencodeNode(buf, cur)
      list.push(item.value)
      cur = item.next
    }
    return { value: list, next: cur + 1 }
  }
  if (byte === 0x64) { // 'd' -> dict
    const dict = {}
    let cur = pos + 1
    let infoRange = null
    while (cur < buf.length && buf[cur] !== 0x65) {
      const kNode = decodeBencodeNode(buf, cur)
      const key = Buffer.isBuffer(kNode.value) ? kNode.value.toString('utf8') : String(kNode.value)
      const valStart = kNode.next
      const vNode = decodeBencodeNode(buf, valStart)
      dict[key] = vNode.value
      if (key === 'info') {
        infoRange = [valStart, vNode.next]
      }
      cur = vNode.next
    }
    if (infoRange) dict.__infoRange = infoRange
    return { value: dict, next: cur + 1 }
  }
  if (byte >= 0x30 && byte <= 0x39) { // '<len>:<bytes>'
    const colon = buf.indexOf(0x3a, pos)
    if (colon < 0) throw new Error('Chaîne Bencode invalide.')
    const len = Number(buf.subarray(pos, colon).toString('ascii'))
    if (!Number.isFinite(len) || len < 0 || colon + 1 + len > buf.length) {
      throw new Error('Longueur Bencode hors limites.')
    }
    const slice = buf.subarray(colon + 1, colon + 1 + len)
    return { value: slice, next: colon + 1 + len }
  }
  throw new Error('Fichier .torrent non valide.')
}

const b2s = v => (Buffer.isBuffer(v) ? v.toString('utf8') : typeof v === 'string' ? v : '')

export function cleanReleaseName(rawName) {
  const base = String(rawName || '')
    .replace(/\.(mp4|mkv|webm|mov|avi|m4v|torrent)$/i, '')
    .replace(/[._]+/g, ' ')
    .trim()

  const yearMatch = base.match(/\b(19\d{2}|20\d{2})\b/)
  const year = yearMatch ? Number(yearMatch[1]) : null
  const isSeriesHint = /\b(S\d{1,2}(?:E\d{1,3})?|Saison\s*\d+|Season\s*\d+|Complete|Integrale|Intégrale)\b/i.test(base)

  let cleaned = base
    .replace(/\[[^\]]*\]|\([^)]*(?:1080|720|2160|480|x264|x265|hevc|bluray|web|dvd|rip|multi|vostfr|french|truefrench)[^)]*\)/gi, ' ')
    .replace(/\b(S\d{1,2}(?:E\d{1,3})?(?:-E?\d{1,3})?|Saison\s*\d+|Season\s*\d+)\b.*$/i, ' ')
    .replace(/\b(19\d{2}|20\d{2})\b.*$/, ' ')
    .replace(/\b(2160p|1080p|720p|480p|4K|UHD|HDR|BluRay|BRRip|BDRip|WEBRip|WEB-DL|WEBDL|HDTV|DVDRip|x264|x265|H264|H265|HEVC|AAC|AC3|DTS|MULTI|FRENCH|TRUEFRENCH|VOSTFR|SUBFRENCH|COMPLETE|INTEGRALE|PROPER|REPACK)\b.*$/i, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleaned) {
    cleaned = base.split(/\s+/).slice(0, 5).join(' ').trim() || 'Œuvre importée'
  }
  return {
    cleanTitle: cleaned.slice(0, 140),
    year: year || new Date().getFullYear(),
    isSeriesHint
  }
}

const VIDEO_FILE_RX = /\.(mp4|webm|mov|m4v|mkv)$/i

export function parseTorrentBuffer(rawBuffer) {
  const buf = Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer)
  if (buf.length < 20 || buf.length > 8 * 1024 * 1024) {
    throw new Error('La taille du fichier .torrent est invalide (max 8 Mo).')
  }

  const root = decodeBencodeNode(buf, 0).value
  const info = root?.info
  if (!info || typeof info !== 'object') {
    throw new Error('Ce fichier .torrent ne contient pas de section info valide.')
  }

  const infoHash = Array.isArray(root.__infoRange)
    ? crypto.createHash('sha1').update(buf.subarray(root.__infoRange[0], root.__infoRange[1])).digest('hex')
    : ''

  const rawName = b2s(info['name.utf-8'] || info.name) || 'Torrent'
  const comment = b2s(root['comment.utf-8'] || root.comment)

  // Extraction des WebSeeds HTTPS (BEP-19 url-list / httpseeds — ex. Archive.org & Creative Commons)
  const rawSeeds = []
  const urlList = root['url-list']
  if (Array.isArray(urlList)) urlList.forEach(u => rawSeeds.push(b2s(u)))
  else if (urlList) rawSeeds.push(b2s(urlList))
  if (Array.isArray(root.httpseeds)) root.httpseeds.forEach(u => rawSeeds.push(b2s(u)))
  const httpsSeeds = rawSeeds
    .map(s => s.trim())
    .filter(s => /^https:\/\//i.test(s))

  // Extraction de la liste des fichiers vidéo
  const allFiles = []
  if (Array.isArray(info.files)) {
    for (const f of info.files) {
      const parts = Array.isArray(f['path.utf-8'] || f.path)
        ? (f['path.utf-8'] || f.path).map(b2s).filter(Boolean)
        : []
      const relPath = parts.join('/')
      const fileName = parts[parts.length - 1] || ''
      allFiles.push({
        relPath,
        fileName,
        sizeBytes: Math.max(0, Number(f.length) || 0)
      })
    }
  } else {
    allFiles.push({
      relPath: rawName,
      fileName: rawName,
      sizeBytes: Math.max(0, Number(info.length) || 0)
    })
  }

  const videoFiles = allFiles
    .filter(f => VIDEO_FILE_RX.test(f.fileName) && !/\b(sample|trailer|extrait)\b/i.test(f.fileName))
    .sort((a, b) => a.relPath.localeCompare(b.relPath, undefined, { numeric: true, sensitivity: 'base' }))

  const targetFiles = videoFiles.length ? videoFiles : allFiles.filter(f => VIDEO_FILE_RX.test(f.fileName))
  const parsedRelease = cleanReleaseName(rawName)
  const isSeries = parsedRelease.isSeriesHint || targetFiles.length > 1

  const resolveWebSeedForFile = (relPath, singleFileMode) => {
    for (const seed of httpsSeeds) {
      if (/\.(mp4|webm|mov)(\?|$)/i.test(seed)) return seed
      if (singleFileMode) {
        return seed.endsWith('/')
          ? `${seed}${encodeURIComponent(rawName)}`
          : seed
      }
      const base = seed.replace(/\/+$/, '')
      const encodedRel = relPath.split('/').map(encodeURIComponent).join('/')
      return `${base}/${encodeURIComponent(rawName)}/${encodedRel}`
    }
    return ''
  }

  const episodes = isSeries
    ? targetFiles.slice(0, 80).map(( vf, idx) => {
        const meta = cleanEpisodeMeta(vf.fileName.replace(/\.[a-z0-9]+$/i, '').replace(/[._]+/g, ' '), parsedRelease.cleanTitle, idx + 1)
        const seedUrl = resolveWebSeedForFile(vf.relPath, false)
        return {
          season: meta.season,
          number: meta.number,
          title: `Épisode ${meta.number}`,
          fileName: vf.fileName,
          sizeBytes: vf.sizeBytes,
          duration_min: 42,
          webSeedUrl: /\.mp4(\?|$)/i.test(seedUrl) ? seedUrl : ''
        }
      })
    : []

  const mainWebSeed = !isSeries && targetFiles[0]
    ? resolveWebSeedForFile(targetFiles[0].relPath, !Array.isArray(info.files))
    : ''

  const totalBytes = targetFiles.reduce((sum, f) => sum + (f.sizeBytes || 0), 0)

  return {
    infoHash,
    rawName,
    cleanTitle: parsedRelease.cleanTitle,
    year: parsedRelease.year,
    inferredType: isSeries ? 'series' : 'film',
    totalBytes,
    videoFilesCount: targetFiles.length,
    videoFiles: targetFiles.slice(0, 80),
    mainWebSeedUrl: /\.mp4(\?|$)/i.test(mainWebSeed) ? mainWebSeed : '',
    hasPlayableWebSeeds: Boolean(
      (/\.mp4(\?|$)/i.test(mainWebSeed)) || episodes.some(e => Boolean(e.webSeedUrl))
    ),
    comment: comment.slice(0, 300),
    episodes
  }
}

const GENRE_MAP_FR = {
  drama: 'Drame',
  drame: 'Drame',
  comedy: 'Comédie',
  'comédie': 'Comédie',
  romance: 'Romance',
  action: 'Action',
  adventure: 'Action',
  thriller: 'Action',
  documentary: 'Documentaire',
  documentaire: 'Documentaire',
  animation: 'Animation',
  kids: 'Jeunesse',
  family: 'Jeunesse',
  history: 'Histoire',
  music: 'Musique'
}

function normalizeGenresFr(rawGenres) {
  const out = new Set()
  for (const g of rawGenres || []) {
    const k = String(g || '').trim().toLowerCase()
    if (GENRE_MAP_FR[k]) out.add(GENRE_MAP_FR[k])
    else if (/drame|drama/i.test(k)) out.add('Drame')
    else if (/com[ée]d/i.test(k)) out.add('Comédie')
    else if (/doc/i.test(k)) out.add('Documentaire')
    else if (/action|policier|crime/i.test(k)) out.add('Action')
    else if (/anim/i.test(k)) out.add('Animation')
    else if (/hist/i.test(k)) out.add('Histoire')
    else if (/roman/i.test(k)) out.add('Romance')
  }
  if (!out.size) out.add('Drame')
  return Array.from(out).slice(0, 4)
}

export async function searchOnlineMetadata(rawQuery, typeHint = 'auto') {
  const q = String(rawQuery || '').trim().slice(0, 120)
  if (!q) throw new Error('Saisissez un titre pour rechercher l’affiche et le synopsis.')

  const candidates = []
  const posterSet = new Map()

  const addPoster = (url, label, source) => {
    if (!url || !/^https:\/\//i.test(url)) return
    try {
      const u = new URL(url)
      if (!TRUSTED_IMAGE_HOST_RE.test(u.hostname)) return
      if (!posterSet.has(url)) posterSet.set(url, { url, label, source })
    } catch { /* ignoré */ }
  }

  // 1. Apple / iTunes Movies & TV Search FR (affiches officielles 1000x1500 + synopsis français)
  const appleTask = (async () => {
    const entity = typeHint === 'series' ? 'tvSeason' : typeHint === 'film' ? 'movie' : 'movie,tvSeason'
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&country=FR&lang=fr_fr&entity=${entity}&limit=6`
    const r = await fetchWithTimeout(url, {}, 6000)
    if (!r.ok) return
    const j = await r.json()
    for (const item of j.results || []) {
      const isTv = item.wrapperType === 'collection' || item.kind === 'tv-episode'
      const rawArt = String(item.artworkUrl100 || '')
      const hiResPoster = rawArt ? rawArt.replace(/\/\d+x\d+bb\./, '/1000x1500bb.') : ''
      const hiResWide = rawArt ? rawArt.replace(/\/\d+x\d+bb\./, '/1200x675bb.') : ''
      const title = cleanText(item.trackName || item.collectionName || q)
      const syn = cleanText(item.longDescription || item.shortDescription || item.collectionName || '')
      const year = item.releaseDate ? parseYear(item.releaseDate) : new Date().getFullYear()
      const durMin = item.trackTimeMillis ? Math.max(1, Math.round(item.trackTimeMillis / 60000)) : (isTv ? 45 : 95)
      if (hiResPoster) addPoster(hiResPoster, `${title} (${year})`, 'Catalogue Cinéma')
      candidates.push({
        source: 'apple_fr',
        title,
        type: isTv ? 'series' : 'film',
        year,
        duration_min: durMin,
        director: cleanText(item.artistName || ''),
        cast: '',
        genres: normalizeGenresFr([item.primaryGenreName]),
        synopsis_long: syn,
        synopsis_short: makeShortSynopsis(syn, title),
        poster_url: hiResPoster,
        backdrop_url: hiResWide || hiResPoster,
        episodes: []
      })
    }
  })()

  // 2. TVMaze Search (séries, affiches verticales haute résolution & liste des épisodes)
  const tvmazeTask = (async () => {
    const url = `https://api.tvmaze.com/search/shows?q=${encodeURIComponent(q)}`
    const r = await fetchWithTimeout(url, {}, 6000)
    if (!r.ok) return
    const arr = await r.json()
    for (const entry of (arr || []).slice(0, 4)) {
      const show = entry?.show
      if (!show) continue
      const poster = String(show.image?.original || show.image?.medium || '').replace(/^http:/i, 'https:')
      const syn = stripHtml(show.summary || '')
      const year = show.premiered ? parseYear(show.premiered) : new Date().getFullYear()
      if (poster) addPoster(poster, `${show.name} (${year})`, 'Séries TV')

      let epMeta = []
      if (candidates.length === 0 || typeHint === 'series') {
        try {
          const epRes = await fetchWithTimeout(`https://api.tvmaze.com/shows/${show.id}/episodes`, {}, 4500)
          if (epRes.ok) {
            const epJson = await epRes.json()
            epMeta = (epJson || []).slice(0, 60).map(e => ({
              season: Number(e.season) || 1,
              number: Number(e.number) || 1,
              title: cleanText(e.name || `Épisode ${e.number || 1}`),
              synopsis: stripHtml(e.summary || '').slice(0, 800),
              duration_min: Number(e.runtime) || Number(show.runtime) || 42
            }))
          }
        } catch { /* ignoré */ }
      }

      candidates.push({
        source: 'tvmaze',
        title: cleanText(show.name || q),
        type: 'series',
        year,
        duration_min: Number(show.runtime || show.averageRuntime) || 45,
        director: cleanText(show.network?.name || show.webChannel?.name || ''),
        cast: '',
        genres: normalizeGenresFr(show.genres || []),
        synopsis_long: syn,
        synopsis_short: makeShortSynopsis(syn, show.name),
        poster_url: poster,
        backdrop_url: poster,
        episodes: epMeta
      })
    }
  })()

  // 3. Wikipédia FR (très riche sur le cinéma malien, africain et francophone)
  const wikiTask = (async () => {
    const searchQuery = `${q} film OR série`
    const url = `https://fr.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(searchQuery)}&gsrlimit=4&prop=extracts|pageimages&exintro=1&explaintext=1&piprop=original&format=json`
    const r = await fetchWithTimeout(url, { headers: { 'User-Agent': 'KoraCinema/1.0 (https://kora-five-xi.vercel.app)' } }, 6000)
    if (!r.ok) return
    const j = await r.json()
    const pages = Object.values(j?.query?.pages || {})
    for (const p of pages) {
      const extract = cleanText(p.extract || '')
      if (!extract || extract.length < 40) continue
      const cleanT = String(p.title || q).replace(/\s*\((?:film|série|téléfilm)[^)]*\)/i, '').trim()
      const img = String(p.original?.source || '').replace(/^http:/i, 'https:')
      const year = parseYear(extract)
      if (img && /\.(jpe?g|png|webp)$/i.test(img)) {
        addPoster(img, `${cleanT} (Encyclopédie)`, 'Encyclopédie Cinéma')
      }
      candidates.push({
        source: 'wiki_fr',
        title: cleanT,
        type: /s[ée]rie\s+t[ée]l[ée]vis[ée]e|feuilleton/i.test(extract) ? 'series' : 'film',
        year,
        duration_min: 90,
        director: ((extract.match(/r[ée]alis[ée]\s+par\s+([A-ZÀ-Ÿ][a-zà-ÿ'-]+(?:\s+[A-ZÀ-Ÿ][a-zà-ÿ'-]+){0,3})/) || [])[1]) || '',
        cast: '',
        genres: normalizeGenresFr(
          /documentaire/i.test(extract) ? ['Documentaire'] : /com[ée]die/i.test(extract) ? ['Comédie'] : ['Drame']
        ),
        synopsis_long: extract.slice(0, 2800),
        synopsis_short: makeShortSynopsis(extract, cleanT),
        poster_url: img && /\.(jpe?g|png|webp)$/i.test(img) ? img : '',
        backdrop_url: '',
        episodes: []
      })
    }
  })()

  await Promise.allSettled([appleTask, tvmazeTask, wikiTask])

  // Tri intelligent : privilégier les résultats ayant à la fois une affiche haute résolution et un synopsis
  candidates.sort((a, b) => {
    const score = x =>
      (x.poster_url ? 40 : 0) +
      (x.synopsis_long?.length > 80 ? 30 : 0) +
      (typeHint !== 'auto' && x.type === typeHint ? 25 : 0) +
      (x.title.toLowerCase() === q.toLowerCase() ? 20 : 0)
    return score(b) - score(a)
  })

  const posters = Array.from(posterSet.values()).slice(0, 12)
  const best = candidates[0] || {
    source: 'fallback',
    title: q,
    type: typeHint === 'series' ? 'series' : 'film',
    year: new Date().getFullYear(),
    duration_min: typeHint === 'series' ? 42 : 90,
    director: '',
    cast: '',
    genres: ['Drame'],
    synopsis_long: '',
    synopsis_short: '',
    poster_url: posters[0]?.url || '',
    backdrop_url: '',
    episodes: []
  }

  if (!best.poster_url && posters[0]?.url) {
    best.poster_url = posters[0].url
  }

  return {
    best,
    candidates: candidates.slice(0, 8),
    posters
  }
}
