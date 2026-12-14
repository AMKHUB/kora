// Utilitaire de tri et d'association automatique des fichiers vidéo aux épisodes d'une série.

export type MatchableEpisode = {
  idKey: string
  season: number
  number: number
  title: string
}

export type FileMatchReason = 'sxe' | 'ep_num' | 'title' | 'number' | 'order' | 'extra'

export type FileMatchAssignment = {
  file: File
  targetIdKey: string | null
  inferredSeason: number
  inferredNumber: number
  inferredTitle: string
  reason: FileMatchReason
}

const STOP_WORDS = new Set([
  'saison', 'episode', 'episodes', 'ep', 'partie', 'part', 'chapitre', 'chap',
  'vf', 'vostfr', 'hd', 'fhd', 'uhd', 'full', 'final', 'master', 'export',
  'video', 'film', 'serie', 'kora', 'le', 'la', 'les', 'de', 'du', 'des',
  'un', 'une', 'et', 'ou', 'en', 'au', 'aux', 'sur', 'avec', 'dans', 'pour'
])

const NOISE_TOKEN_RX = /\b(2160p|1440p|1080p|720p|480p|360p|4k|uhd|fhd|hd|h264|x264|h265|x265|hevc|aac|60fps|30fps|25fps|24fps|mp4|webm|mov|m4v|mkv|199\d|20[0-3]\d)\b/gi

function normalizeText(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function tokenizeWords(raw: string): string[] {
  return normalizeText(raw)
    .split(/\s+/)
    .filter(w => w.length >= 3 && !STOP_WORDS.has(w) && !/^\d+$/.test(w))
}

function parseVideoFilename(fileName: string) {
  const noExt = String(fileName || '').replace(/\.[^.]+$/, '')
  const spaced = noExt.replace(/[_.]+/g, ' ')
  const strippedNoise = spaced.replace(NOISE_TOKEN_RX, ' ')

  let explicitSeason: number | null = null
  let explicitEp: number | null = null

  // 1. Format explicite Saison + Épisode (S01E02, S01.E02, Saison 1 - Épisode -31, 1x02)
  const sxeMatch =
    spaced.match(/\bS(?:aison\s*)?0*(\d{1,2})\s*[-–—:|/xXeE ]*\s*(?:E(?:p(?:isode)?)?|Épisode)\s*[-–—:#N°\s]*0*(\d{1,3})\b/i)
    || spaced.match(/\b0*(\d{1,2})x0*(\d{1,3})\b/i)

  if (sxeMatch) {
    explicitSeason = Math.max(1, Math.min(99, Number(sxeMatch[1])))
    explicitEp = Math.max(1, Math.min(300, Number(sxeMatch[2])))
  } else {
    // 2. Marqueur Épisode explicite (Ep 3, Episode -31, Partie 2, #4)
    const epMatch = spaced.match(/(?:^|[\s\-[\](])(?:[eé]pisode|[eé]p|partie|part|pt|chapitre|chap|#)\s*[-–—:#N°\s]*0*(\d{1,3})(?=$|[\s\-\])])/i)
    if (epMatch) {
      explicitEp = Math.max(1, Math.min(300, Number(epMatch[1])))
    }
  }

  // 3. Numéro isolé en début ou fin de nom (ex. "02 - La fuite", "serie_12") après retrait des résolutions/années
  let looseNum: number | null = null
  if (explicitEp === null) {
    const cleaned = strippedNoise.replace(/[-]+/g, ' ').trim()
    const leadMatch = cleaned.match(/^0*(\d{1,3})(?=\s|$)/)
    const trailMatch = cleaned.match(/(?:^|\s)0*(\d{1,3})$/)
    const rawNum = leadMatch ? Number(leadMatch[1]) : (trailMatch ? Number(trailMatch[1]) : NaN)
    if (Number.isInteger(rawNum) && rawNum >= 1 && rawNum <= 300) {
      looseNum = rawNum
    }
  }

  // Titre lisible nettoyé si un nouvel épisode doit être créé
  const humanTitle = strippedNoise
    .replace(/\bS\d{1,2}\s*E\d{1,3}\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  return {
    explicitSeason,
    explicitEp,
    looseNum,
    tokens: tokenizeWords(strippedNoise),
    humanTitle: humanTitle.slice(0, 120)
  }
}

export function isVideoFile(file: File): boolean {
  return (file.type && file.type.startsWith('video/')) || /\.(mp4|webm|mov|m4v|mkv)$/i.test(file.name)
}

export function matchFilesToEpisodes(
  filesInput: FileList | File[],
  episodes: MatchableEpisode[],
  options?: { allowCreateExtra?: boolean }
): FileMatchAssignment[] {
  const collator = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' })
  const files = Array.from(filesInput || [])
    .filter(isVideoFile)
    .sort((a, b) => collator.compare(a.name, b.name))

  if (!files.length) return []

  const parsedFiles = files.map(file => ({ file, meta: parseVideoFilename(file.name) }))
  const sortedEps = [...episodes].sort((a, b) => (a.season - b.season) || (a.number - b.number))
  const usedEps = new Set<string>()
  const assignedByFileIdx = new Map<number, FileMatchAssignment>()

  const pickEpisode = (fileIdx: number, ep: MatchableEpisode, reason: FileMatchReason) => {
    usedEps.add(ep.idKey)
    assignedByFileIdx.set(fileIdx, {
      file: parsedFiles[fileIdx].file,
      targetIdKey: ep.idKey,
      inferredSeason: ep.season,
      inferredNumber: ep.number,
      inferredTitle: ep.title,
      reason
    })
  }

  // Extraire aussi le vrai numéro mentionné dans le titre de l'épisode (ex. "SAISON 1 - EPISODE -31" même si ep.number valait 3)
  const enrichedEps = sortedEps.map(ep => {
    const titleMeta = parseVideoFilename(ep.title)
    return {
      ep,
      effectiveSeason: titleMeta.explicitSeason ?? ep.season,
      effectiveEp: titleMeta.explicitEp ?? ep.number
    }
  })

  // Passe 1 : correspondance exacte Saison + Épisode (S01E03)
  parsedFiles.forEach((pf, idx) => {
    if (pf.meta.explicitSeason === null || pf.meta.explicitEp === null) return
    const hit =
      enrichedEps.find(x => !usedEps.has(x.ep.idKey) && x.effectiveSeason === pf.meta.explicitSeason && x.effectiveEp === pf.meta.explicitEp)
      || enrichedEps.find(x => !usedEps.has(x.ep.idKey) && x.ep.season === pf.meta.explicitSeason && x.ep.number === pf.meta.explicitEp)
    if (hit) pickEpisode(idx, hit.ep, 'sxe')
  })

  // Passe 2 : numéro d'épisode explicite (Ep 3, Episode 03, #3)
  parsedFiles.forEach((pf, idx) => {
    if (assignedByFileIdx.has(idx) || pf.meta.explicitEp === null) return
    const hit =
      enrichedEps.find(x => !usedEps.has(x.ep.idKey) && x.effectiveEp === pf.meta.explicitEp)
      || enrichedEps.find(x => !usedEps.has(x.ep.idKey) && x.ep.number === pf.meta.explicitEp)
    if (hit) pickEpisode(idx, hit.ep, 'ep_num')
  })

  // Passe 3 : similarité sur les mots distinctifs du titre — uniquement si le fichier N'A PAS un numéro d'épisode explicite contradictoire !
  if (sortedEps.length > 0) {
    const epTokenSets = sortedEps.map(ep => ({ ep, rawTokens: tokenizeWords(ep.title) }))
    const docFreq = new Map<string, number>()
    for (const item of epTokenSets) {
      for (const tok of new Set(item.rawTokens)) {
        docFreq.set(tok, (docFreq.get(tok) || 0) + 1)
      }
    }
    const commonCutoff = sortedEps.length >= 3 ? Math.ceil(sortedEps.length * 0.6) : sortedEps.length + 1
    const epDistinct = epTokenSets.map(item => ({
      ep: item.ep,
      tokens: item.rawTokens.filter(t => (docFreq.get(t) || 0) < commonCutoff)
    }))

    const candidates: { fileIdx: number; ep: MatchableEpisode; score: number }[] = []
    parsedFiles.forEach((pf, idx) => {
      if (assignedByFileIdx.has(idx) || pf.meta.explicitEp !== null || !pf.meta.tokens.length) return
      const fSet = new Set(pf.meta.tokens)
      for (const item of epDistinct) {
        if (usedEps.has(item.ep.idKey) || !item.tokens.length) continue
        const eSet = new Set(item.tokens)
        let overlap = 0
        for (const t of fSet) {
          if (eSet.has(t)) overlap++
        }
        if (overlap === 0) continue
        const score = overlap / Math.min(fSet.size, eSet.size)
        if (score >= 0.5) {
          candidates.push({ fileIdx: idx, ep: item.ep, score })
        }
      }
    })
    candidates.sort((a, b) => b.score - a.score || (a.ep.season - b.ep.season) || (a.ep.number - b.ep.number))
    for (const cand of candidates) {
      if (assignedByFileIdx.has(cand.fileIdx) || usedEps.has(cand.ep.idKey)) continue
      pickEpisode(cand.fileIdx, cand.ep, 'title')
    }
  }

  // Passe 4 : numéro libre en début/fin de fichier ("02 - Suite.mp4")
  parsedFiles.forEach((pf, idx) => {
    if (assignedByFileIdx.has(idx) || pf.meta.explicitEp !== null || pf.meta.looseNum === null) return
    const target = sortedEps.find(ep => !usedEps.has(ep.idKey) && ep.number === pf.meta.looseNum)
    if (target) pickEpisode(idx, target, 'number')
  })

  // Passe 5 : association séquentielle par ordre naturel — uniquement pour les fichiers SANS numéro d'épisode explicite
  // (évite d'associer "EPISODE 3.mp4" à "EPISODE 31" quand l'épisode 3 n'était pas dans la liste !)
  parsedFiles.forEach((pf, idx) => {
    if (assignedByFileIdx.has(idx) || pf.meta.explicitEp !== null) return
    const nextEp = sortedEps.find(ep => !usedEps.has(ep.idKey))
    if (nextEp) pickEpisode(idx, nextEp, 'order')
  })

  // Passe 6 : fichiers supplémentaires au-delà du nombre d'épisodes existants
  const maxSeason = sortedEps.length ? sortedEps[sortedEps.length - 1].season : 1
  let nextNumInMaxSeason = sortedEps
    .filter(e => e.season === maxSeason)
    .reduce((m, e) => Math.max(m, e.number), 0)

  parsedFiles.forEach((pf, idx) => {
    if (assignedByFileIdx.has(idx)) return
    const s = pf.meta.explicitSeason || maxSeason
    const candidateNum = pf.meta.explicitEp ?? pf.meta.looseNum
    nextNumInMaxSeason += 1
    const n = candidateNum && s === maxSeason ? candidateNum : nextNumInMaxSeason
    if (s === maxSeason && candidateNum && candidateNum > nextNumInMaxSeason) {
      nextNumInMaxSeason = candidateNum
    }
    const inferredTitle = pf.meta.humanTitle || `Épisode ${n}`
    assignedByFileIdx.set(idx, {
      file: pf.file,
      targetIdKey: null,
      inferredSeason: s,
      inferredNumber: n,
      inferredTitle: options?.allowCreateExtra ? inferredTitle : `Fichier excédentaire (${pf.file.name})`,
      reason: 'extra'
    })
  })

  return parsedFiles.map((_, idx) => assignedByFileIdx.get(idx)!)
}

export function probeVideoDurationMin(file: File): Promise<number | null> {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return Promise.resolve(null)
  return new Promise(resolve => {
    const v = document.createElement('video')
    const url = URL.createObjectURL(file)
    let settled = false
    const finish = (val: number | null) => {
      if (settled) return
      settled = true
      URL.revokeObjectURL(url)
      v.removeAttribute('src')
      v.load()
      resolve(val)
    }
    const timer = window.setTimeout(() => finish(null), 4000)
    v.preload = 'metadata'
    v.onloadedmetadata = () => {
      window.clearTimeout(timer)
      const d = Number(v.duration)
      finish(Number.isFinite(d) && d > 0 ? Math.max(1, Math.round(d / 60)) : null)
    }
    v.onerror = () => {
      window.clearTimeout(timer)
      finish(null)
    }
    v.src = url
  })
}
