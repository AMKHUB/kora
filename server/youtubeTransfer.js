import {
  getSupabaseConfig,
  isSafeStoragePath,
  safeName,
  sendJson
} from './supabaseServer.js'

const YT_VID_RE = /^[A-Za-z0-9_-]{11}$/
const TARGET_PART_BYTES = 7 * 1024 * 1024 // ~7 Mo par tranche (> 5 Mo requis par S3/R2 Multipart)
const MAX_VIDEO_BYTES = 1800 * 1024 * 1024 // Plafond de sécurité 1,8 Go par vidéo YouTube transférée

// Cache mémoire court (10 min) des URLs signées googlevideo sur instance chaude
const STREAM_CACHE = new Map()

const INNERTUBE_CLIENTS = [
  {
    name: 'ANDROID',
    id: '3',
    ua: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip',
    context: {
      clientName: 'ANDROID',
      clientVersion: '20.10.38',
      androidSdkVersion: 34,
      osName: 'Android',
      osVersion: '14',
      hl: 'fr',
      gl: 'FR'
    }
  },
  {
    name: 'IOS',
    id: '5',
    ua: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
    context: {
      clientName: 'IOS',
      clientVersion: '20.10.4',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.3.2.22D82',
      hl: 'fr',
      gl: 'FR'
    }
  }
]

export function isValidYoutubeId(id) {
  return YT_VID_RE.test(String(id || '').trim())
}

export function buildYoutubeEmbedUrl(videoId) {
  const clean = String(videoId || '').trim()
  if (!YT_VID_RE.test(clean)) return ''
  return `https://www.youtube-nocookie.com/embed/${clean}`
}

function isAllowedUploadDestination(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim())
    if (u.protocol !== 'https:') return false
    const host = u.hostname.toLowerCase()
    if (host.endsWith('.r2.cloudflarestorage.com')) return true
    const cfg = getSupabaseConfig()
    if (cfg.url) {
      const sbOrigin = new URL(cfg.url).origin
      if (u.origin === sbOrigin && u.pathname.startsWith('/storage/v1/')) return true
    }
    return false
  } catch {
    return false
  }
}

async function fetchRange(url, start, end, ua, timeoutMs = 25_000) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const headers = {
      'User-Agent': ua || INNERTUBE_CLIENTS[0].ua,
      Accept: '*/*'
    }
    if (typeof start === 'number' && typeof end === 'number' && end >= start) {
      headers.Range = `bytes=${start}-${end}`
    }
    const resp = await fetch(url, { headers, signal: ctrl.signal })
    if (!resp.ok && resp.status !== 206) {
      throw new Error(`Flux source indisponible (${resp.status})`)
    }
    return Buffer.from(await resp.arrayBuffer())
  } finally {
    clearTimeout(timer)
  }
}

/* ============================================================================
   OUTILS ISO-BMFF (MP4 FRAGMENTÉ H.264 + AAC -> FICHIER .MP4 UNIFIÉ)
   ============================================================================ */
function makeBox(type4cc, payloads) {
  const list = Array.isArray(payloads) ? payloads : [payloads]
  let size = 8
  for (const b of list) size += b.length
  const hdr = Buffer.allocUnsafe(8)
  hdr.writeUInt32BE(size, 0)
  hdr.write(type4cc, 4, 4, 'ascii')
  return Buffer.concat([hdr, ...list], size)
}

function iterBoxes(buf, start = 0, end = buf.length) {
  const out = []
  let off = start
  while (off + 8 <= end) {
    const sz = buf.readUInt32BE(off)
    if (sz < 8 || off + sz > end) break
    const type = buf.subarray(off + 4, off + 8).toString('ascii')
    out.push({ type, off, sz, slice: buf.subarray(off, off + sz), body: buf.subarray(off + 8, off + sz) })
    off += sz
  }
  return out
}

function findChildBox(buf, targetType, start = 0, end = buf.length) {
  for (const b of iterBoxes(buf, start, end)) {
    if (b.type === targetType) return b
  }
  return null
}

function parseSidxEntries(buf) {
  const sidx = findChildBox(buf, 'sidx')
  if (!sidx) throw new Error('Index MP4 (sidx) absent du flux.')
  const s = sidx.slice
  const ver = s[8]
  const timescale = s.readUInt32BE(16) || 1
  let earliestPts = 0
  let firstOffset = 0
  let refCount = 0
  let pos = 0
  if (ver === 0) {
    earliestPts = s.readUInt32BE(20)
    firstOffset = s.readUInt32BE(24)
    refCount = s.readUInt16BE(30)
    pos = 32
  } else {
    earliestPts = Number(s.readBigUInt64BE(20))
    firstOffset = Number(s.readBigUInt64BE(28))
    refCount = s.readUInt16BE(38)
    pos = 40
  }

  let byteCursor = sidx.off + sidx.sz + firstOffset
  let ticks = earliestPts
  const entries = []
  for (let i = 0; i < refCount; i++) {
    if (pos + 12 > s.length) break
    const w0 = s.readUInt32BE(pos)
    const refSize = w0 & 0x7fffffff
    const dur = s.readUInt32BE(pos + 4)
    if (refSize > 0) {
      entries.push({
        offset: byteCursor,
        size: refSize,
        timeSec: ticks / timescale
      })
      byteCursor += refSize
      ticks += dur
    }
    pos += 12
  }
  if (!entries.length) throw new Error('Aucun segment média trouvé dans sidx.')
  return entries
}

function buildMergedInitSegment(vHeaderBuf, aHeaderBuf) {
  const vFtyp = findChildBox(vHeaderBuf, 'ftyp')
  const vMoov = findChildBox(vHeaderBuf, 'moov')
  const aMoov = findChildBox(aHeaderBuf, 'moov')
  if (!vFtyp || !vMoov || !aMoov) {
    throw new Error('En-têtes MP4 (ftyp/moov) incomplets.')
  }

  const vMvhd = findChildBox(vMoov.body, 'mvhd')
  const vTrak = findChildBox(vMoov.body, 'trak')
  const vMvex = findChildBox(vMoov.body, 'mvex')
  const aTrak = findChildBox(aMoov.body, 'trak')
  const aMvex = findChildBox(aMoov.body, 'mvex')
  if (!vMvhd || !vTrak || !vMvex || !aTrak || !aMvex) {
    throw new Error('Structure piste MP4 non standard.')
  }

  // 1. mvhd : next_track_ID = 3 (toujours les 4 derniers octets de mvhd)
  const mvhdClone = Buffer.from(vMvhd.slice)
  mvhdClone.writeUInt32BE(3, mvhdClone.length - 4)

  // 2. Audio trak : tkhd.track_ID = 2
  const aTrakChildren = iterBoxes(aTrak.body).map(ch => {
    if (ch.type !== 'tkhd') return ch.slice
    const tkhdClone = Buffer.from(ch.slice)
    const ver = tkhdClone[8]
    const idOffset = ver === 1 ? 28 : 20
    if (tkhdClone.length >= idOffset + 4) {
      tkhdClone.writeUInt32BE(2, idOffset)
    }
    return tkhdClone
  })
  const patchedAudioTrak = makeBox('trak', aTrakChildren)

  // 3. mvex combiné : mehd (éventuel) + trex piste 1 (vidéo) + trex piste 2 (audio)
  const mvexChildren = []
  const vMehd = findChildBox(vMvex.body, 'mehd')
  if (vMehd) mvexChildren.push(vMehd.slice)
  const vTrex = findChildBox(vMvex.body, 'trex')
  const aTrex = findChildBox(aMvex.body, 'trex')
  if (!vTrex || !aTrex) throw new Error('Boîte trex manquante.')

  const vTrexClone = Buffer.from(vTrex.slice)
  vTrexClone.writeUInt32BE(1, 12)
  const aTrexClone = Buffer.from(aTrex.slice)
  aTrexClone.writeUInt32BE(2, 12)
  mvexChildren.push(vTrexClone, aTrexClone)

  const mergedMvex = makeBox('mvex', mvexChildren)
  const mergedMoov = makeBox('moov', [mvhdClone, vTrak.slice, patchedAudioTrak, mergedMvex])
  return Buffer.concat([vFtyp.slice, mergedMoov])
}

function patchFragmentInPlace(fragBuf, seqNumber, trackId) {
  if (fragBuf.length < 16) return fragBuf
  const moof = findChildBox(fragBuf, 'moof', 0, fragBuf.length)
  if (!moof) return fragBuf

  const mfhd = findChildBox(moof.body, 'mfhd')
  if (mfhd && mfhd.sz >= 16) {
    const absMfhd = moof.off + 8 + mfhd.off
    fragBuf.writeUInt32BE(seqNumber >>> 0, absMfhd + 12)
  }

  const traf = findChildBox(moof.body, 'traf')
  if (traf) {
    const tfhd = findChildBox(traf.body, 'tfhd')
    if (tfhd && tfhd.sz >= 16) {
      const absTfhd = moof.off + 8 + traf.off + 8 + tfhd.off
      fragBuf.writeUInt32BE(trackId >>> 0, absTfhd + 12)
    }
  }
  return fragBuf
}

/* ============================================================================
   RÉSOLUTION DES FLUX YOUTUBE (Worker externe optionnel + InnerTube ANDROID/IOS)
   ============================================================================ */
export async function resolveYoutubeStreams(videoId, { preferredVItag = null, preferredAItag = null } = {}) {
  const vid = String(videoId || '').trim()
  if (!YT_VID_RE.test(vid)) {
    throw new Error('Identifiant vidéo YouTube invalide.')
  }

  const cacheKey = `${vid}:${preferredVItag || 'auto'}:${preferredAItag || 'auto'}`
  const cached = STREAM_CACHE.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value
  }

  // 1. Passerelle externe dédiée optionnelle (si YOUTUBE_DL_WORKER_URL est configuré)
  const workerUrl = String(process.env.YOUTUBE_DL_WORKER_URL || '').trim().replace(/\/$/, '')
  if (workerUrl && !preferredVItag) {
    try {
      const workerKey = String(process.env.YOUTUBE_DL_WORKER_KEY || '').trim()
      const wr = await fetch(`${workerUrl}/resolve?videoId=${encodeURIComponent(vid)}`, {
        headers: workerKey ? { Authorization: `Bearer ${workerKey}` } : {}
      })
      if (wr.ok) {
        const wj = await wr.json()
        if (wj?.url && Number(wj.contentLength) > 0) {
          const val = {
            kind: 'progressive',
            url: String(wj.url),
            contentLength: Number(wj.contentLength),
            qualityLabel: String(wj.qualityLabel || '720p'),
            ua: String(wj.userAgent || INNERTUBE_CLIENTS[0].ua)
          }
          STREAM_CACHE.set(cacheKey, { value: val, expiresAt: Date.now() + 10 * 60_000 })
          return val
        }
      }
    } catch { /* fallback InnerTube direct */ }
  }

  // 2. Résolution directe InnerTube (ANDROID puis IOS)
  let lastReason = ''
  for (const client of INNERTUBE_CLIENTS) {
    try {
      const resp = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': client.ua,
          'X-YouTube-Client-Name': client.id,
          'X-YouTube-Client-Version': client.context.clientVersion
        },
        body: JSON.stringify({
          videoId: vid,
          context: { client: client.context },
          contentCheckOk: true,
          racyCheckOk: true
        })
      })
      if (!resp.ok) continue
      const data = await resp.json()
      const playStatus = String(data?.playabilityStatus?.status || '')
      if (playStatus !== 'OK') {
        lastReason = String(data?.playabilityStatus?.reason || playStatus)
        continue
      }

      // Flux progressif MP4 muxé si disponible
      const muxedList = Array.isArray(data?.streamingData?.formats) ? data.streamingData.formats : []
      const muxedMp4 = muxedList
        .filter(f => f?.url && Number(f.contentLength) > 0 && String(f.mimeType || '').startsWith('video/mp4'))
        .sort((a, b) => (Number(b.height) || 0) - (Number(a.height) || 0))[0]

      if (muxedMp4 && !preferredVItag) {
        const val = {
          kind: 'progressive',
          url: muxedMp4.url,
          contentLength: Number(muxedMp4.contentLength),
          qualityLabel: muxedMp4.qualityLabel || '360p',
          ua: client.ua
        }
        STREAM_CACHE.set(cacheKey, { value: val, expiresAt: Date.now() + 10 * 60_000 })
        return val
      }

      // Flux adaptatifs fMP4 H.264 (avc1) + AAC-LC (mp4a.40.2) avec indexRange sidx
      const adaptive = Array.isArray(data?.streamingData?.adaptiveFormats) ? data.streamingData.adaptiveFormats : []
      const h264Videos = adaptive.filter(f =>
        f?.url &&
        f?.initRange &&
        f?.indexRange &&
        Number(f.contentLength) > 0 &&
        /video\/mp4;\s*codecs="avc1\./i.test(String(f.mimeType || ''))
      )
      const aacAudios = adaptive.filter(f =>
        f?.url &&
        f?.initRange &&
        f?.indexRange &&
        Number(f.contentLength) > 0 &&
        /audio\/mp4;\s*codecs="mp4a\.40\.2"/i.test(String(f.mimeType || ''))
      )
      const fallbackAudios = aacAudios.length
        ? aacAudios
        : adaptive.filter(f =>
            f?.url &&
            f?.initRange &&
            f?.indexRange &&
            Number(f.contentLength) > 0 &&
            /audio\/mp4;\s*codecs="mp4a\./i.test(String(f.mimeType || ''))
          )

      if (!h264Videos.length || !fallbackAudios.length) continue

      // Préférence : 720p (136/298) -> 480p (135) -> 1080p (137/299 si raisonnable) -> 360p (134)
      const scoreVideo = f => {
        const h = Number(f.height) || 0
        if (h === 720) return 100
        if (h === 480) return 90
        if (h === 1080 && Number(f.contentLength) <= 750 * 1024 * 1024) return 85
        if (h === 360) return 80
        if (h === 240) return 50
        return 30
      }

      const chosenVideo = preferredVItag
        ? (h264Videos.find(f => Number(f.itag) === Number(preferredVItag)) || h264Videos.sort((a, b) => scoreVideo(b) - scoreVideo(a))[0])
        : h264Videos.sort((a, b) => scoreVideo(b) - scoreVideo(a))[0]

      const chosenAudio = preferredAItag
        ? (fallbackAudios.find(f => Number(f.itag) === Number(preferredAItag)) || fallbackAudios[0])
        : (fallbackAudios.find(f => Number(f.itag) === 140) || fallbackAudios[0])

      const totalEst = Number(chosenVideo.contentLength) + Number(chosenAudio.contentLength)
      if (totalEst > MAX_VIDEO_BYTES) {
        throw new Error('Cette vidéo dépasse la limite de 1,8 Go par transfert direct.')
      }

      const val = {
        kind: 'fmp4_mux',
        vItag: Number(chosenVideo.itag),
        aItag: Number(chosenAudio.itag),
        vUrl: chosenVideo.url,
        aUrl: chosenAudio.url,
        vContentLength: Number(chosenVideo.contentLength),
        aContentLength: Number(chosenAudio.contentLength),
        vIndexEnd: Math.max(Number(chosenVideo.initRange.end) || 0, Number(chosenVideo.indexRange.end) || 0),
        aIndexEnd: Math.max(Number(chosenAudio.initRange.end) || 0, Number(chosenAudio.indexRange.end) || 0),
        qualityLabel: chosenVideo.qualityLabel || `${chosenVideo.height || 720}p`,
        ua: client.ua
      }
      STREAM_CACHE.set(cacheKey, { value: val, expiresAt: Date.now() + 10 * 60_000 })
      STREAM_CACHE.set(`${vid}:${val.vItag}:${val.aItag}`, { value: val, expiresAt: Date.now() + 10 * 60_000 })
      return val
    } catch (e) {
      lastReason = e?.message || lastReason
    }
  }

  throw new Error(
    lastReason && /limite de 1,8 Go/i.test(lastReason)
      ? lastReason
      : 'YouTube a restreint l’extraction directe de cette vidéo depuis le serveur. Utilisez le mode « Lecture intégrée YouTube » ou joignez le fichier MP4.'
  )
}

function buildTransferPlanFromSidx(initBuf, vEntries, aEntries) {
  const combined = [
    ...vEntries.map(e => ({ track: 1, offset: e.offset, size: e.size, timeSec: e.timeSec })),
    ...aEntries.map(e => ({ track: 2, offset: e.offset, size: e.size, timeSec: e.timeSec }))
  ].sort((a, b) => (a.timeSec - b.timeSec) || (a.track - b.track))

  const rawGroups = []
  let curItems = []
  let curBytes = initBuf.length

  for (const item of combined) {
    curItems.push(item)
    curBytes += item.size
    if (curBytes >= TARGET_PART_BYTES) {
      rawGroups.push({ items: curItems, byteLen: curBytes })
      curItems = []
      curBytes = 0
    }
  }
  if (curItems.length) {
    // Si la dernière tranche est trop petite et qu'il y a déjà une tranche précédente, fusionner si besoin
    // (S3 autorise une dernière tranche < 5 Mo, mais toutes les précédentes font >= TARGET_PART_BYTES = 7 Mo !)
    rawGroups.push({ items: curItems, byteLen: curBytes })
  }

  let seqCursor = 1
  let totalBytes = 0
  const partsPlan = rawGroups.map((grp, idx) => {
    const vList = grp.items.filter(x => x.track === 1)
    const aList = grp.items.filter(x => x.track === 2)
    const vSpan = vList.length
      ? [vList[0].offset, vList[vList.length - 1].offset + vList[vList.length - 1].size - 1]
      : null
    const aSpan = aList.length
      ? [aList[0].offset, aList[aList.length - 1].offset + aList[aList.length - 1].size - 1]
      : null

    const compactItems = grp.items.map(x => [
      x.track,
      x.offset - (x.track === 1 ? vSpan[0] : aSpan[0]),
      x.size
    ])
    const seqStart = seqCursor
    seqCursor += grp.items.length
    totalBytes += grp.byteLen

    return {
      partNumber: idx + 1,
      byteLen: grp.byteLen,
      seqStart,
      vSpan,
      aSpan,
      items: compactItems
    }
  })

  return { partsPlan, totalBytes }
}

/* ============================================================================
   GESTIONNAIRE D'ACTIONS SERVEUR (/api/admin & /api/studio)
   ============================================================================ */
export async function handleYoutubeTransferAction({ req, res, action, body, ctx, useAdminFolder = false }) {
  const uid = ctx.user.id

  if (action === 'youtube-transfer-init') {
    if (body?.rightsConfirmed !== true || !['cc_by', 'own_channel'].includes(String(body?.rightsBasis || ''))) {
      return sendJson(res, 403, {
        error: 'Confirmation des droits requise : le téléchargement et l’hébergement sur Kora sont strictement réservés aux vidéos Creative Commons (CC-BY) ou issues de votre propre chaîne.'
      })
    }

    const videoId = String(body?.videoId || '').trim()
    if (!YT_VID_RE.test(videoId)) {
      return sendJson(res, 400, { error: 'Identifiant vidéo YouTube invalide.' })
    }

    try {
      const resolved = await resolveYoutubeStreams(videoId)
      const baseTitle = safeName(String(body?.title || videoId).replace(/\.[A-Za-z0-9]{2,4}$/, '')).slice(0, 48) || videoId
      const objectKey = useAdminFolder
        ? `imports/yt-${Date.now()}-${videoId}-${baseTitle}.mp4`
        : `creator/${uid}/yt-${Date.now()}-${videoId}-${baseTitle}.mp4`

      let totalBytes = 0
      let totalParts = 1
      let initBase64 = ''
      let partsPlan = []

      if (resolved.kind === 'progressive') {
        totalBytes = resolved.contentLength
        totalParts = Math.max(1, Math.ceil(totalBytes / TARGET_PART_BYTES))
        for (let i = 0; i < totalParts; i++) {
          const start = i * TARGET_PART_BYTES
          const end = Math.min(totalBytes - 1, start + TARGET_PART_BYTES - 1)
          partsPlan.push({ partNumber: i + 1, byteLen: end - start + 1, range: [start, end] })
        }
      } else {
        const [vHeader, aHeader] = await Promise.all([
          fetchRange(resolved.vUrl, 0, resolved.vIndexEnd, resolved.ua, 15_000),
          fetchRange(resolved.aUrl, 0, resolved.aIndexEnd, resolved.ua, 15_000)
        ])
        const initBuf = buildMergedInitSegment(vHeader, aHeader)
        const vEntries = parseSidxEntries(vHeader)
        const aEntries = parseSidxEntries(aHeader)
        const built = buildTransferPlanFromSidx(initBuf, vEntries, aEntries)
        initBase64 = initBuf.toString('base64')
        partsPlan = built.partsPlan
        totalBytes = built.totalBytes
        totalParts = partsPlan.length
      }

      const cfg = getSupabaseConfig()
      const efResp = await fetch(`${cfg.url}/functions/v1/play`, {
        method: 'POST',
        headers: {
          apikey: cfg.key,
          Authorization: `Bearer ${ctx.accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          action: 'r2-multipart',
          subAction: 'init',
          objectKey,
          totalParts
        })
      })
      const efData = await efResp.json().catch(() => ({}))
      if (efResp.ok && Array.isArray(efData?.partUrls) && efData.partUrls.length === totalParts) {
        return sendJson(res, 200, {
          ok: true,
          mode: efData.mode || (totalParts > 1 ? 'multipart' : 'single'),
          uploadId: efData.uploadId || '',
          partUrls: efData.partUrls,
          objectKey,
          storagePath: efData.storagePath || `r2:${objectKey}`,
          totalParts,
          sizeBytes: totalBytes,
          mime: 'video/mp4',
          qualityLabel: resolved.qualityLabel,
          streamKind: resolved.kind,
          vItag: resolved.vItag || null,
          aItag: resolved.aItag || null,
          initBase64,
          partsPlan
        })
      }

      if (totalParts === 1 && totalBytes <= 50 * 1024 * 1024) {
        const { data, error } = await ctx.sb.storage.from('videos').createSignedUploadUrl(objectKey)
        if (!error && data?.signedUrl) {
          return sendJson(res, 200, {
            ok: true,
            mode: 'single',
            uploadId: '',
            partUrls: [data.signedUrl],
            objectKey,
            storagePath: objectKey,
            totalParts: 1,
            sizeBytes: totalBytes,
            mime: 'video/mp4',
            qualityLabel: resolved.qualityLabel,
            streamKind: resolved.kind,
            vItag: resolved.vItag || null,
            aItag: resolved.aItag || null,
            initBase64,
            partsPlan
          })
        }
      }

      return sendJson(res, 502, { error: efData?.error || 'Impossible de préparer le stockage vidéo R2 sur Kora.' })
    } catch (e) {
      return sendJson(res, 422, { error: e?.message || 'Impossible de préparer le téléchargement de cette vidéo YouTube.' })
    }
  }

  if (action === 'youtube-transfer-part') {
    const videoId = String(body?.videoId || '').trim()
    const targetPutUrl = String(body?.targetPutUrl || '').trim()
    if (!YT_VID_RE.test(videoId)) {
      return sendJson(res, 400, { error: 'Identifiant vidéo YouTube invalide.' })
    }
    if (!isAllowedUploadDestination(targetPutUrl)) {
      return sendJson(res, 403, { error: 'Destination de stockage non autorisée.' })
    }

    try {
      const streamKind = String(body?.streamKind || 'fmp4_mux')
      const partSpec = body?.partSpec
      if (!partSpec || typeof partSpec !== 'object') {
        return sendJson(res, 400, { error: 'Plan de tranche manquant.' })
      }

      const resolved = await resolveYoutubeStreams(videoId, {
        preferredVItag: body?.vItag || null,
        preferredAItag: body?.aItag || null
      })

      const t0 = Date.now()
      let outBuf

      if (streamKind === 'progressive' && resolved.kind === 'progressive') {
        const [start, end] = Array.isArray(partSpec.range) ? partSpec.range : [0, resolved.contentLength - 1]
        outBuf = await fetchRange(resolved.url, Number(start), Number(end), resolved.ua, 35_000)
      } else {
        const vSpan = Array.isArray(partSpec.vSpan) ? partSpec.vSpan : null
        const aSpan = Array.isArray(partSpec.aSpan) ? partSpec.aSpan : null
        const [vSpanBuf, aSpanBuf] = await Promise.all([
          vSpan ? fetchRange(resolved.vUrl, Number(vSpan[0]), Number(vSpan[1]), resolved.ua, 35_000) : Promise.resolve(Buffer.alloc(0)),
          aSpan ? fetchRange(resolved.aUrl, Number(aSpan[0]), Number(aSpan[1]), resolved.ua, 35_000) : Promise.resolve(Buffer.alloc(0))
        ])

        const chunks = []
        if (Number(partSpec.partNumber) === 1 && body?.initBase64) {
          chunks.push(Buffer.from(String(body.initBase64), 'base64'))
        }

        let seq = Number(partSpec.seqStart) || 1
        const items = Array.isArray(partSpec.items) ? partSpec.items : []
        for (const it of items) {
          const track = Number(it[0]) === 2 ? 2 : 1
          const relOff = Number(it[1]) || 0
          const len = Number(it[2]) || 0
          const srcBuf = track === 2 ? aSpanBuf : vSpanBuf
          if (len > 0 && relOff >= 0 && relOff + len <= srcBuf.length) {
            const frag = Buffer.from(srcBuf.subarray(relOff, relOff + len))
            patchFragmentInPlace(frag, seq++, track)
            chunks.push(frag)
          }
        }
        outBuf = Buffer.concat(chunks)
      }

      const putResp = await fetch(targetPutUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Length': String(outBuf.length)
        },
        body: outBuf
      })
      if (!putResp.ok) {
        return sendJson(res, 502, { error: `Échec de l’écriture sur le stockage Kora (${putResp.status}).` })
      }
      const rawEtag = putResp.headers.get('etag') || putResp.headers.get('ETag') || `"part-${partSpec.partNumber || 1}"`
      const elapsedSec = Math.max(0.1, (Date.now() - t0) / 1000)

      return sendJson(res, 200, {
        ok: true,
        etag: rawEtag,
        bytesUploaded: outBuf.length,
        speedBps: Math.round(outBuf.length / elapsedSec)
      })
    } catch (e) {
      return sendJson(res, 422, { error: e?.message || 'Échec du transfert de cette tranche vidéo.' })
    }
  }

  if (action === 'youtube-transfer-complete') {
    const mode = String(body?.mode || 'single')
    const objectKey = String(body?.objectKey || '').trim()
    const storagePath = String(body?.storagePath || `r2:${objectKey}`).trim()
    const allowedOwner = useAdminFolder ? null : uid
    if (!isSafeStoragePath(storagePath, allowedOwner)) {
      return sendJson(res, 403, { error: 'Chemin de stockage invalide.' })
    }

    if (mode === 'single') {
      return sendJson(res, 200, { ok: true, storagePath })
    }

    const cfg = getSupabaseConfig()
    const efResp = await fetch(`${cfg.url}/functions/v1/play`, {
      method: 'POST',
      headers: {
        apikey: cfg.key,
        Authorization: `Bearer ${ctx.accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        action: 'r2-multipart',
        subAction: 'complete',
        objectKey,
        uploadId: String(body?.uploadId || ''),
        parts: Array.isArray(body?.parts) ? body.parts : []
      })
    })
    const efData = await efResp.json().catch(() => ({}))
    if (!efResp.ok || !efData?.ok) {
      return sendJson(res, 502, { error: efData?.error || 'Impossible de finaliser la vidéo sur Kora.' })
    }
    return sendJson(res, 200, { ok: true, storagePath: efData.storagePath || storagePath })
  }

  if (action === 'youtube-transfer-abort') {
    const objectKey = String(body?.objectKey || '').trim()
    const uploadId = String(body?.uploadId || '').trim()
    if (objectKey && uploadId) {
      const cfg = getSupabaseConfig()
      await fetch(`${cfg.url}/functions/v1/play`, {
        method: 'POST',
        headers: {
          apikey: cfg.key,
          Authorization: `Bearer ${ctx.accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          action: 'r2-multipart',
          subAction: 'abort',
          objectKey,
          uploadId
        })
      }).catch(() => {})
    }
    return sendJson(res, 200, { ok: true })
  }

  return sendJson(res, 400, { error: 'Action de transfert YouTube inconnue.' })
}
