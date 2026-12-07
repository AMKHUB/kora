// Décodeur Bencode léger côté navigateur pour extraire instantanément le titre,
// l'année, la liste des épisodes/fichiers vidéo et les flux WebSeeds d'un fichier .torrent.

export type ParsedTorrentEpisode = {
  season: number
  number: number
  title: string
  fileName: string
  sizeBytes: number
  duration_min: number
  webSeedUrl: string
}

export type ParsedTorrentInfo = {
  rawName: string
  cleanTitle: string
  year: number
  inferredType: 'series' | 'film'
  totalBytes: number
  videoFilesCount: number
  videoFiles: { relPath: string; fileName: string; sizeBytes: number }[]
  mainWebSeedUrl: string
  hasPlayableWebSeeds: boolean
  episodes: ParsedTorrentEpisode[]
}

const td = new TextDecoder('utf-8', { fatal: false })

function b2s(val: unknown): string {
  if (val instanceof Uint8Array) return td.decode(val)
  return typeof val === 'string' ? val : ''
}

function decodeNode(bytes: Uint8Array, pos = 0): { value: any; next: number } {
  const b = bytes[pos]
  if (b === 0x69) { // 'i'
    let end = pos + 1
    while (end < bytes.length && bytes[end] !== 0x65) end++
    const numStr = td.decode(bytes.subarray(pos + 1, end))
    return { value: Number(numStr), next: end + 1 }
  }
  if (b === 0x6c) { // 'l'
    const arr: any[] = []
    let cur = pos + 1
    while (cur < bytes.length && bytes[cur] !== 0x65) {
      const item = decodeNode(bytes, cur)
      arr.push(item.value)
      cur = item.next
    }
    return { value: arr, next: cur + 1 }
  }
  if (b === 0x64) { // 'd'
    const dict: Record<string, any> = {}
    let cur = pos + 1
    while (cur < bytes.length && bytes[cur] !== 0x65) {
      const k = decodeNode(bytes, cur)
      const v = decodeNode(bytes, k.next)
      dict[b2s(k.value)] = v.value
      cur = v.next
    }
    return { value: dict, next: cur + 1 }
  }
  if (b >= 0x30 && b <= 0x39) {
    let colon = pos
    while (colon < bytes.length && bytes[colon] !== 0x3a) colon++
    const len = Number(td.decode(bytes.subarray(pos, colon)))
    if (!Number.isFinite(len) || len < 0 || colon + 1 + len > bytes.length) {
      throw new Error('Fichier .torrent corrompu.')
    }
    return { value: bytes.subarray(colon + 1, colon + 1 + len), next: colon + 1 + len }
  }
  throw new Error('Format .torrent non reconnu.')
}

function cleanReleaseName(raw: string): { cleanTitle: string; year: number; isSeriesHint: boolean } {
  const base = String(raw || '')
    .replace(/\.(mp4|mkv|webm|mov|avi|m4v|torrent)$/i, '')
    .replace(/[._]+/g, ' ')
    .trim()

  const ym = base.match(/\b(19\d{2}|20\d{2})\b/)
  const year = ym ? Number(ym[1]) : new Date().getFullYear()
  const isSeriesHint = /\b(S\d{1,2}(?:E\d{1,3})?|Saison\s*\d+|Season\s*\d+|Complete|Integrale|Intégrale)\b/i.test(base)

  let cleaned = base
    .replace(/\[[^\]]*\]|\([^)]*(?:1080|720|2160|480|x264|x265|hevc|bluray|web|dvd|rip|multi|vostfr|french|truefrench)[^)]*\)/gi, ' ')
    .replace(/\b(S\d{1,2}(?:E\d{1,3})?(?:-E?\d{1,3})?|Saison\s*\d+|Season\s*\d+)\b.*$/i, ' ')
    .replace(/\b(19\d{2}|20\d{2})\b.*$/, ' ')
    .replace(/\b(2160p|1080p|720p|480p|4K|UHD|HDR|BluRay|BRRip|BDRip|WEBRip|WEB-DL|WEBDL|HDTV|DVDRip|x264|x265|H264|H265|HEVC|AAC|AC3|DTS|MULTI|FRENCH|TRUEFRENCH|VOSTFR|SUBFRENCH|COMPLETE|INTEGRALE|PROPER|REPACK)\b.*$/i, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleaned) cleaned = base.split(/\s+/).slice(0, 5).join(' ').trim() || 'Œuvre importée'
  return { cleanTitle: cleaned.slice(0, 140), year, isSeriesHint }
}

function extractEpNumbers(fileName: string, fallbackNum: number): { season: number; number: number } {
  const norm = fileName.replace(/\.[a-z0-9]+$/i, '').replace(/[._]+/g, ' ')
  const sxe = norm.match(/\bS0?(\d{1,2})\s*[xXeE]\s*0?(\d{1,3})\b/)
  if (sxe) return { season: Math.max(1, Number(sxe[1])), number: Math.max(1, Number(sxe[2])) }
  const ep = norm.match(/\b(?:[ÉE]pisode|Ep\.?)\s*0?(\d{1,3})\b/i)
  if (ep) return { season: 1, number: Math.max(1, Number(ep[1])) }
  return { season: 1, number: fallbackNum }
}

const VIDEO_RX = /\.(mp4|webm|mov|m4v|mkv)$/i

export async function parseTorrentFileClient(file: File): Promise<ParsedTorrentInfo> {
  if (file.size < 20 || file.size > 12 * 1024 * 1024) {
    throw new Error('Fichier .torrent invalide.')
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  const root = decodeNode(bytes, 0).value
  const info = root?.info
  if (!info || typeof info !== 'object') {
    throw new Error('Ce fichier .torrent ne contient aucune information de média.')
  }

  const rawName = b2s(info['name.utf-8'] || info.name) || file.name.replace(/\.torrent$/i, '')
  const rawSeeds: string[] = []
  const ul = root['url-list']
  if (Array.isArray(ul)) ul.forEach(u => rawSeeds.push(b2s(u)))
  else if (ul) rawSeeds.push(b2s(ul))
  if (Array.isArray(root.httpseeds)) root.httpseeds.forEach((u: any) => rawSeeds.push(b2s(u)))
  const httpsSeeds = rawSeeds.map(s => s.trim()).filter(s => /^https:\/\//i.test(s))

  const allFiles: { relPath: string; fileName: string; sizeBytes: number }[] = []
  if (Array.isArray(info.files)) {
    for (const f of info.files) {
      const pList = f['path.utf-8'] || f.path
      const parts = Array.isArray(pList) ? pList.map(b2s).filter(Boolean) : []
      const relPath = parts.join('/')
      const fileName = parts[parts.length - 1] || ''
      allFiles.push({ relPath, fileName, sizeBytes: Math.max(0, Number(f.length) || 0) })
    }
  } else {
    allFiles.push({ relPath: rawName, fileName: rawName, sizeBytes: Math.max(0, Number(info.length) || 0) })
  }

  const videos = allFiles
    .filter(f => VIDEO_RX.test(f.fileName) && !/\b(sample|trailer|extrait)\b/i.test(f.fileName))
    .sort((a, b) => a.relPath.localeCompare(b.relPath, undefined, { numeric: true, sensitivity: 'base' }))
  const targetFiles = videos.length ? videos : allFiles.filter(f => VIDEO_RX.test(f.fileName))

  const rel = cleanReleaseName(rawName)
  const isSeries = rel.isSeriesHint || targetFiles.length > 1

  const resolveSeed = (relPath: string, singleMode: boolean): string => {
    for (const seed of httpsSeeds) {
      if (/\.(mp4|webm|mov)(\?|$)/i.test(seed)) return seed
      if (singleMode) return seed.endsWith('/') ? `${seed}${encodeURIComponent(rawName)}` : seed
      const base = seed.replace(/\/+$/, '')
      const encRel = relPath.split('/').map(encodeURIComponent).join('/')
      return `${base}/${encodeURIComponent(rawName)}/${encRel}`
    }
    return ''
  }

  const episodes: ParsedTorrentEpisode[] = isSeries
    ? targetFiles.slice(0, 80).map((vf, idx) => {
        const ep = extractEpNumbers(vf.fileName, idx + 1)
        const sUrl = resolveSeed(vf.relPath, false)
        return {
          season: ep.season,
          number: ep.number,
          title: `Épisode ${ep.number}`,
          fileName: vf.fileName,
          sizeBytes: vf.sizeBytes,
          duration_min: 42,
          webSeedUrl: /\.mp4(\?|$)/i.test(sUrl) ? sUrl : ''
        }
      })
    : []

  const mainSeed = !isSeries && targetFiles[0]
    ? resolveSeed(targetFiles[0].relPath, !Array.isArray(info.files))
    : ''
  const mainWebSeedUrl = /\.mp4(\?|$)/i.test(mainSeed) ? mainSeed : ''
  const totalBytes = targetFiles.reduce((s, f) => s + (f.sizeBytes || 0), 0)

  return {
    rawName,
    cleanTitle: rel.cleanTitle,
    year: rel.year,
    inferredType: isSeries ? 'series' : 'film',
    totalBytes,
    videoFilesCount: targetFiles.length,
    videoFiles: targetFiles.slice(0, 80),
    mainWebSeedUrl,
    hasPlayableWebSeeds: Boolean(mainWebSeedUrl || episodes.some(e => Boolean(e.webSeedUrl))),
    episodes
  }
}
