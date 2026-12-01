import crypto from 'node:crypto'

// Module serveur dédié à l'Import Express YouTube et au Catalogue Libre de droits (CC-BY & Domaine public).
// Protégé contre SSRF : seuls les domaines officiels YouTube et Archive.org sont interrogés côté serveur.

const YT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8',
  Cookie: 'CONSENT=YES+cb.20240101-00-p0.fr+FX+999'
}

const TRUSTED_IMAGE_HOST_RE = /^(i\.ytimg\.com|img\.youtube\.com|([a-z0-9-]+\.)?archive\.org)$/i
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

  const sxe = title.match(/\bS0?(\d{1,2})\s*[xXeE]\s*0?(\d{1,3})\b/)
  const frSxE = title.match(/\bSaison\s*(\d{1,2})[^0-9]{1,12}[ÉE]pisode\s*(\d{1,3})\b/i)
  const epOnly = title.match(/\b(?:[ÉE]pisode|Ep\.?)\s*0?(\d{1,3})\b/i)
  const hashNum = title.match(/(?:^|\s)#0?(\d{1,3})\b/)

  if (sxe) {
    season = Math.max(1, Number(sxe[1]))
    number = Math.max(1, Number(sxe[2]))
  } else if (frSxE) {
    season = Math.max(1, Number(frSxE[1]))
    number = Math.max(1, Number(frSxE[2]))
  } else if (epOnly) {
    number = Math.max(1, Number(epOnly[1]))
  } else if (hashNum) {
    number = Math.max(1, Number(hashNum[1]))
  }

  if (seriesTitle) {
    const escapedSeries = seriesTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const leadRx = new RegExp(`^${escapedSeries}\\s*[-|:–—]+\\s*`, 'i')
    title = title.replace(leadRx, '').trim()
  }

  if (!title) title = `Épisode ${number}`
  return { season, number, title: title.slice(0, 120) }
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

    try {
      const htmlRes = await fetchWithTimeout(`https://www.youtube.com/watch?v=${encodeURIComponent(vid)}&hl=fr`, { headers: YT_HEADERS }, 8000)
      if (htmlRes.ok) {
        const html = await htmlRes.text()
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

      const renderers = walkRenderers(data, 'playlistVideoRenderer', [], 60)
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
    const episodes = collected.slice(0, 60).map((item, idx) => {
      const epMeta = cleanEpisodeMeta(item.rawTitle, cleanSeriesTitle, idx + 1)
      return {
        videoId: item.videoId,
        season: epMeta.season,
        number: epMeta.number,
        title: epMeta.title,
        synopsis: item.description.slice(0, 950),
        duration_min: item.duration_min || 20,
        thumbnail_url: item.thumbnail_url
      }
    })

    const thumbs = await bestYoutubeThumbs(episodes[0].videoId)
    const avgDur = Math.max(1, Math.round(episodes.reduce((s, e) => s + (e.duration_min || 20), 0) / episodes.length))
    const finalSynopsis = synopsisLong || collected[0].description || `Série créée par ${author || 'un créateur partenaire'} (${episodes.length} épisodes).`
    const year = parseYear(collected[0].published)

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
  if (u.protocol !== 'https:' || !TRUSTED_IMAGE_HOST_RE.test(u.hostname)) {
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
