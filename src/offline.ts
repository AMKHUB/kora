import { useCallback, useEffect, useState } from 'react'
import { apiPost } from './api'
import type { Item } from './store'

export type OfflineSubtitleTrack = {
  id: number
  language_code: string
  language_label: string
  vtt_content: string
  offset_ms: number
  source: string
}

export type OfflineRecord = {
  downloadKey: string
  accountId: string
  titleId: number
  seasonNum?: number
  episodeNum?: number
  title: string
  episodeTitle?: string
  posterDataUrl?: string
  mime: string
  sizeBytes: number
  chunkCount: number
  subtitles: OfflineSubtitleTrack[]
  itemSnapshot: Item
  downloadedAt: number
  expiresAt: number
}

type OfflineChunkRecord = {
  id: string
  downloadKey: string
  index: number
  iv: Uint8Array
  cipher: ArrayBuffer
}

export type ActiveDownloadJob = {
  downloadKey: string
  accountId: string
  titleId: number
  seasonNum?: number
  episodeNum?: number
  title: string
  episodeTitle?: string
  pct: number
  downloadedBytes: number
  totalBytes: number
  status: 'preparing' | 'downloading'
}

const DB_NAME = 'kora-offline-db'
const DB_VERSION = 1
const MASTER_KEY_ID = 'device-aes-gcm-256'
const CHUNK_SIZE = 4 * 1024 * 1024 // Blocs chiffrés de 4 Mo
const DEFAULT_TTL_MS = 30 * 86_400_000 // 30 jours hors connexion

let dbPromise: Promise<IDBDatabase> | null = null
const activeJobs = new Map<string, ActiveDownloadJob>()
const jobControllers = new Map<string, AbortController>()
const listeners = new Set<() => void>()

function emitChange() {
  listeners.forEach(fn => {
    try { fn() } catch { /* ignoré */ }
  })
}

export function subscribeOfflineChanges(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function buildDownloadKey(titleId: number, seasonNum?: number, episodeNum?: number): string {
  if (episodeNum && episodeNum > 0) {
    return `${titleId}:s${seasonNum || 1}:e${episodeNum}`
  }
  return `${titleId}:main`
}

export function formatBytesMo(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 Mo'
  const mb = bytes / (1024 * 1024)
  if (mb >= 1024) return `${(mb / 1024).toFixed(2).replace('.', ',')} Go`
  if (mb >= 10) return `${Math.round(mb)} Mo`
  return `${mb.toFixed(1).replace('.', ',')} Mo`
}

function isOfflineStorageSupported(): boolean {
  return typeof indexedDB !== 'undefined' && typeof crypto !== 'undefined' && Boolean(crypto.subtle)
}

function openOfflineDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    if (!isOfflineStorageSupported()) {
      reject(new Error('Le stockage hors connexion n’est pas disponible sur cet appareil.'))
      return
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('keys')) {
        db.createObjectStore('keys')
      }
      if (!db.objectStoreNames.contains('records')) {
        db.createObjectStore('records', { keyPath: 'downloadKey' })
      }
      if (!db.objectStoreNames.contains('chunks')) {
        const chunkStore = db.createObjectStore('chunks', { keyPath: 'id' })
        chunkStore.createIndex('by_download', 'downloadKey', { unique: false })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => {
      dbPromise = null
      reject(req.error || new Error('Impossible d’ouvrir l’espace hors connexion.'))
    }
  })
  return dbPromise
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function idbTxDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error || new Error('Opération interrompue.'))
  })
}

async function getOrCreateDeviceKey(db: IDBDatabase): Promise<CryptoKey> {
  const readTx = db.transaction('keys', 'readonly')
  const existing = await idbReq<CryptoKey | undefined>(readTx.objectStore('keys').get(MASTER_KEY_ID))
  if (existing) return existing

  const generated = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false, // Clé non exportable liée à l'application Kora
    ['encrypt', 'decrypt']
  )
  const writeTx = db.transaction('keys', 'readwrite')
  writeTx.objectStore('keys').put(generated, MASTER_KEY_ID)
  await idbTxDone(writeTx)
  return generated
}

async function deleteChunksForKey(db: IDBDatabase, downloadKey: string): Promise<void> {
  const tx = db.transaction('chunks', 'readwrite')
  const store = tx.objectStore('chunks')
  const idx = store.index('by_download')
  await new Promise<void>((resolve, reject) => {
    const curReq = idx.openKeyCursor(IDBKeyRange.only(downloadKey))
    curReq.onsuccess = () => {
      const cursor = curReq.result
      if (!cursor) {
        resolve()
        return
      }
      store.delete(cursor.primaryKey)
      cursor.continue()
    }
    curReq.onerror = () => reject(curReq.error)
  })
  await idbTxDone(tx)
}

async function putEncryptedChunk(
  db: IDBDatabase,
  key: CryptoKey,
  downloadKey: string,
  index: number,
  plainBytes: Uint8Array
): Promise<void> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    plainBytes as BufferSource
  )
  const tx = db.transaction('chunks', 'readwrite')
  const rec: OfflineChunkRecord = {
    id: `${downloadKey}:${index}`,
    downloadKey,
    index,
    iv,
    cipher
  }
  tx.objectStore('chunks').put(rec)
  await idbTxDone(tx)
}

async function capturePosterDataUrl(posterUrl?: string): Promise<string | undefined> {
  if (!posterUrl || posterUrl.startsWith('data:')) return posterUrl
  try {
    const resp = await fetch(posterUrl, { mode: 'cors', credentials: 'omit' })
    if (!resp.ok) return undefined
    const blob = await resp.blob()
    if (!blob.size || blob.size > 600 * 1024) return undefined
    return await new Promise<string | undefined>(resolve => {
      const reader = new FileReader()
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : undefined)
      reader.onerror = () => resolve(undefined)
      reader.readAsDataURL(blob)
    })
  } catch {
    return undefined
  }
}

export async function listOfflineRecords(accountId?: string): Promise<OfflineRecord[]> {
  if (!isOfflineStorageSupported()) return []
  try {
    const db = await openOfflineDb()
    const tx = db.transaction('records', 'readonly')
    const all = await idbReq<OfflineRecord[]>(tx.objectStore('records').getAll())
    const now = Date.now()
    const valid: OfflineRecord[] = []
    const expiredKeys: string[] = []
    for (const r of all || []) {
      if (r.expiresAt <= now) {
        expiredKeys.push(r.downloadKey)
        continue
      }
      if (!accountId || r.accountId === accountId) {
        valid.push(r)
      }
    }
    if (expiredKeys.length) {
      Promise.allSettled(expiredKeys.map(k => removeOfflineDownload(k))).catch(() => {})
    }
    return valid.sort((a, b) => b.downloadedAt - a.downloadedAt)
  } catch {
    return []
  }
}

export async function getStoredItemSnapshots(accountId?: string): Promise<Item[]> {
  const recs = await listOfflineRecords(accountId)
  const byTitle = new Map<number, Item>()
  for (const r of recs) {
    if (r.itemSnapshot && !byTitle.has(r.titleId)) {
      byTitle.set(r.titleId, {
        ...r.itemSnapshot,
        poster: r.posterDataUrl || r.itemSnapshot.poster
      })
    }
  }
  return Array.from(byTitle.values())
}

export function getActiveDownloadJobs(accountId?: string): ActiveDownloadJob[] {
  const all = Array.from(activeJobs.values())
  return accountId ? all.filter(j => j.accountId === accountId) : all
}

export function cancelOfflineDownload(downloadKey: string): void {
  const ctrl = jobControllers.get(downloadKey)
  if (ctrl) ctrl.abort()
  jobControllers.delete(downloadKey)
  activeJobs.delete(downloadKey)
  emitChange()
}

export async function removeOfflineDownload(downloadKey: string): Promise<void> {
  cancelOfflineDownload(downloadKey)
  if (!isOfflineStorageSupported()) return
  const db = await openOfflineDb()
  await deleteChunksForKey(db, downloadKey)
  const tx = db.transaction('records', 'readwrite')
  tx.objectStore('records').delete(downloadKey)
  await idbTxDone(tx)
  emitChange()
}

export async function clearAllOfflineDownloads(accountId: string): Promise<void> {
  for (const j of Array.from(activeJobs.values())) {
    if (j.accountId === accountId) cancelOfflineDownload(j.downloadKey)
  }
  const recs = await listOfflineRecords(accountId)
  for (const r of recs) {
    await removeOfflineDownload(r.downloadKey)
  }
  emitChange()
}

export async function startOfflineDownload(opts: {
  accountId: string
  item: Item
  seasonNum?: number
  episodeNum?: number
  episodeId?: number
  episodeTitle?: string
  periodEnd?: string
}): Promise<{ ok: boolean; error?: string }> {
  const { accountId, item, seasonNum, episodeNum, episodeId, episodeTitle, periodEnd } = opts
  if (!isOfflineStorageSupported()) {
    return { ok: false, error: 'Votre navigateur ne prend pas en charge l’enregistrement hors connexion.' }
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, error: 'Connectez-vous à Internet pour télécharger ce titre.' }
  }

  const downloadKey = buildDownloadKey(item.id, seasonNum, episodeNum)
  if (activeJobs.has(downloadKey)) {
    return { ok: true }
  }

  // Demander au système de préserver l'espace de stockage de l'application Kora
  try { navigator.storage?.persist?.().catch(() => {}) } catch { /* ignoré */ }
  // Précharger le lecteur vidéo pour garantir son fonctionnement immédiat en Mode Avion
  import('./player').catch(() => {})

  const ctrl = new AbortController()
  jobControllers.set(downloadKey, ctrl)
  activeJobs.set(downloadKey, {
    downloadKey,
    accountId,
    titleId: item.id,
    seasonNum: episodeNum ? (seasonNum || 1) : undefined,
    episodeNum,
    title: item.title,
    episodeTitle,
    pct: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    status: 'preparing'
  })
  emitChange()

  let db: IDBDatabase | null = null
  try {
    const playRes = await apiPost<{
      url?: string
      mime?: string | null
      subtitles?: OfflineSubtitleTrack[]
      error?: string
    }>('/api/play', {
      titleId: item.id,
      episodeId,
      seasonNum: episodeNum ? (seasonNum || 1) : undefined,
      epNum: episodeNum || undefined,
      forDownload: true
    })

    if (!playRes.ok || !playRes.data?.url) {
      throw new Error(playRes.data?.error || 'Aucune vidéo disponible au téléchargement pour ce titre.')
    }

    const streamUrl = playRes.data.url
    const declaredMime = playRes.data.mime || ''
    if (/\.m3u8(\?|$)/i.test(streamUrl) || /mpegurl/i.test(declaredMime)) {
      throw new Error('Ce titre n’est pas encore proposé en téléchargement hors connexion.')
    }

    db = await openOfflineDb()
    const key = await getOrCreateDeviceKey(db)
    await deleteChunksForKey(db, downloadKey)

    const resp = await fetch(streamUrl, { signal: ctrl.signal })
    if (!resp.ok || !resp.body) {
      throw new Error('Impossible de récupérer la vidéo. Vérifiez votre connexion et réessayez.')
    }

    const totalBytes = Number(resp.headers.get('content-length') || 0)
    const resolvedMime = declaredMime || resp.headers.get('content-type')?.split(';')[0].trim() || 'video/mp4'

    activeJobs.set(downloadKey, {
      downloadKey,
      accountId,
      titleId: item.id,
      seasonNum: episodeNum ? (seasonNum || 1) : undefined,
      episodeNum,
      title: item.title,
      episodeTitle,
      pct: 1,
      downloadedBytes: 0,
      totalBytes,
      status: 'downloading'
    })
    emitChange()

    const reader = resp.body.getReader()
    let buffer = new Uint8Array(CHUNK_SIZE)
    let bufOffset = 0
    let chunkIndex = 0
    let downloadedBytes = 0
    let lastUiTick = 0

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || !value.byteLength) continue

      downloadedBytes += value.byteLength
      let readPos = 0

      while (readPos < value.byteLength) {
        const space = CHUNK_SIZE - bufOffset
        const take = Math.min(space, value.byteLength - readPos)
        buffer.set(value.subarray(readPos, readPos + take), bufOffset)
        bufOffset += take
        readPos += take

        if (bufOffset === CHUNK_SIZE) {
          await putEncryptedChunk(db, key, downloadKey, chunkIndex, buffer)
          chunkIndex++
          buffer = new Uint8Array(CHUNK_SIZE)
          bufOffset = 0
        }
      }

      const now = Date.now()
      if (now - lastUiTick >= 140) {
        lastUiTick = now
        const pct = totalBytes > 0
          ? Math.min(99, Math.max(1, Math.round((downloadedBytes / totalBytes) * 100)))
          : Math.min(95, 10 + chunkIndex * 6)
        const cur = activeJobs.get(downloadKey)
        if (cur) {
          activeJobs.set(downloadKey, { ...cur, pct, downloadedBytes, totalBytes })
          emitChange()
        }
      }
    }

    if (bufOffset > 0) {
      await putEncryptedChunk(db, key, downloadKey, chunkIndex, buffer.subarray(0, bufOffset))
      chunkIndex++
    }

    if (downloadedBytes === 0 || chunkIndex === 0) {
      throw new Error('Le fichier reçu est vide. Veuillez réessayer.')
    }

    const posterDataUrl = await capturePosterDataUrl(item.poster)
    const defaultExp = Date.now() + DEFAULT_TTL_MS
    const subEndMs = periodEnd ? new Date(periodEnd).getTime() : 0
    const expiresAt = subEndMs > Date.now() + 3_600_000 ? Math.min(defaultExp, subEndMs) : defaultExp

    const snapshot: Item = {
      ...item,
      poster: posterDataUrl || item.poster
    }

    const record: OfflineRecord = {
      downloadKey,
      accountId,
      titleId: item.id,
      seasonNum: episodeNum ? (seasonNum || 1) : undefined,
      episodeNum,
      title: item.title,
      episodeTitle,
      posterDataUrl,
      mime: resolvedMime,
      sizeBytes: downloadedBytes,
      chunkCount: chunkIndex,
      subtitles: Array.isArray(playRes.data.subtitles) ? playRes.data.subtitles : [],
      itemSnapshot: snapshot,
      downloadedAt: Date.now(),
      expiresAt
    }

    const recTx = db.transaction('records', 'readwrite')
    recTx.objectStore('records').put(record)
    await idbTxDone(recTx)

    jobControllers.delete(downloadKey)
    activeJobs.delete(downloadKey)
    emitChange()
    return { ok: true }
  } catch (err: any) {
    const aborted = ctrl.signal.aborted || err?.name === 'AbortError'
    jobControllers.delete(downloadKey)
    activeJobs.delete(downloadKey)
    if (db) {
      await deleteChunksForKey(db, downloadKey).catch(() => {})
    }
    emitChange()
    if (aborted) {
      return { ok: false, error: 'cancelled' }
    }
    const quota = err?.name === 'QuotaExceededError' || /quota|space|storage/i.test(String(err?.message || ''))
    if (quota) {
      return {
        ok: false,
        error: 'Espace insuffisant sur cet appareil. Supprimez un ancien téléchargement puis réessayez.'
      }
    }
    return {
      ok: false,
      error: err?.message || 'Le téléchargement a été interrompu. Vérifiez votre connexion.'
    }
  }
}

export async function openOfflinePlayback(
  downloadKey: string,
  accountId: string
): Promise<
  | {
      status: 'ok'
      url: string
      mime: string
      subtitles: OfflineSubtitleTrack[]
      record: OfflineRecord
      revoke: () => void
    }
  | { status: 'missing' | 'expired' | 'corrupted' }
> {
  if (!isOfflineStorageSupported()) return { status: 'missing' }
  try {
    const db = await openOfflineDb()
    const recTx = db.transaction('records', 'readonly')
    const rec = await idbReq<OfflineRecord | undefined>(recTx.objectStore('records').get(downloadKey))
    if (!rec || rec.accountId !== accountId) return { status: 'missing' }

    if (rec.expiresAt <= Date.now()) {
      await removeOfflineDownload(downloadKey).catch(() => {})
      return { status: 'expired' }
    }

    const key = await getOrCreateDeviceKey(db)
    const chTx = db.transaction('chunks', 'readonly')
    const idx = chTx.objectStore('chunks').index('by_download')
    const rawChunks = await idbReq<OfflineChunkRecord[]>(idx.getAll(IDBKeyRange.only(downloadKey)))
    if (!rawChunks || rawChunks.length !== rec.chunkCount) {
      return { status: 'corrupted' }
    }

    rawChunks.sort((a, b) => a.index - b.index)
    const plainParts: BlobPart[] = []
    for (const ch of rawChunks) {
      const plainBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: ch.iv as BufferSource },
        key,
        ch.cipher
      )
      plainParts.push(plainBuf)
    }

    const blob = new Blob(plainParts, { type: rec.mime || 'video/mp4' })
    const url = URL.createObjectURL(blob)
    return {
      status: 'ok',
      url,
      mime: rec.mime || 'video/mp4',
      subtitles: Array.isArray(rec.subtitles) ? rec.subtitles : [],
      record: rec,
      revoke: () => {
        try { URL.revokeObjectURL(url) } catch { /* ignoré */ }
      }
    }
  } catch {
    return { status: 'corrupted' }
  }
}

export function useOfflineDownloads(accountId?: string) {
  const [records, setRecords] = useState<OfflineRecord[]>([])
  const [jobs, setJobs] = useState<ActiveDownloadJob[]>(() => getActiveDownloadJobs(accountId))

  const reload = useCallback(() => {
    setJobs(getActiveDownloadJobs(accountId))
    listOfflineRecords(accountId).then(setRecords).catch(() => setRecords([]))
  }, [accountId])

  useEffect(() => {
    reload()
    return subscribeOfflineChanges(reload)
  }, [reload])

  const totalBytes = records.reduce((sum, r) => sum + (r.sizeBytes || 0), 0)

  return {
    records,
    jobs,
    totalBytes,
    reload
  }
}
