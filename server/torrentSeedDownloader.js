import crypto from 'node:crypto'
import dgram from 'node:dgram'
import dns from 'node:dns/promises'
import net from 'node:net'
import { enforceRateLimit, getSupabaseConfig, safeName, sendJson } from './supabaseServer.js'

/* ============================================================================
   MOTEUR BITTORRENT SERVEUR (Trackers HTTP/HTTPS/UDP + DHT + PEX + WebSeeds)
   Télécharge les pièces vérifiées par SHA-1 directement depuis les seeds
   et les téléverse par tranches directement vers le stockage vidéo Kora (R2/Supabase).
   ============================================================================ */

const PUBLIC_TRACKERS = [
  'http://tracker.opentrackr.org:1337/announce',
  'http://tracker.openbittorrent.com:80/announce',
  'https://tracker.tamersunion.org:443/announce',
  'https://tracker.gbitt.info:443/announce',
  'http://tracker.gbitt.info:80/announce',
  'http://open.acgnxtracker.com:80/announce',
  'http://tracker.bt4g.com:2095/announce',
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://opentor.org:2710/announce'
]

const DHT_BOOTSTRAP_NODES = [
  { host: 'router.bittorrent.com', port: 6881 },
  { host: 'dht.transmissionbt.com', port: 6881 },
  { host: 'router.utorrent.com', port: 6881 }
]

const BLOCK_SIZE = 16384 // 16 KiB standard BEP-03
const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|mkv)$/i

// Cache mémoire court (évite de renvoyer ou re-parser le .torrent entre deux tranches sur la même instance)
const MANIFEST_CACHE = new Map()

function bufToStr(v) {
  if (Buffer.isBuffer(v)) return v.toString('utf8')
  if (v instanceof Uint8Array) return Buffer.from(v).toString('utf8')
  return typeof v === 'string' ? v : ''
}

export function isPublicIpv4(ip) {
  const parts = String(ip || '').trim().split('.')
  if (parts.length !== 4) return false
  const nums = parts.map(Number)
  if (nums.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false
  const [a, b] = nums
  if (a === 0 || a === 10 || a === 127) return false
  if (a === 169 && b === 254) return false
  if (a === 172 && b >= 16 && b <= 31) return false
  if (a === 192 && b === 168) return false
  if (a === 100 && b >= 64 && b <= 127) return false
  if (a >= 224) return false
  return true
}

function isSafeExternalUrl(rawUrl, allowedProtocols = ['http:', 'https:']) {
  try {
    const u = new URL(String(rawUrl || '').trim())
    if (!allowedProtocols.includes(u.protocol)) return false
    const h = u.hostname.toLowerCase()
    if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return false
    if (/^\d+\.\d+\.\d+\.\d+$/.test(h) && !isPublicIpv4(h)) return false
    if (h.startsWith('[')) return false
    return true
  } catch {
    return false
  }
}

/* ============================================================================
   DÉCODEUR BENCODE AVEC REPÉRAGE EXACT DES OCTETS BRUTS DE `info`
   ============================================================================ */
function decodeBencodeSpan(buf, pos = 0) {
  if (pos >= buf.length) throw new Error('Fin inattendue des données Bencode.')
  const b = buf[pos]

  if (b === 0x69) { // 'i'
    const end = buf.indexOf(0x65, pos + 1)
    if (end < 0) throw new Error('Entier Bencode invalide.')
    return {
      value: Number(buf.subarray(pos + 1, end).toString('ascii')),
      start: pos,
      next: end + 1
    }
  }

  if (b === 0x6c) { // 'l'
    const list = []
    let cur = pos + 1
    while (cur < buf.length && buf[cur] !== 0x65) {
      const item = decodeBencodeSpan(buf, cur)
      list.push(item.value)
      cur = item.next
    }
    return { value: list, start: pos, next: cur + 1 }
  }

  if (b === 0x64) { // 'd'
    const dict = {}
    const spans = {}
    let cur = pos + 1
    while (cur < buf.length && buf[cur] !== 0x65) {
      const k = decodeBencodeSpan(buf, cur)
      const keyStr = bufToStr(k.value)
      const v = decodeBencodeSpan(buf, k.next)
      dict[keyStr] = v.value
      spans[keyStr] = { start: v.start, end: v.next }
      cur = v.next
    }
    return { value: dict, spans, start: pos, next: cur + 1 }
  }

  if (b >= 0x30 && b <= 0x39) {
    const colon = buf.indexOf(0x3a, pos)
    if (colon < 0) throw new Error('Chaîne Bencode invalide.')
    const len = Number(buf.subarray(pos, colon).toString('ascii'))
    if (!Number.isFinite(len) || len < 0 || colon + 1 + len > buf.length) {
      throw new Error('Longueur Bencode hors limites.')
    }
    return {
      value: buf.subarray(colon + 1, colon + 1 + len),
      start: pos,
      next: colon + 1 + len
    }
  }

  throw new Error('Jeton Bencode inconnu.')
}

function encodeBencode(val) {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return Buffer.from(`i${Math.trunc(val)}e`, 'ascii')
  }
  if (Buffer.isBuffer(val)) {
    return Buffer.concat([Buffer.from(`${val.length}:`, 'ascii'), val])
  }
  if (val instanceof Uint8Array) {
    return Buffer.concat([Buffer.from(`${val.byteLength}:`, 'ascii'), Buffer.from(val)])
  }
  if (typeof val === 'string') {
    const b = Buffer.from(val, 'utf8')
    return Buffer.concat([Buffer.from(`${b.length}:`, 'ascii'), b])
  }
  if (Array.isArray(val)) {
    return Buffer.concat([Buffer.from('l'), ...val.map(encodeBencode), Buffer.from('e')])
  }
  if (val && typeof val === 'object') {
    const keys = Object.keys(val).sort()
    const chunks = [Buffer.from('d')]
    for (const k of keys) {
      if (val[k] === undefined) continue
      chunks.push(encodeBencode(k), encodeBencode(val[k]))
    }
    chunks.push(Buffer.from('e'))
    return Buffer.concat(chunks)
  }
  return Buffer.from('0:', 'ascii')
}

function inferEpisodeSeasonNumber(fileName, fallbackIdx) {
  const norm = String(fileName || '').replace(/\.[a-z0-9]+$/i, '').replace(/[._]+/g, ' ')
  const sxe = norm.match(/\bS0?(\d{1,2})\s*[xXeE]\s*0?(\d{1,3})\b/)
  if (sxe) return { season: Math.max(1, Number(sxe[1])), number: Math.max(1, Number(sxe[2])) }
  const x = norm.match(/\b0?(\d{1,2})x0?(\d{1,3})\b/)
  if (x) return { season: Math.max(1, Number(x[1])), number: Math.max(1, Number(x[2])) }
  const ep = norm.match(/\b(?:[ÉE]pisode|Ep\.?|E)\s*0?(\d{1,3})\b/i)
  if (ep) return { season: 1, number: Math.max(1, Number(ep[1])) }
  return { season: 1, number: fallbackIdx + 1 }
}

function guessVideoMime(fileName) {
  const lower = String(fileName || '').toLowerCase()
  if (lower.endsWith('.webm')) return 'video/webm'
  if (lower.endsWith('.mov')) return 'video/quicktime'
  if (lower.endsWith('.mkv')) return 'video/x-matroska'
  return 'video/mp4'
}

function computePartLayout(sizeBytes, pieceLength) {
  const SINGLE_THRESHOLD = 12 * 1024 * 1024 // <= 12 MiB : envoi direct en 1 bloc
  if (sizeBytes <= SINGLE_THRESHOLD) {
    return {
      partSizeBytes: Math.max(1, sizeBytes),
      totalParts: 1
    }
  }
  // Aligner la taille des tranches sur un multiple de pieceLength >= 6 MiB (R2 exige >= 5 MiB sauf dernière tranche)
  const MIN_PART = 6 * 1024 * 1024
  const TARGET_PART = 8 * 1024 * 1024
  const piecesPerPart = Math.max(1, Math.ceil(TARGET_PART / pieceLength))
  let partSizeBytes = piecesPerPart * pieceLength
  if (partSizeBytes < MIN_PART) {
    partSizeBytes = Math.ceil(MIN_PART / pieceLength) * pieceLength
  }
  if (partSizeBytes > 16 * 1024 * 1024) {
    partSizeBytes = 8 * 1024 * 1024
  }
  const totalParts = Math.ceil(sizeBytes / partSizeBytes)
  return { partSizeBytes, totalParts }
}

export function parseTorrentManifest(rawBuffer) {
  const buf = Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer)
  if (buf.length < 20 || buf.length > 12 * 1024 * 1024) {
    throw new Error('Fichier .torrent invalide.')
  }

  const decoded = decodeBencodeSpan(buf, 0)
  const root = decoded.value
  const info = root?.info
  const infoSpan = decoded.spans?.info
  if (!info || !infoSpan) {
    throw new Error('Métadonnées BitTorrent (info) introuvables dans ce fichier.')
  }

  const rawInfoSlice = buf.subarray(infoSpan.start, infoSpan.end)
  const infoHashBuf = crypto.createHash('sha1').update(rawInfoSlice).digest()
  const infoHashHex = infoHashBuf.toString('hex')

  if (MANIFEST_CACHE.has(infoHashHex)) {
    return MANIFEST_CACHE.get(infoHashHex)
  }

  const pieceLength = Math.max(16384, Number(info['piece length']) || 262144)
  const piecesBuf = Buffer.isBuffer(info.pieces) ? info.pieces : Buffer.from(info.pieces || [])
  const totalPieces = Math.floor(piecesBuf.length / 20)
  if (totalPieces <= 0) {
    throw new Error('Table de hachage des pièces absente du .torrent.')
  }

  const rawName = bufToStr(info['name.utf-8'] || info.name) || 'torrent'
  const multiFile = Array.isArray(info.files)

  // Trackers du .torrent + trackers publics
  const trackerSet = new Set()
  if (root.announce) trackerSet.add(bufToStr(root.announce).trim())
  if (Array.isArray(root['announce-list'])) {
    for (const tier of root['announce-list']) {
      if (Array.isArray(tier)) {
        for (const tr of tier) trackerSet.add(bufToStr(tr).trim())
      } else if (tier) {
        trackerSet.add(bufToStr(tier).trim())
      }
    }
  }
  for (const pub of PUBLIC_TRACKERS) trackerSet.add(pub)
  const trackers = [...trackerSet].filter(u =>
    isSafeExternalUrl(u, ['http:', 'https:', 'udp:'])
  )

  // WebSeeds BEP-19 (url-list) & httpseeds
  const rawSeeds = []
  if (Array.isArray(root['url-list'])) root['url-list'].forEach(u => rawSeeds.push(bufToStr(u).trim()))
  else if (root['url-list']) rawSeeds.push(bufToStr(root['url-list']).trim())
  if (Array.isArray(root.httpseeds)) root.httpseeds.forEach(u => rawSeeds.push(bufToStr(u).trim()))
  const webSeeds = [...new Set(rawSeeds)].filter(u => isSafeExternalUrl(u, ['http:', 'https:']))

  // Calcul exact des offsets globaux de chaque fichier dans l'espace linéaire des pièces
  const allEntries = []
  let cursor = 0
  if (multiFile) {
    info.files.forEach((f, idx) => {
      const pList = f['path.utf-8'] || f.path
      const parts = Array.isArray(pList) ? pList.map(bufToStr).filter(Boolean) : []
      const relPath = parts.join('/')
      const fileName = parts[parts.length - 1] || `file-${idx}`
      const sizeBytes = Math.max(0, Number(f.length) || 0)
      allEntries.push({
        rawIndex: idx,
        relPath,
        fileName,
        sizeBytes,
        globalOffset: cursor
      })
      cursor += sizeBytes
    })
  } else {
    const sizeBytes = Math.max(0, Number(info.length) || 0)
    allEntries.push({
      rawIndex: 0,
      relPath: rawName,
      fileName: rawName,
      sizeBytes,
      globalOffset: 0
    })
    cursor = sizeBytes
  }
  const totalTorrentBytes = cursor

  let videoEntries = allEntries.filter(
    e => VIDEO_EXT_RE.test(e.fileName) && e.sizeBytes > 64 * 1024 && !/\b(sample|rarbg\.com)\b/i.test(e.fileName)
  )
  if (!videoEntries.length) {
    videoEntries = allEntries.filter(e => VIDEO_EXT_RE.test(e.fileName) && e.sizeBytes > 0)
  }
  videoEntries.sort((a, b) => a.relPath.localeCompare(b.relPath, undefined, { numeric: true, sensitivity: 'base' }))

  const resolveFileWebSeeds = (entry) => {
    const urls = []
    for (const seed of webSeeds) {
      if (VIDEO_EXT_RE.test(seed.split('?')[0])) {
        if (!multiFile || videoEntries.length === 1) urls.push(seed)
      } else if (!multiFile) {
        urls.push(seed.endsWith('/') ? `${seed}${encodeURIComponent(rawName)}` : seed)
      } else {
        const base = seed.replace(/\/+$/, '')
        const encRel = entry.relPath.split('/').map(encodeURIComponent).join('/')
        urls.push(`${base}/${encodeURIComponent(rawName)}/${encRel}`)
      }
    }
    return urls
  }

  const files = videoEntries.slice(0, 80).map((entry, vIdx) => {
    const ep = inferEpisodeSeasonNumber(entry.fileName, vIdx)
    const startPiece = Math.floor(entry.globalOffset / pieceLength)
    const endPiece = entry.sizeBytes > 0
      ? Math.floor((entry.globalOffset + entry.sizeBytes - 1) / pieceLength)
      : startPiece
    const layout = computePartLayout(entry.sizeBytes, pieceLength)
    return {
      fileIndex: vIdx,
      rawIndex: entry.rawIndex,
      relPath: entry.relPath,
      fileName: entry.fileName,
      mime: guessVideoMime(entry.fileName),
      sizeBytes: entry.sizeBytes,
      globalOffset: entry.globalOffset,
      startPiece,
      endPiece,
      season: ep.season,
      number: ep.number,
      partSizeBytes: layout.partSizeBytes,
      totalParts: layout.totalParts,
      webSeedUrls: resolveFileWebSeeds(entry)
    }
  })

  const manifest = {
    infoHashBuf,
    infoHashHex,
    rawName,
    multiFile,
    pieceLength,
    piecesBuf,
    totalPieces,
    totalTorrentBytes,
    trackers,
    webSeeds,
    files
  }

  if (MANIFEST_CACHE.size > 25) {
    const firstKey = MANIFEST_CACHE.keys().next().value
    if (firstKey) MANIFEST_CACHE.delete(firstKey)
  }
  MANIFEST_CACHE.set(infoHashHex, manifest)
  return manifest
}

/* ============================================================================
   DÉCOUVERTE DES SEEDS / PEERS (Trackers HTTP/HTTPS + Trackers UDP + DHT)
   ============================================================================ */
function makePeerId() {
  return Buffer.concat([Buffer.from('-KR0100-', 'ascii'), crypto.randomBytes(12)])
}

function urlEncodeBinary20(buf20) {
  let out = ''
  for (let i = 0; i < buf20.length; i++) {
    out += '%' + buf20[i].toString(16).padStart(2, '0').toUpperCase()
  }
  return out
}

function parseCompactPeers(buf) {
  const peers = []
  if (!Buffer.isBuffer(buf) && !(buf instanceof Uint8Array)) return peers
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
  for (let i = 0; i + 6 <= b.length; i += 6) {
    const ip = `${b[i]}.${b[i + 1]}.${b[i + 2]}.${b[i + 3]}`
    const port = b.readUInt16BE(i + 4)
    if (port > 0 && port <= 65535 && isPublicIpv4(ip)) {
      peers.push(`${ip}:${port}`)
    }
  }
  return peers
}

async function announceHttpTracker(trackerUrl, infoHashBuf, peerIdBuf, leftBytes, timeoutMs = 4000) {
  const sep = trackerUrl.includes('?') ? '&' : '?'
  const qs = [
    `info_hash=${urlEncodeBinary20(infoHashBuf)}`,
    `peer_id=${urlEncodeBinary20(peerIdBuf)}`,
    'port=6881',
    'uploaded=0',
    'downloaded=0',
    `left=${Math.max(0, leftBytes)}`,
    'compact=1',
    'numwant=80',
    'event=started'
  ].join('&')

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const resp = await fetch(`${trackerUrl}${sep}${qs}`, {
      method: 'GET',
      headers: { 'User-Agent': 'KoraCinemaTorrent/1.0' },
      redirect: 'follow',
      signal: ctrl.signal
    })
    if (!resp.ok) return { peers: [], seeders: 0, leechers: 0 }
    const raw = Buffer.from(await resp.arrayBuffer())
    const parsed = decodeBencodeSpan(raw, 0).value
    const seeders = Math.max(0, Number(parsed?.complete) || 0)
    const leechers = Math.max(0, Number(parsed?.incomplete) || 0)
    let peers = []
    if (Buffer.isBuffer(parsed?.peers) || parsed?.peers instanceof Uint8Array) {
      peers = parseCompactPeers(parsed.peers)
    } else if (Array.isArray(parsed?.peers)) {
      for (const p of parsed.peers) {
        const ip = bufToStr(p?.ip).trim()
        const port = Number(p?.port) || 0
        if (port > 0 && port <= 65535 && isPublicIpv4(ip)) {
          peers.push(`${ip}:${port}`)
        }
      }
    }
    return { peers, seeders, leechers }
  } catch {
    return { peers: [], seeders: 0, leechers: 0 }
  } finally {
    clearTimeout(timer)
  }
}

async function announceUdpTracker(trackerUrl, infoHashBuf, peerIdBuf, leftBytes, timeoutMs = 3400) {
  let host = ''
  let port = 0
  try {
    const u = new URL(trackerUrl)
    host = u.hostname
    port = Number(u.port) || 80
  } catch {
    return { peers: [], seeders: 0, leechers: 0 }
  }

  let ip = host
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    try {
      const resolved = await dns.lookup(host, { family: 4 })
      ip = resolved.address
    } catch {
      return { peers: [], seeders: 0, leechers: 0 }
    }
  }
  if (!isPublicIpv4(ip)) return { peers: [], seeders: 0, leechers: 0 }

  return new Promise(resolve => {
    const sock = dgram.createSocket('udp4')
    let settled = false
    const txConnect = crypto.randomBytes(4).readUInt32BE(0)
    let txAnnounce = 0
    let step = 'connect'

    const finish = (res) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { sock.close() } catch { /* ignoré */ }
      resolve(res)
    }

    const timer = setTimeout(() => finish({ peers: [], seeders: 0, leechers: 0 }), timeoutMs)

    sock.on('error', () => finish({ peers: [], seeders: 0, leechers: 0 }))
    sock.on('message', msg => {
      if (step === 'connect') {
        if (msg.length < 16) return
        const action = msg.readUInt32BE(0)
        const rxTx = msg.readUInt32BE(4)
        if (action !== 0 || rxTx !== txConnect) return
        const connId = msg.subarray(8, 16)

        step = 'announce'
        txAnnounce = crypto.randomBytes(4).readUInt32BE(0)
        const pkt = Buffer.alloc(98)
        connId.copy(pkt, 0)
        pkt.writeUInt32BE(1, 8) // action = announce
        pkt.writeUInt32BE(txAnnounce, 12)
        infoHashBuf.copy(pkt, 16)
        peerIdBuf.copy(pkt, 36)
        pkt.writeBigUInt64BE(0n, 56) // downloaded
        pkt.writeBigUInt64BE(BigInt(Math.max(0, leftBytes)), 64) // left
        pkt.writeBigUInt64BE(0n, 72) // uploaded
        pkt.writeUInt32BE(2, 80) // event = started
        pkt.writeUInt32BE(0, 84) // IP default
        pkt.writeUInt32BE(crypto.randomBytes(4).readUInt32BE(0), 88) // key
        pkt.writeInt32BE(80, 92) // num_want
        pkt.writeUInt16BE(6881, 96) // port
        try {
          sock.send(pkt, port, ip)
        } catch {
          finish({ peers: [], seeders: 0, leechers: 0 })
        }
      } else if (step === 'announce') {
        if (msg.length < 20) return
        const action = msg.readUInt32BE(0)
        const rxTx = msg.readUInt32BE(4)
        if (action !== 1 || rxTx !== txAnnounce) return
        const leechers = msg.readUInt32BE(12)
        const seeders = msg.readUInt32BE(16)
        const peers = parseCompactPeers(msg.subarray(20))
        finish({ peers, seeders, leechers })
      }
    })

    const connectPkt = Buffer.alloc(16)
    connectPkt.writeBigUInt64BE(0x41727101980n, 0)
    connectPkt.writeUInt32BE(0, 8)
    connectPkt.writeUInt32BE(txConnect, 12)
    try {
      sock.send(connectPkt, port, ip)
    } catch {
      finish({ peers: [], seeders: 0, leechers: 0 })
    }
  })
}

async function queryDhtPeers(infoHashBuf, timeoutMs = 2800) {
  return new Promise(resolve => {
    const foundPeers = new Set()
    const queriedNodes = new Set()
    const myNodeId = crypto.randomBytes(20)
    let sock
    try {
      sock = dgram.createSocket('udp4')
    } catch {
      resolve([])
      return
    }

    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { sock.close() } catch { /* ignoré */ }
      resolve([...foundPeers])
    }

    const timer = setTimeout(finish, timeoutMs)
    sock.on('error', finish)

    const sendGetPeers = (ip, port) => {
      const key = `${ip}:${port}`
      if (queriedNodes.has(key) || queriedNodes.size > 90) return
      queriedNodes.add(key)
      const queryDict = {
        t: crypto.randomBytes(2),
        y: 'q',
        q: 'get_peers',
        a: { id: myNodeId, info_hash: infoHashBuf }
      }
      const pkt = encodeBencode(queryDict)
      try { sock.send(pkt, port, ip) } catch { /* ignoré */ }
    }

    sock.on('message', msg => {
      try {
        const res = decodeBencodeSpan(msg, 0).value
        const r = res?.r
        if (!r) return
        if (Array.isArray(r.values)) {
          for (const v of r.values) {
            for (const p of parseCompactPeers(v)) foundPeers.add(p)
          }
          if (foundPeers.size >= 35) finish()
        }
        if (Buffer.isBuffer(r.nodes) || r.nodes instanceof Uint8Array) {
          const nb = Buffer.isBuffer(r.nodes) ? r.nodes : Buffer.from(r.nodes)
          for (let i = 0; i + 26 <= nb.length; i += 26) {
            const nip = `${nb[i + 20]}.${nb[i + 21]}.${nb[i + 22]}.${nb[i + 23]}`
            const nport = nb.readUInt16BE(i + 24)
            if (nport > 0 && nport <= 65535 && isPublicIpv4(nip)) {
              sendGetPeers(nip, nport)
            }
          }
        }
      } catch { /* paquet DHT ignoré */ }
    })

    ;(async () => {
      for (const node of DHT_BOOTSTRAP_NODES) {
        try {
          const resolved = await dns.lookup(node.host, { family: 4 })
          if (isPublicIpv4(resolved.address)) sendGetPeers(resolved.address, node.port)
        } catch { /* ignoré */ }
      }
    })()
  })
}

export async function discoverSwarmPeers(manifest, timeoutMs = 4200) {
  const peerId = makePeerId()
  const httpTrackers = manifest.trackers.filter(t => t.startsWith('http://') || t.startsWith('https://')).slice(0, 12)
  const udpTrackers = manifest.trackers.filter(t => t.startsWith('udp://')).slice(0, 10)

  const tasks = [
    ...httpTrackers.map(t => announceHttpTracker(t, manifest.infoHashBuf, peerId, manifest.totalTorrentBytes, timeoutMs)),
    ...udpTrackers.map(t => announceUdpTracker(t, manifest.infoHashBuf, peerId, manifest.totalTorrentBytes, Math.min(3400, timeoutMs))),
    queryDhtPeers(manifest.infoHashBuf, Math.min(2800, timeoutMs)).then(peers => ({ peers, seeders: 0, leechers: 0 }))
  ]

  const results = await Promise.all(tasks)
  const peerSet = new Set()
  let maxSeeders = 0
  let maxLeechers = 0
  let trackersOk = 0

  for (const r of results) {
    if (r.peers?.length || r.seeders > 0) trackersOk++
    if (r.seeders > maxSeeders) maxSeeders = r.seeders
    if (r.leechers > maxLeechers) maxLeechers = r.leechers
    for (const p of (r.peers || [])) peerSet.add(p)
  }

  const peers = [...peerSet]
  const estimatedSeeds = Math.max(maxSeeders, manifest.webSeeds.length + (peers.length > 0 ? Math.min(peers.length, Math.ceil(peers.length * 0.6)) : 0))

  return {
    peers: peers.slice(0, 120),
    peersCount: peers.length,
    seedersCount: estimatedSeeds,
    leechersCount: maxLeechers,
    webSeedsCount: manifest.webSeeds.length,
    trackersResponded: trackersOk
  }
}

/* ============================================================================
   TÉLÉCHARGEMENT D'UNE TRANCHE VÉRIFIÉE (WebSeed BEP-19 OU TCP BitTorrent BEP-03)
   ============================================================================ */
function getExpectedPieceSize(manifest, pieceIdx) {
  if (pieceIdx < manifest.totalPieces - 1) return manifest.pieceLength
  const rem = manifest.totalTorrentBytes - pieceIdx * manifest.pieceLength
  return rem > 0 ? rem : manifest.pieceLength
}

function verifyPieceSha1(manifest, pieceIdx, pieceBuf) {
  const expected = manifest.piecesBuf.subarray(pieceIdx * 20, pieceIdx * 20 + 20)
  const actual = crypto.createHash('sha1').update(pieceBuf).digest()
  return actual.equals(expected)
}

async function tryFetchFromWebSeeds(manifest, fileEntry, byteStart, byteEnd, timeoutMs = 25000) {
  if (!fileEntry.webSeedUrls?.length) return null
  const expectedLen = byteEnd - byteStart
  const absStart = fileEntry.globalOffset + byteStart
  const absEnd = fileEntry.globalOffset + byteEnd

  for (const seedUrl of fileEntry.webSeedUrls) {
    if (!isSafeExternalUrl(seedUrl, ['http:', 'https:'])) continue
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    try {
      const resp = await fetch(seedUrl, {
        method: 'GET',
        headers: {
          Range: `bytes=${byteStart}-${byteEnd - 1}`,
          'User-Agent': 'KoraCinemaTorrent/1.0'
        },
        redirect: 'follow',
        signal: ctrl.signal
      })
      clearTimeout(timer)
      if (resp.status !== 206 && resp.status !== 200) continue
      const raw = Buffer.from(await resp.arrayBuffer())
      const slice = resp.status === 200 ? raw.subarray(byteStart, byteEnd) : raw
      if (slice.length !== expectedLen) continue

      // Vérifier le SHA-1 de toute pièce entière incluse dans la tranche pour garantir l'intégrité
      const firstFullPiece = Math.ceil(absStart / manifest.pieceLength)
      const endFullPiece = Math.floor(absEnd / manifest.pieceLength) - 1
      let valid = true
      for (let p = firstFullPiece; p <= endFullPiece; p++) {
        const pSize = getExpectedPieceSize(manifest, p)
        const pAbsOffset = p * manifest.pieceLength
        if (pAbsOffset >= absStart && pAbsOffset + pSize <= absEnd) {
          const localOff = pAbsOffset - absStart
          if (!verifyPieceSha1(manifest, p, slice.subarray(localOff, localOff + pSize))) {
            valid = false
            break
          }
        }
      }
      if (valid) return slice
    } catch {
      clearTimeout(timer)
    }
  }
  return null
}

export function downloadPiecesViaTcpPeers(manifest, firstPiece, lastPiece, initialPeers, timeoutMs = 42000) {
  return new Promise((resolve, reject) => {
    const peerId = makePeerId()
    const neededPieces = []
    for (let p = firstPiece; p <= lastPiece; p++) neededPieces.push(p)

    const verifiedPieces = new Map() // pieceIdx -> Buffer
    const pieceStates = new Map() // pieceIdx -> { size, buf, totalBlocks, receivedBlocks: Set<blockIdx>, inflightBlocks: Map<blockIdx, Set<peerKey>> }

    for (const p of neededPieces) {
      const size = getExpectedPieceSize(manifest, p)
      const totalBlocks = Math.ceil(size / BLOCK_SIZE)
      pieceStates.set(p, {
        size,
        buf: Buffer.alloc(size),
        totalBlocks,
        receivedBlocks: new Set(),
        inflightBlocks: new Map()
      })
    }

    const activeSockets = new Map() // peerKey -> PeerSession
    const triedPeers = new Set()
    const candidateQueue = [...new Set(initialPeers)]
    let settled = false
    let unchokedSeedsCount = 0

    const cleanup = () => {
      clearTimeout(globalTimer)
      clearInterval(pumpTimer)
      for (const sess of activeSockets.values()) {
        try { sess.socket.destroy() } catch { /* ignoré */ }
      }
      activeSockets.clear()
    }

    const fail = (msg) => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(msg))
    }

    const succeed = () => {
      if (settled) return
      settled = true
      const discovered = [...triedPeers].slice(0, 80)
      const seeds = Math.max(1, unchokedSeedsCount)
      cleanup()
      resolve({ verifiedPieces, activeSeeders: seeds, discoveredPeers: discovered })
    }

    const countRemainingBlocks = () => {
      let rem = 0
      for (const p of neededPieces) {
        if (verifiedPieces.has(p)) continue
        const st = pieceStates.get(p)
        rem += st.totalBlocks - st.receivedBlocks.size
      }
      return rem
    }

    const peerHasPiece = (sess, p) => sess.haveAll || sess.bitfieldSet.has(p)

    const requestWorkForPeer = (sess) => {
      if (settled || sess.choked || sess.destroyed) return
      const MAX_PIPELINE = 16
      const remainingTotal = countRemainingBlocks()
      const endgame = remainingTotal <= 6

      for (const p of neededPieces) {
        if (sess.inflight.size >= MAX_PIPELINE) break
        if (verifiedPieces.has(p) || !peerHasPiece(sess, p)) continue
        const st = pieceStates.get(p)

        for (let bIdx = 0; bIdx < st.totalBlocks; bIdx++) {
          if (sess.inflight.size >= MAX_PIPELINE) break
          if (st.receivedBlocks.has(bIdx)) continue
          const reqKey = `${p}:${bIdx}`
          if (sess.inflight.has(reqKey)) continue

          const holders = st.inflightBlocks.get(bIdx)
          if (holders && holders.size > 0 && !endgame) continue

          const begin = bIdx * BLOCK_SIZE
          const length = Math.min(BLOCK_SIZE, st.size - begin)
          const msg = Buffer.alloc(17)
          msg.writeUInt32BE(13, 0)
          msg[4] = 6 // request
          msg.writeUInt32BE(p, 5)
          msg.writeUInt32BE(begin, 9)
          msg.writeUInt32BE(length, 13)

          try {
            sess.socket.write(msg)
            sess.inflight.add(reqKey)
            if (!holders) st.inflightBlocks.set(bIdx, new Set([sess.key]))
            else holders.add(sess.key)
          } catch {
            return
          }
        }
      }
    }

    const releasePeerInflight = (sess) => {
      for (const reqKey of sess.inflight) {
        const [pStr, bStr] = reqKey.split(':')
        const st = pieceStates.get(Number(pStr))
        st?.inflightBlocks.get(Number(bStr))?.delete(sess.key)
      }
      sess.inflight.clear()
    }

    const connectNextPeers = () => {
      if (settled) return
      while (activeSockets.size < 26 && candidateQueue.length > 0) {
        const peerStr = candidateQueue.shift()
        if (!peerStr || triedPeers.has(peerStr)) continue
        const [ip, portStr] = peerStr.split(':')
        const port = Number(portStr)
        if (!isPublicIpv4(ip) || !port || port <= 0 || port > 65535) continue
        triedPeers.add(peerStr)
        openPeerConnection(peerStr, ip, port)
      }
    }

    const openPeerConnection = (key, ip, port) => {
      const socket = net.createConnection({ host: ip, port })
      socket.setTimeout(12000)

      const sess = {
        key,
        socket,
        handshakeDone: false,
        choked: true,
        haveAll: false,
        bitfieldSet: new Set(),
        inflight: new Set(),
        rxBuf: Buffer.alloc(0),
        utPexId: 0,
        destroyed: false
      }
      activeSockets.set(key, sess)

      const dropPeer = () => {
        if (sess.destroyed) return
        sess.destroyed = true
        if (!sess.choked) unchokedSeedsCount = Math.max(0, unchokedSeedsCount - 1)
        releasePeerInflight(sess)
        activeSockets.delete(key)
        try { socket.destroy() } catch { /* ignoré */ }
        connectNextPeers()
        for (const other of activeSockets.values()) requestWorkForPeer(other)
      }

      const connTimer = setTimeout(() => {
        if (!sess.handshakeDone) dropPeer()
      }, 3800)

      socket.on('connect', () => {
        // Handshake BitTorrent 68 octets (BEP-03 + BEP-10 Extension + BEP-06 Fast)
        const hs = Buffer.alloc(68)
        hs[0] = 19
        hs.write('BitTorrent protocol', 1, 'ascii')
        hs[25] = 0x10 // BEP-10 Extension Protocol
        hs[27] = 0x04 // BEP-06 Fast Extension
        manifest.infoHashBuf.copy(hs, 28)
        peerId.copy(hs, 48)

        // Extended Handshake BEP-10 (ut_pex = 1) + Interested (id = 2)
        const extPayload = encodeBencode({ m: { ut_pex: 1 } })
        const extMsg = Buffer.alloc(6 + extPayload.length)
        extMsg.writeUInt32BE(2 + extPayload.length, 0)
        extMsg[4] = 20
        extMsg[5] = 0
        extPayload.copy(extMsg, 6)

        const interestedMsg = Buffer.from([0, 0, 0, 1, 2])
        try {
          socket.write(Buffer.concat([hs, extMsg, interestedMsg]))
        } catch {
          dropPeer()
        }
      })

      socket.on('data', chunk => {
        if (settled || sess.destroyed) return
        sess.rxBuf = sess.rxBuf.length ? Buffer.concat([sess.rxBuf, chunk]) : chunk

        if (!sess.handshakeDone) {
          if (sess.rxBuf.length < 68) return
          clearTimeout(connTimer)
          if (sess.rxBuf[0] !== 19 || !sess.rxBuf.subarray(28, 48).equals(manifest.infoHashBuf)) {
            dropPeer()
            return
          }
          sess.handshakeDone = true
          sess.rxBuf = sess.rxBuf.subarray(68)
        }

        while (sess.rxBuf.length >= 4) {
          const msgLen = sess.rxBuf.readUInt32BE(0)
          if (msgLen === 0) {
            sess.rxBuf = sess.rxBuf.subarray(4)
            continue
          }
          if (msgLen > 2 * 1024 * 1024) {
            dropPeer()
            return
          }
          if (sess.rxBuf.length < 4 + msgLen) break

          const msgId = sess.rxBuf[4]
          const payload = sess.rxBuf.subarray(5, 4 + msgLen)
          sess.rxBuf = sess.rxBuf.subarray(4 + msgLen)

          if (msgId === 0) { // choke
            if (!sess.choked) unchokedSeedsCount = Math.max(0, unchokedSeedsCount - 1)
            sess.choked = true
            releasePeerInflight(sess)
          } else if (msgId === 1) { // unchoke
            if (sess.choked) unchokedSeedsCount++
            sess.choked = false
            requestWorkForPeer(sess)
          } else if (msgId === 4 && payload.length >= 4) { // have
            const pIdx = payload.readUInt32BE(0)
            if (pIdx >= firstPiece && pIdx <= lastPiece) {
              sess.bitfieldSet.add(pIdx)
              if (!sess.choked) requestWorkForPeer(sess)
            }
          } else if (msgId === 5) { // bitfield
            for (let p = firstPiece; p <= lastPiece; p++) {
              const byteIdx = p >> 3
              const bitIdx = 7 - (p & 7)
              if (byteIdx < payload.length && (payload[byteIdx] & (1 << bitIdx))) {
                sess.bitfieldSet.add(p)
              }
            }
            if (sess.bitfieldSet.size === 0 && payload.length >= Math.ceil(manifest.totalPieces / 8)) {
              // Ce pair ne possède aucune des pièces voulues
              dropPeer()
              return
            }
            if (!sess.choked) requestWorkForPeer(sess)
          } else if (msgId === 0x0e) { // have_all (BEP-06)
            sess.haveAll = true
            if (!sess.choked) requestWorkForPeer(sess)
          } else if (msgId === 0x0f) { // have_none (BEP-06)
            dropPeer()
            return
          } else if (msgId === 20 && payload.length >= 2) { // BEP-10 Extension (ut_pex)
            const extId = payload[0]
            try {
              const dict = decodeBencodeSpan(payload, 1).value
              if (extId === 1 && dict?.added) {
                const pexPeers = parseCompactPeers(dict.added)
                for (const np of pexPeers) {
                  if (!triedPeers.has(np)) candidateQueue.push(np)
                }
                connectNextPeers()
              }
            } catch { /* ignoré */ }
          } else if (msgId === 7 && payload.length > 8) { // piece
            const pIdx = payload.readUInt32BE(0)
            const begin = payload.readUInt32BE(4)
            const block = payload.subarray(8)
            const bIdx = Math.floor(begin / BLOCK_SIZE)
            const reqKey = `${pIdx}:${bIdx}`
            sess.inflight.delete(reqKey)

            const st = pieceStates.get(pIdx)
            if (st && !verifiedPieces.has(pIdx) && begin + block.length <= st.size) {
              st.inflightBlocks.get(bIdx)?.delete(sess.key)
              if (!st.receivedBlocks.has(bIdx)) {
                block.copy(st.buf, begin)
                st.receivedBlocks.add(bIdx)
              }

              if (st.receivedBlocks.size === st.totalBlocks) {
                if (verifyPieceSha1(manifest, pIdx, st.buf)) {
                  verifiedPieces.set(pIdx, st.buf)
                  if (verifiedPieces.size === neededPieces.length) {
                    succeed()
                    return
                  }
                } else {
                  // Pièce corrompue : réinitialiser la pièce et exclure ce pair
                  st.receivedBlocks.clear()
                  st.inflightBlocks.clear()
                  dropPeer()
                  return
                }
              }
            }
            requestWorkForPeer(sess)
          }
        }
      })

      socket.on('timeout', dropPeer)
      socket.on('error', dropPeer)
      socket.on('close', dropPeer)
    }

    const globalTimer = setTimeout(() => {
      fail(
        unchokedSeedsCount === 0
          ? 'Aucun seed actif n’a répondu à temps pour ce torrent. Vérifiez que le torrent possède des sources actives.'
          : `Téléchargement interrompu (délai dépassé : ${verifiedPieces.size}/${neededPieces.length} pièces reçues). Réessayez pour reprendre.`
      )
    }, timeoutMs)

    const pumpTimer = setInterval(() => {
      connectNextPeers()
      for (const sess of activeSockets.values()) {
        requestWorkForPeer(sess)
      }
    }, 1200)

    connectNextPeers()
    if (activeSockets.size === 0 && candidateQueue.length === 0) {
      fail('Aucun seed ou pair disponible pour ce fichier .torrent.')
    }
  })
}

function isAllowedUploadDestination(putUrl) {
  try {
    const u = new URL(String(putUrl || '').trim())
    if (u.protocol !== 'https:') return false
    const h = u.hostname.toLowerCase()
    return (
      h.endsWith('.r2.cloudflarestorage.com') ||
      h.endsWith('.supabase.co') ||
      h.endsWith('.workers.dev')
    )
  } catch {
    return false
  }
}

export async function transferTorrentRangeToStorage({
  torrentBuffer,
  fileIndex,
  partNumber = 1,
  targetPutUrl,
  contentType = 'video/mp4',
  knownPeers = []
}) {
  if (!isAllowedUploadDestination(targetPutUrl)) {
    throw new Error('URL de stockage cible non autorisée.')
  }

  const manifest = parseTorrentManifest(torrentBuffer)
  const fileEntry = manifest.files[Number(fileIndex)]
  if (!fileEntry || fileEntry.sizeBytes <= 0) {
    throw new Error('Épisode ou fichier vidéo introuvable dans ce .torrent.')
  }

  const pNum = Math.max(1, Math.min(fileEntry.totalParts, Number(partNumber) || 1))
  const byteStart = (pNum - 1) * fileEntry.partSizeBytes
  const byteEnd = Math.min(fileEntry.sizeBytes, byteStart + fileEntry.partSizeBytes)
  if (byteStart >= fileEntry.sizeBytes || byteEnd <= byteStart) {
    throw new Error('Plage d’octets hors limites pour cet épisode.')
  }

  const startedAt = Date.now()
  let sliceBuf = null
  let activeSeeders = 0
  let discoveredPeers = Array.isArray(knownPeers) ? knownPeers.filter(p => typeof p === 'string') : []

  // 1. Essai prioritaire par WebSeed direct (BEP-19) si présent dans le .torrent
  sliceBuf = await tryFetchFromWebSeeds(manifest, fileEntry, byteStart, byteEnd, 22000)
  if (sliceBuf) {
    activeSeeders = Math.max(1, fileEntry.webSeedUrls.length)
  } else {
    // 2. Téléchargement P2P direct auprès des seeds BitTorrent (TCP BEP-03 + SHA-1)
    if (discoveredPeers.length < 10) {
      const swarm = await discoverSwarmPeers(manifest, 4000)
      discoveredPeers = [...new Set([...discoveredPeers, ...swarm.peers])]
    }
    if (!discoveredPeers.length) {
      throw new Error('Aucun seed actif détecté sur les trackers pour cet épisode.')
    }

    const absStart = fileEntry.globalOffset + byteStart
    const absEnd = fileEntry.globalOffset + byteEnd
    const firstPiece = Math.floor(absStart / manifest.pieceLength)
    const lastPiece = Math.floor((absEnd - 1) / manifest.pieceLength)

    const tcpRes = await downloadPiecesViaTcpPeers(manifest, firstPiece, lastPiece, discoveredPeers, 41000)
    activeSeeders = tcpRes.activeSeeders
    discoveredPeers = [...new Set([...tcpRes.discoveredPeers, ...discoveredPeers])].slice(0, 100)

    const orderedBuffers = []
    for (let p = firstPiece; p <= lastPiece; p++) {
      const pb = tcpRes.verifiedPieces.get(p)
      if (!pb) throw new Error(`Pièce #${p} manquante après vérification.`)
      orderedBuffers.push(pb)
    }
    const combined = Buffer.concat(orderedBuffers)
    const offsetInFirst = absStart - firstPiece * manifest.pieceLength
    sliceBuf = combined.subarray(offsetInFirst, offsetInFirst + (byteEnd - byteStart))
  }

  if (!sliceBuf || sliceBuf.length !== byteEnd - byteStart) {
    throw new Error('Taille de tranche téléchargée incohérente.')
  }

  // 3. Envoi direct (Serveur -> R2 / Supabase Storage) sans repasser par le navigateur
  const putCtrl = new AbortController()
  const putTimer = setTimeout(() => putCtrl.abort(), 14000)
  let etag = ''
  try {
    const putHeaders = {
      'Content-Length': String(sliceBuf.length)
    }
    if (!targetPutUrl.includes('partNumber=')) {
      putHeaders['Content-Type'] = contentType || fileEntry.mime || 'video/mp4'
    }
    const putResp = await fetch(targetPutUrl, {
      method: 'PUT',
      headers: putHeaders,
      body: sliceBuf,
      signal: putCtrl.signal
    })
    clearTimeout(putTimer)
    if (!putResp.ok) {
      throw new Error(`Le stockage vidéo a refusé la tranche (${putResp.status}).`)
    }
    etag = (putResp.headers.get('etag') || putResp.headers.get('ETag') || `"part-${pNum}"`).trim()
  } catch (e) {
    clearTimeout(putTimer)
    throw new Error(e?.message || 'Échec du téléversement de la tranche vers le stockage vidéo.')
  }

  const elapsedSec = Math.max(0.15, (Date.now() - startedAt) / 1000)
  const speedBps = Math.round(sliceBuf.length / elapsedSec)

  return {
    ok: true,
    partNumber: pNum,
    totalParts: fileEntry.totalParts,
    etag,
    bytesUploaded: sliceBuf.length,
    totalBytes: fileEntry.sizeBytes,
    speedBps,
    activeSeeders,
    discoveredPeers
  }
}

/* ============================================================================
   GESTIONNAIRE UNIFIÉ DES ACTIONS API (`torrent-probe`, `torrent-init`, `torrent-part`, `torrent-complete`)
   Partagé entre /api/admin et /api/studio (aucun nouveau fichier dans api/).
   ============================================================================ */
export async function handleTorrentSeedAction({ req, res, action, body, ctx, isAdmin }) {
  const uid = ctx.user.id
  if (!enforceRateLimit(req, res, 'torrent_seed_ops', 2500, 15 * 60_000, uid)) return

  if (action === 'torrent-probe') {
    try {
      const b64 = String(body.torrentBase64 || '').trim()
      if (!b64) return sendJson(res, 400, { error: 'Fichier .torrent manquant.' })
      const manifest = parseTorrentManifest(Buffer.from(b64, 'base64'))
      const swarm = await discoverSwarmPeers(manifest, 4200)
      return sendJson(res, 200, {
        infoHash: manifest.infoHashHex,
        pieceLength: manifest.pieceLength,
        files: manifest.files.map(f => ({
          fileIndex: f.fileIndex,
          fileName: f.fileName,
          relPath: f.relPath,
          mime: f.mime,
          sizeBytes: f.sizeBytes,
          season: f.season,
          number: f.number,
          partSizeBytes: f.partSizeBytes,
          totalParts: f.totalParts,
          hasWebSeed: f.webSeedUrls.length > 0
        })),
        swarm
      })
    } catch (e) {
      return sendJson(res, 400, { error: e?.message || 'Impossible d’analyser les sources de ce .torrent.' })
    }
  }

  if (action === 'torrent-transfer-init') {
    try {
      const b64 = String(body.torrentBase64 || '').trim()
      if (!b64) return sendJson(res, 400, { error: 'Fichier .torrent manquant.' })
      const manifest = parseTorrentManifest(Buffer.from(b64, 'base64'))
      const fileEntry = manifest.files[Number(body.fileIndex)]
      if (!fileEntry) return sendJson(res, 400, { error: 'Épisode introuvable dans ce fichier .torrent.' })

      // Conserver l'extension vidéo même si le nom de release est très long (safeName tronque à 80 car.)
      const rawExt = (String(fileEntry.fileName).match(/\.([A-Za-z0-9]{2,4})$/) || [])[1] || 'mp4'
      const baseClean = safeName(String(fileEntry.fileName).replace(/\.[A-Za-z0-9]{2,4}$/, '')).slice(0, 60)
      const cleanName = `${baseClean}.${rawExt.toLowerCase()}`
      const objectKey = isAdmin
        ? `imports/tor-${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${cleanName}`
        : `creator/${uid}/tor-${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${cleanName}`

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
          totalParts: fileEntry.totalParts
        })
      })
      const efData = await efResp.json().catch(() => ({}))
      if (efResp.ok && Array.isArray(efData?.partUrls) && efData.partUrls.length === fileEntry.totalParts) {
        return sendJson(res, 200, {
          mode: efData.mode || (fileEntry.totalParts > 1 ? 'multipart' : 'single'),
          uploadId: efData.uploadId || '',
          partUrls: efData.partUrls,
          objectKey,
          storagePath: efData.storagePath || `r2:${objectKey}`,
          totalParts: fileEntry.totalParts,
          partSizeBytes: fileEntry.partSizeBytes,
          sizeBytes: fileEntry.sizeBytes,
          mime: fileEntry.mime
        })
      }

      // Repli stockage standard si fichier <= 50 Mo
      if (fileEntry.sizeBytes <= 50 * 1024 * 1024) {
        const { data, error } = await ctx.sb.storage.from('videos').createSignedUploadUrl(objectKey)
        if (!error && data?.signedUrl) {
          return sendJson(res, 200, {
            mode: 'single',
            uploadId: '',
            partUrls: [data.signedUrl],
            objectKey,
            storagePath: objectKey,
            totalParts: 1,
            partSizeBytes: fileEntry.sizeBytes,
            sizeBytes: fileEntry.sizeBytes,
            mime: fileEntry.mime
          })
        }
      }

      return sendJson(res, 502, { error: efData?.error || 'Impossible de préparer le stockage vidéo sur Kora.' })
    } catch (e) {
      return sendJson(res, 400, { error: e?.message || 'Erreur d’initialisation du transfert torrent.' })
    }
  }

  if (action === 'torrent-transfer-part') {
    try {
      const b64 = String(body.torrentBase64 || '').trim()
      if (!b64) return sendJson(res, 400, { error: 'Fichier .torrent manquant.' })
      const result = await transferTorrentRangeToStorage({
        torrentBuffer: Buffer.from(b64, 'base64'),
        fileIndex: Number(body.fileIndex) || 0,
        partNumber: Number(body.partNumber) || 1,
        targetPutUrl: String(body.targetPutUrl || ''),
        contentType: String(body.mime || 'video/mp4'),
        knownPeers: Array.isArray(body.knownPeers) ? body.knownPeers : []
      })
      return sendJson(res, 200, result)
    } catch (e) {
      return sendJson(res, 400, { error: e?.message || 'Échec du téléchargement de cette tranche depuis les seeds.' })
    }
  }

  if (action === 'torrent-transfer-complete') {
    try {
      const mode = String(body.mode || 'single')
      const objectKey = String(body.objectKey || '').trim()
      const storagePath = String(body.storagePath || `r2:${objectKey}`).trim()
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
          uploadId: String(body.uploadId || ''),
          parts: Array.isArray(body.parts) ? body.parts : []
        })
      })
      const efData = await efResp.json().catch(() => ({}))
      if (!efResp.ok || !efData?.ok) {
        return sendJson(res, 502, { error: efData?.error || 'Impossible de finaliser l’assemblage vidéo.' })
      }
      return sendJson(res, 200, { ok: true, storagePath: efData.storagePath || storagePath })
    } catch (e) {
      return sendJson(res, 400, { error: e?.message || 'Erreur lors de la finalisation de la vidéo.' })
    }
  }

  if (action === 'torrent-transfer-abort') {
    const objectKey = String(body.objectKey || '').trim()
    const uploadId = String(body.uploadId || '').trim()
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

  return sendJson(res, 400, { error: 'Action torrent inconnue.' })
}
