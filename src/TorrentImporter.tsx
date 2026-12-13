import { useEffect, useRef, useState } from 'react'
import { apiPost } from './api'
import { isVideoFile, matchFilesToEpisodes, probeVideoDurationMin } from './episodeMatcher'
import { parseTorrentFileClient, ParsedTorrentInfo } from './torrentParser'
import { Icon, Select } from './ui'

export type OnlinePosterOption = {
  url: string
  label: string
  source?: string
}

export type OnlineEpisodeMeta = {
  season: number
  number: number
  title: string
  synopsis?: string
  duration_min?: number
}

export type OnlineMetadataCandidate = {
  title: string
  type: 'film' | 'series' | 'doc' | 'short'
  year: number
  duration_min: number
  country: string
  director: string
  genres: string[]
  synopsis_short: string
  synopsis_long: string
  poster_url: string
  backdrop_url?: string
  episodes?: OnlineEpisodeMeta[]
  source?: string
}

export type SeedUploadState = 'idle' | 'queued' | 'downloading' | 'done' | 'error'

export type TorrentDraftEpisode = {
  idKey: string
  fileIndex: number
  selected: boolean
  season: number
  number: number
  title: string
  synopsis: string
  duration_min: number
  fileName?: string
  mime?: string
  webSeedUrl?: string
  sizeBytes?: number
  videoFile?: File | null
  uploadedStoragePath?: string
  seedState?: SeedUploadState
  seedPct?: number
  seedErr?: string
}

export type StudioTorrentApplyPayload = {
  title: string
  type: 'film' | 'series' | 'doc' | 'short'
  year: number
  duration_min: number
  country: string
  director: string
  genres: string[]
  synopsis_short: string
  synopsis_long: string
  poster_url: string
  mainWebSeedUrl?: string
  mainVideoFile?: File | null
  mainUploadedStoragePath?: string
  mainUploadedSizeBytes?: number
  mainUploadedMime?: string
  episodes: TorrentDraftEpisode[]
}

type ProbedTorrentFile = {
  fileIndex: number
  fileName: string
  relPath: string
  mime: string
  sizeBytes: number
  season: number
  number: number
  partSizeBytes: number
  totalParts: number
  hasWebSeed: boolean
}

type SwarmInfo = {
  seedersCount: number
  leechersCount: number
  peersCount: number
  webSeedsCount: number
  peers: string[]
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const chunk = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function formatSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '—'
  const gb = bytes / (1024 * 1024 * 1024)
  if (gb >= 1) return `${gb.toFixed(2)} Go`
  const mb = bytes / (1024 * 1024)
  if (mb >= 1) return `${mb.toFixed(mb < 10 ? 1 : 0)} Mo`
  return `${Math.max(1, Math.round(bytes / 1024))} Ko`
}

function formatSpeed(bps: number): string {
  if (!bps || bps <= 0) return ''
  const mbps = bps / (1024 * 1024)
  if (mbps >= 1) return `${mbps.toFixed(1)} Mo/s`
  return `${Math.max(1, Math.round(bps / 1024))} Ko/s`
}

function putFileWithProgress(url: string, file: File, onPct: (pct: number) => void): Promise<boolean> {
  return new Promise(resolve => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', url, true)
    xhr.setRequestHeader('Content-Type', file.type || 'video/mp4')
    xhr.upload.onprogress = ev => {
      if (ev.lengthComputable && ev.total > 0) {
        onPct(Math.min(99, Math.round((ev.loaded / ev.total) * 100)))
      }
    }
    xhr.onload = () => resolve(xhr.status >= 200 && xhr.status < 300)
    xhr.onerror = () => resolve(false)
    xhr.send(file)
  })
}

export function TorrentAndMetadataImporter({
  mode,
  availableGenres,
  onAdminImported,
  onStudioApply,
  onStudioPublished
}: {
  mode: 'admin' | 'studio'
  availableGenres?: { id: number; name: string }[]
  onAdminImported?: (msg: string) => void
  onStudioApply?: (payload: StudioTorrentApplyPayload) => void
  onStudioPublished?: (saved: { title: string; status: string }) => void
}) {
  const endpointBase = mode === 'admin' ? '/api/admin' : '/api/studio'

  const [torrentInfo, setTorrentInfo] = useState<ParsedTorrentInfo | null>(null)
  const [torrentBase64, setTorrentBase64] = useState('')
  const [torrentFileName, setTorrentFileName] = useState('')
  const [probedFiles, setProbedFiles] = useState<ProbedTorrentFile[]>([])
  const [swarm, setSwarm] = useState<SwarmInfo | null>(null)
  const [probingSeeds, setProbingSeeds] = useState(false)
  const [autoSeedUpload, setAutoSeedUpload] = useState(true)

  const [seedTransferRunning, setSeedTransferRunning] = useState(false)
  const [liveSpeedBps, setLiveSpeedBps] = useState(0)
  const [liveActiveSeeds, setLiveActiveSeeds] = useState(0)
  const [autoPublishPending, setAutoPublishPending] = useState(false)

  // Film principal téléchargé via seed
  const [filmSeedState, setFilmSeedState] = useState<SeedUploadState>('idle')
  const [filmSeedPct, setFilmSeedPct] = useState(0)
  const [filmUploadedPath, setFilmUploadedPath] = useState('')
  const [filmUploadedSize, setFilmUploadedSize] = useState(0)
  const [filmUploadedMime, setFilmUploadedMime] = useState('video/mp4')

  const [searchQuery, setSearchQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [mirroringUrl, setMirroringUrl] = useState('')
  const [candidates, setCandidates] = useState<OnlineMetadataCandidate[]>([])
  const [posters, setPosters] = useState<OnlinePosterOption[]>([])

  const [title, setTitle] = useState('')
  const [contentType, setContentType] = useState<'film' | 'series' | 'doc' | 'short'>('film')
  const [year, setYear] = useState(new Date().getFullYear())
  const [durationMin, setDurationMin] = useState(95)
  const [country, setCountry] = useState('Mali')
  const [director, setDirector] = useState('')
  const [selectedGenreNames, setSelectedGenreNames] = useState<string[]>(['Drame'])
  const [synShort, setSynShort] = useState('')
  const [synLong, setSynLong] = useState('')
  const [posterUrl, setPosterUrl] = useState('')
  const [mainWebSeedUrl, setMainWebSeedUrl] = useState('')
  const [mainVideoFile, setMainVideoFile] = useState<File | null>(null)
  const [episodes, setEpisodes] = useState<TorrentDraftEpisode[]>([])
  const [publishNow, setPublishNow] = useState(true)

  const [busyMsg, setBusyMsg] = useState('')
  const [uploadPct, setUploadPct] = useState(0)
  const [err, setErr] = useState('')
  const [okMsg, setOkMsg] = useState('')

  const torrentInputRef = useRef<HTMLInputElement>(null)
  const videoInputRef = useRef<HTMLInputElement>(null)
  const coverInputRef = useRef<HTMLInputElement>(null)
  const cancelSeedRef = useRef(false)
  const knownPeersRef = useRef<string[]>([])
  const episodesRef = useRef<TorrentDraftEpisode[]>([])
  episodesRef.current = episodes

  useEffect(() => {
    return () => { cancelSeedRef.current = true }
  }, [])

  // Publication automatique dès que le transfert seed se termine si l'utilisateur a déjà cliqué sur Publier
  useEffect(() => {
    if (!autoPublishPending || seedTransferRunning) return
    setAutoPublishPending(false)
    if (mode === 'admin') {
      submitAdminImport()
    } else {
      submitDirectStudioPublish()
    }
  }, [autoPublishPending, seedTransferRunning])

  const mergeEpisodesWithOnline = (
    baseTorrent: ParsedTorrentInfo | null,
    serverFiles: ProbedTorrentFile[],
    onlineEps?: OnlineEpisodeMeta[]
  ): TorrentDraftEpisode[] => {
    const onlineMap = new Map<string, OnlineEpisodeMeta>()
    ;(onlineEps || []).forEach(e => {
      onlineMap.set(`${e.season}:${e.number}`, e)
    })

    if (serverFiles.length > 0 && (baseTorrent?.inferredType === 'series' || serverFiles.length > 1)) {
      return serverFiles.map((sf, idx) => {
        const hit = onlineMap.get(`${sf.season}:${sf.number}`)
        const clientEp = baseTorrent?.episodes.find(e => e.fileName === sf.fileName) || baseTorrent?.episodes[idx]
        return {
          idKey: `tep-${sf.fileIndex}-${sf.season}-${sf.number}`,
          fileIndex: sf.fileIndex,
          selected: true,
          season: sf.season,
          number: sf.number,
          title: hit?.title || clientEp?.title || `Épisode ${sf.number}`,
          synopsis: hit?.synopsis || '',
          duration_min: hit?.duration_min || clientEp?.duration_min || 42,
          fileName: sf.fileName,
          mime: sf.mime,
          webSeedUrl: clientEp?.webSeedUrl || '',
          sizeBytes: sf.sizeBytes,
          videoFile: null,
          seedState: 'idle',
          seedPct: 0
        }
      })
    }

    if (baseTorrent && baseTorrent.episodes.length > 0) {
      return baseTorrent.episodes.map((te, idx) => {
        const hit = onlineMap.get(`${te.season}:${te.number}`)
        return {
          idKey: `tep-${idx}-${te.season}-${te.number}`,
          fileIndex: idx,
          selected: true,
          season: te.season,
          number: te.number,
          title: hit?.title || te.title || `Épisode ${te.number}`,
          synopsis: hit?.synopsis || '',
          duration_min: hit?.duration_min || te.duration_min || 42,
          fileName: te.fileName,
          mime: 'video/mp4',
          webSeedUrl: te.webSeedUrl || '',
          sizeBytes: te.sizeBytes,
          videoFile: null,
          seedState: 'idle',
          seedPct: 0
        }
      })
    }

    if (onlineEps && onlineEps.length > 0) {
      return onlineEps.slice(0, 60).map((oe, idx) => ({
        idKey: `oep-${idx}-${oe.season}-${oe.number}`,
        fileIndex: -1,
        selected: true,
        season: oe.season,
        number: oe.number,
        title: oe.title || `Épisode ${oe.number}`,
        synopsis: oe.synopsis || '',
        duration_min: oe.duration_min || 42,
        videoFile: null,
        seedState: 'idle',
        seedPct: 0
      }))
    }

    return []
  }

  const applyCandidate = async (
    cand: OnlineMetadataCandidate,
    baseTorrent: ParsedTorrentInfo | null,
    serverFiles: ProbedTorrentFile[],
    alreadyMirroredPoster?: string
  ) => {
    setTitle(cand.title || baseTorrent?.cleanTitle || '')
    const isSeries = baseTorrent ? (baseTorrent.inferredType === 'series' || serverFiles.length > 1) : cand.type === 'series'
    setContentType(isSeries ? 'series' : (cand.type || 'film'))
    setYear(cand.year || baseTorrent?.year || new Date().getFullYear())
    setDurationMin(cand.duration_min || (isSeries ? 42 : 95))
    if (cand.country) setCountry(cand.country)
    if (cand.director) setDirector(cand.director)
    if (Array.isArray(cand.genres) && cand.genres.length) setSelectedGenreNames(cand.genres.slice(0, 4))
    setSynLong(cand.synopsis_long || '')
    setSynShort(cand.synopsis_short || (cand.synopsis_long || '').slice(0, 175))

    setEpisodes(prev => {
      const merged = mergeEpisodesWithOnline(baseTorrent, serverFiles, cand.episodes)
      if (!merged.length) return prev
      // Préserver l'état de téléchargement seed et les vidéos déjà uploadées sur Kora !
      return merged.map(ep => {
        const old = prev.find(
          p => (p.fileIndex >= 0 && p.fileIndex === ep.fileIndex) || (p.season === ep.season && p.number === ep.number)
        )
        if (!old) return ep
        return {
          ...ep,
          selected: old.selected,
          videoFile: old.videoFile || ep.videoFile,
          uploadedStoragePath: old.uploadedStoragePath,
          seedState: old.seedState,
          seedPct: old.seedPct,
          seedErr: old.seedErr
        }
      })
    })

    if (alreadyMirroredPoster) {
      setPosterUrl(alreadyMirroredPoster)
    } else if (cand.poster_url) {
      await chooseOnlinePoster(cand.poster_url)
    }
  }

  const runOnlineSearch = async (
    qRaw: string,
    tHint: string,
    baseTorrent: ParsedTorrentInfo | null,
    serverFiles: ProbedTorrentFile[]
  ) => {
    const q = qRaw.trim()
    if (!q) return
    setSearching(true)
    const res = await apiPost<{
      metadata?: OnlineMetadataCandidate
      posters?: OnlinePosterOption[]
      candidates?: OnlineMetadataCandidate[]
      error?: string
    }>(`${endpointBase}?action=search-metadata`, { query: q, typeHint: tHint })
    setSearching(false)

    if (!res.ok || !res.data?.metadata) return
    setPosters(res.data.posters || [])
    setCandidates(res.data.candidates || [])
    await applyCandidate(res.data.metadata, baseTorrent, serverFiles, res.data.metadata.poster_url)
  }

  // Téléchargement d'un fichier du .torrent (épisode ou film) via ses seeds et upload direct sur Kora (R2/Supabase)
  const transferSingleFileFromSeeds = async (
    b64: string,
    fileIndex: number,
    onProgress: (pct: number, speedBps: number, activeSeeds: number) => void
  ): Promise<{ ok: boolean; storagePath?: string; sizeBytes?: number; mime?: string; error?: string }> => {
    const initRes = await apiPost<{
      mode?: string
      uploadId?: string
      partUrls?: string[]
      objectKey?: string
      storagePath?: string
      totalParts?: number
      sizeBytes?: number
      mime?: string
      error?: string
    }>(`${endpointBase}?action=torrent-transfer-init`, {
      torrentBase64: b64,
      fileIndex
    })

    if (!initRes.ok || !initRes.data?.partUrls?.length || !initRes.data.storagePath) {
      return { ok: false, error: initRes.data?.error || 'Impossible d’initialiser le stockage vidéo sur Kora.' }
    }

    const { mode: upMode, uploadId, partUrls, objectKey, storagePath, sizeBytes, mime } = initRes.data
    const completedParts: { partNumber: number; etag: string }[] = []
    let transferredBytes = 0
    const totalBytes = Math.max(1, Number(sizeBytes) || 1)

    for (let i = 0; i < partUrls.length; i++) {
      if (cancelSeedRef.current) {
        if (upMode === 'multipart' && objectKey && uploadId) {
          apiPost(`${endpointBase}?action=torrent-transfer-abort`, { objectKey, uploadId }).catch(() => {})
        }
        return { ok: false, error: 'Transfert mis en pause.' }
      }

      const partNumber = i + 1
      let partOk = false
      let lastErr = ''

      // Jusqu'à 2 tentatives automatiques par tranche en cas de fluctuation d'un seed
      for (let attempt = 0; attempt < 2 && !partOk; attempt++) {
        const partRes = await apiPost<{
          ok?: boolean
          etag?: string
          bytesUploaded?: number
          speedBps?: number
          activeSeeders?: number
          discoveredPeers?: string[]
          error?: string
        }>(`${endpointBase}?action=torrent-transfer-part`, {
          torrentBase64: b64,
          fileIndex,
          partNumber,
          targetPutUrl: partUrls[i],
          mime: mime || 'video/mp4',
          knownPeers: knownPeersRef.current
        })

        if (partRes.ok && partRes.data?.ok && partRes.data.etag) {
          partOk = true
          completedParts.push({ partNumber, etag: partRes.data.etag })
          transferredBytes += Number(partRes.data.bytesUploaded || 0)
          if (Array.isArray(partRes.data.discoveredPeers) && partRes.data.discoveredPeers.length) {
            knownPeersRef.current = partRes.data.discoveredPeers
          }
          const pct = Math.min(98, Math.max(2, Math.round((transferredBytes / totalBytes) * 100)))
          onProgress(pct, Number(partRes.data.speedBps || 0), Number(partRes.data.activeSeeders || 1))
        } else {
          lastErr = partRes.data?.error || 'Aucun seed actif n’a fourni cette tranche.'
        }
      }

      if (!partOk) {
        if (upMode === 'multipart' && objectKey && uploadId) {
          apiPost(`${endpointBase}?action=torrent-transfer-abort`, { objectKey, uploadId }).catch(() => {})
        }
        return { ok: false, error: lastErr }
      }
    }

    const compRes = await apiPost<{ ok?: boolean; storagePath?: string; error?: string }>(
      `${endpointBase}?action=torrent-transfer-complete`,
      {
        mode: upMode,
        objectKey,
        storagePath,
        uploadId,
        parts: completedParts
      }
    )

    if (!compRes.ok || !compRes.data?.ok) {
      return { ok: false, error: compRes.data?.error || 'Impossible de finaliser la vidéo sur Kora.' }
    }

    onProgress(100, 0, liveActiveSeeds)
    return {
      ok: true,
      storagePath: compRes.data.storagePath || storagePath,
      sizeBytes: Number(sizeBytes) || 0,
      mime: mime || 'video/mp4'
    }
  }

  const startSeedTransferPipeline = async (
    b64Override?: string,
    filesOverride?: ProbedTorrentFile[],
    isSeriesOverride?: boolean
  ) => {
    const b64 = b64Override || torrentBase64
    const pFiles = filesOverride || probedFiles
    const isSeriesMode = isSeriesOverride !== undefined ? isSeriesOverride : contentType === 'series'
    if (!b64 || !pFiles.length) return

    cancelSeedRef.current = false
    setSeedTransferRunning(true)
    setErr('')

    if (!isSeriesMode) {
      const mainTarget = pFiles[0]
      setFilmSeedState('downloading')
      setFilmSeedPct(3)
      const res = await transferSingleFileFromSeeds(b64, mainTarget.fileIndex, (pct, speed, seeds) => {
        setFilmSeedPct(pct)
        if (speed > 0) setLiveSpeedBps(speed)
        if (seeds > 0) setLiveActiveSeeds(seeds)
      })
      if (res.ok && res.storagePath) {
        setFilmSeedState('done')
        setFilmSeedPct(100)
        setFilmUploadedPath(res.storagePath)
        setFilmUploadedSize(res.sizeBytes || mainTarget.sizeBytes)
        setFilmUploadedMime(res.mime || mainTarget.mime)
      } else {
        setFilmSeedState('error')
        if (!cancelSeedRef.current) setErr(res.error || 'Téléchargement via les seeds impossible pour ce film.')
      }
      setSeedTransferRunning(false)
      setLiveSpeedBps(0)
      return
    }

    // Mode Série : marquer tous les épisodes sélectionnés non encore uploadés en file d'attente
    setEpisodes(prev =>
      prev.map(ep =>
        ep.selected && !ep.uploadedStoragePath && !ep.videoFile && ep.fileIndex >= 0
          ? { ...ep, seedState: 'queued', seedPct: 0, seedErr: undefined }
          : ep
      )
    )

    // Parcourir séquentiellement chaque épisode sélectionné du .torrent
    const queueSnapshot = episodesRef.current.length
      ? episodesRef.current
      : pFiles.map(sf => ({
          idKey: `tep-${sf.fileIndex}-${sf.season}-${sf.number}`,
          fileIndex: sf.fileIndex,
          selected: true,
          season: sf.season,
          number: sf.number,
          title: `Épisode ${sf.number}`,
          synopsis: '',
          duration_min: 42,
          uploadedStoragePath: undefined,
          videoFile: null
        }))

    for (const item of queueSnapshot) {
      if (cancelSeedRef.current) break
      const latestEp = episodesRef.current.find(e => e.fileIndex === item.fileIndex)
      if (latestEp && (!latestEp.selected || latestEp.uploadedStoragePath || latestEp.videoFile)) {
        continue
      }
      if (item.fileIndex < 0) continue

      setEpisodes(prev =>
        prev.map(ep =>
          ep.fileIndex === item.fileIndex
            ? { ...ep, seedState: 'downloading', seedPct: 3, seedErr: undefined }
            : ep
        )
      )

      const res = await transferSingleFileFromSeeds(b64, item.fileIndex, (pct, speed, seeds) => {
        if (speed > 0) setLiveSpeedBps(speed)
        if (seeds > 0) setLiveActiveSeeds(seeds)
        setEpisodes(prev =>
          prev.map(ep => (ep.fileIndex === item.fileIndex ? { ...ep, seedState: 'downloading', seedPct: pct } : ep))
        )
      })

      if (res.ok && res.storagePath) {
        setEpisodes(prev =>
          prev.map(ep =>
            ep.fileIndex === item.fileIndex
              ? {
                  ...ep,
                  uploadedStoragePath: res.storagePath,
                  sizeBytes: res.sizeBytes || ep.sizeBytes,
                  mime: res.mime || ep.mime,
                  seedState: 'done',
                  seedPct: 100,
                  seedErr: undefined
                }
              : ep
          )
        )
      } else {
        setEpisodes(prev =>
          prev.map(ep =>
            ep.fileIndex === item.fileIndex
              ? { ...ep, seedState: 'error', seedErr: res.error || 'Seed indisponible' }
              : ep
          )
        )
        if (cancelSeedRef.current) break
      }
    }

    setSeedTransferRunning(false)
    setLiveSpeedBps(0)
  }

  const stopSeedTransfer = () => {
    cancelSeedRef.current = true
    setAutoPublishPending(false)
    setSeedTransferRunning(false)
    setLiveSpeedBps(0)
  }

  const handleTorrentFile = async (file?: File | null) => {
    if (!file) return
    cancelSeedRef.current = true
    setErr('')
    setOkMsg('')
    setSwarm(null)
    setProbedFiles([])
    setFilmSeedState('idle')
    setFilmSeedPct(0)
    setFilmUploadedPath('')

    try {
      const buf = await file.arrayBuffer()
      const b64 = arrayBufferToBase64(buf)
      const parsed = await parseTorrentFileClient(file)

      setTorrentBase64(b64)
      setTorrentFileName(file.name)
      setTorrentInfo(parsed)
      setSearchQuery(parsed.cleanTitle)
      setTitle(parsed.cleanTitle)
      setYear(parsed.year)
      setContentType(parsed.inferredType)
      setMainWebSeedUrl(parsed.mainWebSeedUrl || '')

      if (parsed.inferredType === 'series' && parsed.episodes.length) {
        const initEps = mergeEpisodesWithOnline(parsed, [], [])
        setEpisodes(initEps)
        episodesRef.current = initEps
      } else {
        setEpisodes([])
        episodesRef.current = []
      }

      // Lancer en parallèle : 1) recherche affiche + synopsis en ligne, 2) détection des seeds + téléchargement/upload direct !
      setProbingSeeds(true)
      const probePromise = apiPost<{
        infoHash?: string
        files?: ProbedTorrentFile[]
        swarm?: SwarmInfo
        error?: string
      }>(`${endpointBase}?action=torrent-probe`, { torrentBase64: b64 })

      const searchPromise = runOnlineSearch(parsed.cleanTitle, parsed.inferredType, parsed, [])

      const probeRes = await probePromise
      setProbingSeeds(false)

      let serverFiles: ProbedTorrentFile[] = []
      if (probeRes.ok && probeRes.data?.files?.length) {
        serverFiles = probeRes.data.files
        setProbedFiles(serverFiles)
        const sw = probeRes.data.swarm || { seedersCount: 0, leechersCount: 0, peersCount: 0, webSeedsCount: 0, peers: [] }
        setSwarm(sw)
        knownPeersRef.current = sw.peers || []
        setLiveActiveSeeds(sw.seedersCount || sw.peersCount || sw.webSeedsCount || 0)

        const isSeriesDetected = parsed.inferredType === 'series' || serverFiles.length > 1
        if (isSeriesDetected) {
          setContentType('series')
          setEpisodes(prev => {
            const aligned = serverFiles.map((sf, idx) => {
              const existing = prev.find(p => p.season === sf.season && p.number === sf.number) || prev[idx]
              return {
                idKey: `tep-${sf.fileIndex}-${sf.season}-${sf.number}`,
                fileIndex: sf.fileIndex,
                selected: existing ? existing.selected : true,
                season: sf.season,
                number: sf.number,
                title: existing?.title || `Épisode ${sf.number}`,
                synopsis: existing?.synopsis || '',
                duration_min: existing?.duration_min || 42,
                fileName: sf.fileName,
                mime: sf.mime,
                webSeedUrl: existing?.webSeedUrl || '',
                sizeBytes: sf.sizeBytes,
                videoFile: null,
                seedState: 'idle' as SeedUploadState,
                seedPct: 0
              }
            })
            episodesRef.current = aligned
            return aligned
          })
        }

        // Si le téléchargement automatique via seeds est actif et qu'il y a des seeds ou WebSeeds, on démarre immédiatement l'upload vers Kora !
        const hasSources = (sw.peersCount > 0 || sw.webSeedsCount > 0 || sw.seedersCount > 0)
        if (autoSeedUpload && hasSources) {
          startSeedTransferPipeline(b64, serverFiles, isSeriesDetected)
        }
      } else if (!probeRes.ok) {
        setErr(probeRes.data?.error || 'Impossible d’interroger les trackers de ce .torrent.')
      }

      await searchPromise
    } catch (e: any) {
      setProbingSeeds(false)
      setErr(e?.message || 'Impossible de lire ce fichier .torrent.')
    }
  }

  const chooseOnlinePoster = async (rawUrl: string) => {
    if (!rawUrl) return
    if (rawUrl.includes('/storage/v1/object/public/posters/')) {
      setPosterUrl(rawUrl)
      return
    }
    setMirroringUrl(rawUrl)
    setErr('')
    const res = await apiPost<{ poster_url?: string; error?: string }>(`${endpointBase}?action=mirror-poster`, { url: rawUrl })
    setMirroringUrl('')
    if (res.ok && res.data?.poster_url) {
      setPosterUrl(res.data.poster_url)
    } else {
      setErr(res.data?.error || 'Impossible de récupérer cette affiche. Essayez une autre couverture.')
    }
  }

  const uploadLocalCover = async (file?: File | null) => {
    if (!file) return
    setErr('')
    setMirroringUrl('local')
    const sign = await apiPost<{ signedUrl?: string; publicUrl?: string; error?: string }>(
      `${endpointBase}?action=sign-upload`,
      {
        bucket: 'posters',
        fileName: file.name,
        mime: file.type || 'image/jpeg',
        sizeBytes: file.size,
        ...(mode === 'admin' ? { folder: 'imports', kind: 'poster' } : { prefix: 'poster' })
      }
    )
    if (!sign.ok || !sign.data?.signedUrl || !sign.data?.publicUrl) {
      setMirroringUrl('')
      setErr(sign.data?.error || 'Impossible de téléverser cette image de couverture.')
      return
    }
    const ok = await putFileWithProgress(sign.data.signedUrl, file, () => {})
    setMirroringUrl('')
    if (ok) setPosterUrl(sign.data.publicUrl)
    else setErr('Échec de l’envoi de l’image.')
  }

  const handleVideoFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || !fileList.length) return
    const valid = Array.from(fileList).filter(isVideoFile)
    if (!valid.length) {
      setErr('Sélectionnez des fichiers vidéo compatibles (MP4, MKV, WebM ou MOV).')
      return
    }
    setErr('')

    if (contentType !== 'series') {
      const f = valid[0]
      setMainVideoFile(f)
      const dur = await probeVideoDurationMin(f)
      if (dur) setDurationMin(dur)
      return
    }

    if (!episodes.length) {
      const created: TorrentDraftEpisode[] = valid.map((f, idx) => ({
        idKey: `vep-${idx + 1}`,
        fileIndex: -1,
        selected: true,
        season: 1,
        number: idx + 1,
        title: `Épisode ${idx + 1}`,
        synopsis: '',
        duration_min: 42,
        fileName: f.name,
        sizeBytes: f.size,
        videoFile: f
      }))
      setEpisodes(created)
      return
    }

    const assignments = matchFilesToEpisodes(
      valid,
      episodes.map(e => ({ idKey: e.idKey, season: e.season, number: e.number, title: e.title })),
      { allowCreateExtra: true }
    )

    setEpisodes(prev => {
      const next = [...prev]
      for (const a of assignments) {
        if (a.targetIdKey) {
          const idx = next.findIndex(x => x.idKey === a.targetIdKey)
          if (idx >= 0) next[idx] = { ...next[idx], videoFile: a.file, sizeBytes: a.file.size, seedState: 'done', seedPct: 100 }
        } else {
          next.push({
            idKey: `extra-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            fileIndex: -1,
            selected: true,
            season: a.inferredSeason,
            number: a.inferredNumber,
            title: a.inferredTitle,
            synopsis: '',
            duration_min: 42,
            fileName: a.file.name,
            sizeBytes: a.file.size,
            videoFile: a.file,
            seedState: 'done',
            seedPct: 100
          })
        }
      }
      return next
    })
  }

  const toggleGenreName = (g: string) => {
    setSelectedGenreNames(prev => prev.includes(g) ? prev.filter(x => x !== g) : [...prev, g])
  }

  const submitStudioPrefill = () => {
    if (!title.trim()) {
      setErr('Indiquez le titre de l’œuvre avant de continuer.')
      return
    }
    onStudioApply?.({
      title: title.trim(),
      type: contentType,
      year,
      duration_min: durationMin,
      country: country.trim() || 'Mali',
      director: director.trim(),
      genres: selectedGenreNames,
      synopsis_short: (synShort.trim() || synLong.trim()).slice(0, 180),
      synopsis_long: synLong.trim() || synShort.trim(),
      poster_url: posterUrl,
      mainWebSeedUrl: mainWebSeedUrl || undefined,
      mainVideoFile,
      mainUploadedStoragePath: filmUploadedPath || undefined,
      mainUploadedSizeBytes: filmUploadedSize || undefined,
      mainUploadedMime: filmUploadedMime || undefined,
      episodes: episodes.filter(e => e.selected)
    })
    setOkMsg('Fiche, couverture et vidéos téléchargées via les seeds transférées dans Kora Studio !')
  }

  const submitDirectStudioPublish = async () => {
    if (!title.trim()) {
      setErr('Indiquez le titre du film ou de la série.')
      return
    }
    if (publishNow && !posterUrl) {
      setErr('Choisissez une page de couverture (affiche 2:3) avant de publier.')
      return
    }
    if (seedTransferRunning) {
      setAutoPublishPending(true)
      return
    }

    setErr('')
    setBusyMsg('Enregistrement et publication sur votre chaîne Kora…')
    setUploadPct(92)

    const selectedEps = episodes.filter(e => e.selected)
    const saveRes = await apiPost<{ id?: number; error?: string }>('/api/studio?action=save-title', {
      title: title.trim(),
      type: contentType,
      year,
      duration_min: durationMin,
      country: country.trim() || 'Mali',
      original_language: 'fr',
      age_rating: 'Tous',
      synopsis_short: (synShort.trim() || synLong.trim()).slice(0, 180),
      synopsis_long: synLong.trim() || synShort.trim(),
      director: director.trim(),
      genres: selectedGenreNames,
      status: publishNow ? 'published' : 'draft',
      rights_scope: 'world',
      access_tier: 'free',
      poster_url: posterUrl,
      backdrop_url: posterUrl,
      mainWebSeedUrl: mainWebSeedUrl || undefined,
      mainVideoAsset: filmUploadedPath
        ? { storage_path: filmUploadedPath, size_bytes: filmUploadedSize, mime: filmUploadedMime }
        : undefined,
      episodes: contentType === 'series'
        ? selectedEps.map((ep, idx) => ({
            localId: ep.idKey || `ep-${idx}`,
            season: ep.season,
            number: ep.number,
            title: ep.title,
            synopsis: ep.synopsis,
            duration_min: ep.duration_min,
            intro_end_sec: 75,
            webSeedUrl: ep.webSeedUrl || undefined,
            sizeBytes: ep.sizeBytes || 0,
            videoAsset: ep.uploadedStoragePath
              ? { storage_path: ep.uploadedStoragePath, size_bytes: ep.sizeBytes || 0, mime: ep.mime || 'video/mp4' }
              : undefined
          }))
        : []
    })

    setBusyMsg('')
    if (!saveRes.ok || !saveRes.data?.id) {
      setErr(saveRes.data?.error || 'Impossible de publier cette œuvre sur Kora Studio.')
      return
    }
    setUploadPct(100)
    setOkMsg(`« ${title.trim()} » et ses épisodes ont été mis en ligne sur Kora !`)
    onStudioPublished?.({ title: title.trim(), status: publishNow ? 'published' : 'draft' })
  }

  const submitAdminImport = async () => {
    if (!title.trim()) {
      setErr('Indiquez le titre du film ou de la série.')
      return
    }
    if (publishNow && !posterUrl) {
      setErr('Choisissez une page de couverture (affiche 2:3) ou décochez « Publier immédiatement ».')
      return
    }
    if (seedTransferRunning) {
      setAutoPublishPending(true)
      return
    }

    // Si des épisodes du torrent n'ont pas encore été téléchargés via les seeds (et qu'il y a un .torrent chargé), les télécharger maintenant !
    const selectedEps = episodes.filter(e => e.selected)
    const needsSeedRun =
      Boolean(torrentBase64 && probedFiles.length) &&
      (contentType === 'series'
        ? selectedEps.some(e => !e.uploadedStoragePath && !e.videoFile && e.fileIndex >= 0)
        : !filmUploadedPath && !mainVideoFile)

    if (needsSeedRun) {
      setAutoPublishPending(true)
      await startSeedTransferPipeline()
      return
    }

    setErr('')
    setOkMsg('')
    setBusyMsg('Création de la fiche et association des épisodes uploadés…')
    setUploadPct(15)

    const genreIds = (availableGenres || [])
      .filter(g => selectedGenreNames.some(sn => sn.toLowerCase() === g.name.toLowerCase()))
      .map(g => g.id)

    const commitRes = await apiPost<{
      id?: number
      episodesCount?: number
      createdEpisodes?: { sourceIndex: number; episodeId: number; season: number; number: number }[]
      error?: string
    }>('/api/admin?action=import-commit', {
      mode: 'single_title',
      status: publishNow ? 'published' : 'draft',
      country: country.trim() || 'Mali',
      original_language: 'fr',
      age_rating: 'Tous',
      genres: genreIds,
      item: {
        title: title.trim(),
        type: contentType,
        year,
        duration_min: durationMin,
        director: director.trim() || 'Cinéma & Séries',
        synopsis_short: (synShort.trim() || synLong.trim()).slice(0, 180),
        synopsis_long: synLong.trim() || synShort.trim(),
        poster_url: posterUrl,
        backdrop_url: posterUrl,
        mainWebSeedUrl: filmUploadedPath ? undefined : (mainWebSeedUrl || undefined)
      },
      selectedEpisodes: contentType === 'series'
        ? selectedEps.map(ep => ({
            season: ep.season,
            number: ep.number,
            title: ep.title,
            synopsis: ep.synopsis,
            duration_min: ep.duration_min,
            webSeedUrl: ep.uploadedStoragePath ? undefined : (ep.webSeedUrl || undefined),
            sizeBytes: ep.sizeBytes || 0
          }))
        : []
    })

    if (!commitRes.ok || !commitRes.data?.id) {
      setBusyMsg('')
      setUploadPct(0)
      setErr(commitRes.data?.error || 'Impossible de créer la fiche sur Kora.')
      return
    }

    const createdTitleId = commitRes.data.id
    const createdEps = commitRes.data.createdEpisodes || []
    let registeredCount = 0

    // 1. Associer les vidéos déjà téléchargées directement depuis les seeds sur le stockage Kora
    if (contentType !== 'series' && filmUploadedPath) {
      await apiPost('/api/admin?action=register-video', {
        title_id: createdTitleId,
        storage_path: filmUploadedPath,
        size_bytes: filmUploadedSize,
        mime: filmUploadedMime
      })
      registeredCount++
    } else if (contentType === 'series') {
      for (let idx = 0; idx < selectedEps.length; idx++) {
        const ep = selectedEps[idx]
        if (!ep.uploadedStoragePath) continue
        const mapped = createdEps.find(ce => ce.sourceIndex === idx)
        if (mapped?.episodeId) {
          await apiPost('/api/admin?action=register-video', {
            episode_id: mapped.episodeId,
            storage_path: ep.uploadedStoragePath,
            size_bytes: ep.sizeBytes || 0,
            mime: ep.mime || 'video/mp4'
          })
          registeredCount++
        }
      }
    }

    // 2. Téléverser aussi d'éventuels fichiers locaux ajoutés manuellement
    const localQueue: { file: File; target: { title_id?: number; episode_id?: number }; label: string }[] = []
    if (contentType !== 'series' && mainVideoFile && !filmUploadedPath) {
      localQueue.push({ file: mainVideoFile, target: { title_id: createdTitleId }, label: title.trim() })
    } else if (contentType === 'series') {
      selectedEps.forEach((ep, idx) => {
        if (!ep.videoFile || ep.uploadedStoragePath) return
        const mapped = createdEps.find(ce => ce.sourceIndex === idx)
        if (mapped?.episodeId) {
          localQueue.push({
            file: ep.videoFile,
            target: { episode_id: mapped.episodeId },
            label: `S${ep.season} · Ép. ${ep.number}`
          })
        }
      })
    }

    for (let i = 0; i < localQueue.length; i++) {
      const task = localQueue[i]
      setBusyMsg(`Téléversement local (${i + 1}/${localQueue.length}) : ${task.label}…`)
      const sign = await apiPost<{ signedUrl?: string; path?: string; error?: string }>(
        '/api/admin?action=sign-upload',
        {
          bucket: 'videos',
          folder: 'imports',
          kind: 'torrent',
          fileName: task.file.name,
          mime: task.file.type || 'video/mp4',
          sizeBytes: task.file.size
        }
      )
      if (!sign.ok || !sign.data?.signedUrl || !sign.data?.path) {
        setBusyMsg('')
        setErr(sign.data?.error || `Échec de préparation vidéo pour ${task.label}.`)
        return
      }
      const ok = await putFileWithProgress(sign.data.signedUrl, task.file, pct => {
        const overall = Math.round(((i + pct / 100) / localQueue.length) * 100)
        setUploadPct(Math.max(15, overall))
      })
      if (!ok) {
        setBusyMsg('')
        setErr(`Le téléversement de ${task.label} a été interrompu.`)
        return
      }
      await apiPost('/api/admin?action=register-video', {
        ...task.target,
        storage_path: sign.data.path,
        size_bytes: task.file.size,
        mime: task.file.type || 'video/mp4'
      })
      registeredCount++
    }

    setBusyMsg('')
    setUploadPct(100)
    const summary = `« ${title.trim()} » est en ligne sur Kora avec ${registeredCount} vidéo${registeredCount > 1 ? 's' : ''} téléchargée${registeredCount > 1 ? 's' : ''} et hébergée${registeredCount > 1 ? 's' : ''} sur la plateforme !`
    setOkMsg(summary)
    onAdminImported?.(summary)
  }

  const genreChoices = (availableGenres && availableGenres.length
    ? availableGenres.map(g => g.name)
    : ['Drame', 'Comédie', 'Action', 'Thriller', 'Famille', 'Documentaire', 'Historique', 'Romance', 'Musique']
  )

  const selectedEpisodesCount = episodes.filter(e => e.selected).length
  const completedEpisodesCount = episodes.filter(e => e.selected && (e.uploadedStoragePath || e.videoFile)).length
  const totalSeedPct = contentType === 'series'
    ? (selectedEpisodesCount > 0
        ? Math.round(
            episodes
              .filter(e => e.selected)
              .reduce((acc, e) => acc + (e.uploadedStoragePath || e.videoFile ? 100 : (e.seedPct || 0)), 0) /
              selectedEpisodesCount
          )
        : 0)
    : (filmUploadedPath || mainVideoFile ? 100 : filmSeedPct)

  return (
    <div className="torrent-importer">
      {/* Étape A : Fichier .torrent + Recherche automatique en ligne */}
      <div className="torrent-drop-grid">
        <div
          className="torrent-dropzone"
          onDragOver={e => e.preventDefault()}
          onDrop={e => {
            e.preventDefault()
            const f = e.dataTransfer.files?.[0]
            if (f) handleTorrentFile(f)
          }}
          onClick={() => torrentInputRef.current?.click()}
        >
          <input
            ref={torrentInputRef}
            type="file"
            accept=".torrent,application/x-bittorrent"
            hidden
            onChange={e => {
              handleTorrentFile(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          <span className="torrent-drop-ico"><Icon n="magnet" s={24} /></span>
          <strong>{torrentFileName || 'Déposer ou choisir un fichier .torrent'}</strong>
          <small className="mu">
            {torrentInfo
              ? `${torrentInfo.inferredType === 'series' ? 'Série détectée' : 'Film détecté'} · ${torrentInfo.videoFilesCount} vidéo(s) · ${formatSize(torrentInfo.totalBytes)}`
              : 'Récupère directement les épisodes via les seeds du torrent, les téléverse sur Kora et trouve l’affiche + synopsis'}
          </small>

          {probingSeeds && (
            <span className="pill-spec" style={{ marginTop: 6 }}>Recherche des seeds actifs sur les trackers…</span>
          )}
          {!probingSeeds && swarm && (
            <span
              className={(swarm.peersCount > 0 || swarm.webSeedsCount > 0 || swarm.seedersCount > 0) ? 'pill-ok' : 'pill-spec'}
              style={{ marginTop: 6 }}
            >
              {(swarm.peersCount > 0 || swarm.webSeedsCount > 0 || swarm.seedersCount > 0)
                ? `🟢 ${Math.max(swarm.seedersCount, swarm.webSeedsCount, 1)} seed(s) actif(s) (${swarm.peersCount} pairs${swarm.webSeedsCount ? ` + ${swarm.webSeedsCount} WebSeed` : ''})`
                : 'Aucun seed public détecté pour l’instant'}
            </span>
          )}
        </div>

        <div className="torrent-search-card">
          <strong>Couverture, synopsis & options de téléchargement seed</strong>
          <label className="check-inline" style={{ fontSize: '0.86rem' }}>
            <input
              type="checkbox"
              checked={autoSeedUpload}
              onChange={e => setAutoSeedUpload(e.target.checked)}
            />
            <span>Télécharger & uploader automatiquement les vidéos via les seeds dès le chargement du .torrent</span>
          </label>

          <div className="gift-redeem-row">
            <input
              className="field"
              placeholder="Titre du film ou de la série (ex. Timbuktu, Lupin, Bama…)"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  runOnlineSearch(searchQuery, contentType, torrentInfo, probedFiles)
                }
              }}
            />
            <button
              type="button"
              className="btn p"
              disabled={searching || !searchQuery.trim()}
              onClick={() => runOnlineSearch(searchQuery, contentType, torrentInfo, probedFiles)}
            >
              <Icon n="search" s={17} />
              {searching ? 'Recherche…' : 'Rechercher affiche'}
            </button>
          </div>

          {candidates.length > 1 && (
            <div className="torrent-candidates">
              <small className="mu">Correspondances trouvées :</small>
              <div className="chips">
                {candidates.map((c, i) => (
                  <button
                    key={`${c.title}-${c.year}-${i}`}
                    type="button"
                    className={'chip' + (title === c.title && year === c.year ? ' on' : '')}
                    onClick={() => applyCandidate(c, torrentInfo, probedFiles)}
                  >
                    {c.title} ({c.year}) · {c.type === 'series' ? 'Série' : 'Film'}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Bandeau de progression en direct du téléchargement via les seeds -> stockage Kora */}
      {torrentBase64 && probedFiles.length > 0 && (
        <div className="seed-transfer-banner">
          <div className="row-between" style={{ flexWrap: 'wrap', gap: 10 }}>
            <div>
              <strong>
                {seedTransferRunning
                  ? `Téléchargement direct via les seeds & upload sur Kora en cours (${totalSeedPct} %)`
                  : totalSeedPct === 100
                    ? '✓ Toutes les vidéos du torrent ont été téléchargées via les seeds et uploadées sur Kora !'
                    : 'Prêt à télécharger les vidéos contenues dans le .torrent directement via les seeds'}
              </strong>
              <div className="mu" style={{ fontSize: '0.84rem', marginTop: 3 }}>
                {seedTransferRunning && (
                  <>
                    {liveActiveSeeds > 0 && <span>{liveActiveSeeds} seed(s) connecté(s) · </span>}
                    {liveSpeedBps > 0 && <span>Vitesse : <strong>{formatSpeed(liveSpeedBps)}</strong> · </span>}
                  </>
                )}
                {contentType === 'series'
                  ? `${completedEpisodesCount} / ${selectedEpisodesCount} épisode(s) prêt(s) sur le stockage Kora`
                  : filmUploadedPath
                    ? `Film complet (${formatSize(filmUploadedSize)}) prêt sur le stockage Kora`
                    : `Taille : ${formatSize(probedFiles[0]?.sizeBytes || 0)}`}
              </div>
            </div>

            <div className="btns flush">
              {seedTransferRunning ? (
                <button type="button" className="btn" onClick={stopSeedTransfer}>
                  <Icon n="pause" s={16} />
                  Pause
                </button>
              ) : totalSeedPct < 100 ? (
                <button
                  type="button"
                  className="btn p"
                  onClick={() => startSeedTransferPipeline()}
                >
                  <Icon n="down" s={16} />
                  {totalSeedPct > 0 ? 'Reprendre via les seeds' : 'Télécharger & uploader via les seeds'}
                </button>
              ) : null}
            </div>
          </div>

          <div className="dl-progress-track" style={{ marginTop: 10 }}>
            <div className="dl-progress-fill" style={{ width: `${totalSeedPct}%` }} />
          </div>
        </div>
      )}

      {/* Galerie de pages de couverture trouvées en ligne */}
      <div className="torrent-cover-section">
        <div className="torrent-cover-preview">
          {posterUrl ? (
            <img src={posterUrl} alt={title || 'Aperçu couverture'} />
          ) : (
            <div className="torrent-cover-empty">
              <Icon n="image" s={28} />
              <span>Aucune affiche sélectionnée</span>
            </div>
          )}
          <button type="button" className="btn small-full-btn" onClick={() => coverInputRef.current?.click()}>
            <Icon n="upload" s={15} />
            {mirroringUrl === 'local' ? 'Envoi…' : 'Image depuis l’appareil'}
          </button>
          <input
            ref={coverInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            hidden
            onChange={e => uploadLocalCover(e.target.files?.[0])}
          />
        </div>

        <div className="torrent-cover-gallery-wrap">
          <div className="row-between">
            <strong>Pages de couverture trouvées en ligne {posters.length > 0 ? `(${posters.length})` : ''}</strong>
            {mirroringUrl && mirroringUrl !== 'local' && <small className="mu">Importation de l’affiche sur Kora…</small>}
          </div>
          {posters.length > 0 ? (
            <div className="torrent-poster-grid">
              {posters.map((p, idx) => (
                <button
                  key={`${p.url}-${idx}`}
                  type="button"
                  className={'torrent-poster-choice' + (posterUrl === p.url ? ' on' : '')}
                  onClick={() => chooseOnlinePoster(p.url)}
                  title={p.label}
                >
                  <img src={p.url} alt={p.label} loading="lazy" />
                  <span>{p.label}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="mu" style={{ marginTop: 8 }}>
              Déposez un fichier <code>.torrent</code> ou lancez une recherche ci-dessus pour afficher automatiquement les couvertures disponibles.
            </p>
          )}
        </div>
      </div>

      {/* Métadonnées & Liste des épisodes extraits du torrent */}
      {(title || torrentInfo || candidates.length > 0) && (
        <div className="form" style={{ marginTop: 18 }}>
          <div className="inline">
            <label>Titre de l’œuvre
              <input className="field" value={title} onChange={e => setTitle(e.target.value)} placeholder="Titre officiel" />
            </label>
            <label>Format
              <Select
                value={contentType}
                onChange={e => setContentType(e.target.value as 'film' | 'series' | 'doc' | 'short')}
              >
                <option value="film">Long-métrage (Film)</option>
                <option value="series">Série (Saisons & Épisodes)</option>
                <option value="doc">Documentaire</option>
                <option value="short">Court-métrage</option>
              </Select>
            </label>
          </div>

          <div className="inline">
            <label>Année
              <input className="field" type="number" value={year} onChange={e => setYear(Number(e.target.value) || 2025)} />
            </label>
            <label>Durée moyenne (min)
              <input className="field" type="number" value={durationMin} onChange={e => setDurationMin(Number(e.target.value) || 45)} />
            </label>
            <label>Pays d’origine
              <input className="field" value={country} onChange={e => setCountry(e.target.value)} />
            </label>
            <label>Réalisation / Création
              <input className="field" value={director} onChange={e => setDirector(e.target.value)} placeholder="Nom du réalisateur" />
            </label>
          </div>

          <div>
            <small className="mu">Genres</small>
            <div className="chips" style={{ marginTop: 6 }}>
              {genreChoices.map(g => (
                <button
                  key={g}
                  type="button"
                  className={'chip' + (selectedGenreNames.includes(g) ? ' on' : '')}
                  onClick={() => toggleGenreName(g)}
                >
                  {g}
                </button>
              ))}
            </div>
          </div>

          <label>Synopsis complet
            <textarea
              className="field"
              rows={4}
              value={synLong}
              onChange={e => {
                setSynLong(e.target.value)
                if (!synShort) setSynShort(e.target.value.slice(0, 175))
              }}
              placeholder="Résumé de l’histoire…"
            />
          </label>

          {/* Épisodes / Vidéos récupérés directement depuis le .torrent */}
          <div className="torrent-video-box">
            <div className="row-between" style={{ flexWrap: 'wrap', gap: 10 }}>
              <div>
                <strong>
                  <Icon n="magnet" s={17} />{' '}
                  {contentType === 'series'
                    ? `Épisodes contenus dans le torrent (${completedEpisodesCount}/${selectedEpisodesCount} uploadés sur Kora)`
                    : 'Vidéo du film contenue dans le torrent'}
                </strong>
                <p className="mu" style={{ margin: '4px 0 0' }}>
                  {contentType === 'series'
                    ? 'Chaque épisode coché est téléchargé directement depuis les seeds du torrent puis stocké sur Kora.'
                    : 'Le film est téléchargé directement depuis les seeds du torrent puis stocké sur Kora.'}
                </p>
              </div>
              <div className="btns flush">
                {contentType === 'series' && episodes.length > 1 && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      const allOn = episodes.every(e => e.selected)
                      setEpisodes(list => list.map(e => ({ ...e, selected: !allOn })))
                    }}
                  >
                    {episodes.every(e => e.selected) ? 'Tout décocher' : 'Tout cocher'}
                  </button>
                )}
                <button type="button" className="btn" onClick={() => videoInputRef.current?.click()} title="Option de secours si un torrent privé n’a aucun seed">
                  <Icon n="folder" s={16} />
                  Fichier local (secours)
                </button>
              </div>
              <input
                ref={videoInputRef}
                type="file"
                accept="video/*,.mkv,.m4v"
                multiple={contentType === 'series'}
                hidden
                onChange={e => handleVideoFilesSelected(e.target.files)}
              />
            </div>

            {contentType !== 'series' && (
              <div className="torrent-file-status-row">
                {filmUploadedPath ? (
                  <div className="torrent-file-pill">
                    <Icon n="check" s={16} />
                    <span>✓ Film téléchargé via les seeds et uploadé sur Kora ({formatSize(filmUploadedSize)})</span>
                  </div>
                ) : filmSeedState === 'downloading' ? (
                  <div style={{ display: 'grid', gap: 6 }}>
                    <span className="pill-accent">Téléchargement via les seeds en cours · {filmSeedPct} %</span>
                    <div className="dl-progress-track"><div className="dl-progress-fill" style={{ width: `${filmSeedPct}%` }} /></div>
                  </div>
                ) : mainVideoFile ? (
                  <div className="torrent-file-pill">
                    <Icon n="check" s={16} />
                    <span>{mainVideoFile.name} ({formatSize(mainVideoFile.size)}) prêt</span>
                  </div>
                ) : probedFiles[0] ? (
                  <small className="mu">Fichier détecté dans le torrent : <strong>{probedFiles[0].fileName}</strong> ({formatSize(probedFiles[0].sizeBytes)})</small>
                ) : null}
              </div>
            )}

            {contentType === 'series' && episodes.length > 0 && (
              <div className="torrent-ep-list">
                {episodes.map((ep, idx) => (
                  <div key={ep.idKey} className="torrent-ep-card">
                    <div className="torrent-ep-row">
                      <input
                        type="checkbox"
                        checked={ep.selected}
                        onChange={e => {
                          const checked = e.target.checked
                          setEpisodes(list => list.map((x, i) => i === idx ? { ...x, selected: checked } : x))
                        }}
                        aria-label={`Inclure S${ep.season} E${ep.number}`}
                      />
                      <span className="pill-spec">S{ep.season} · Ép. {ep.number}</span>
                      <input
                        className="field"
                        value={ep.title}
                        onChange={e => {
                          const v = e.target.value
                          setEpisodes(list => list.map((x, i) => i === idx ? { ...x, title: v } : x))
                        }}
                      />
                      <span
                        className={
                          ep.uploadedStoragePath || ep.videoFile
                            ? 'pill-ok'
                            : ep.seedState === 'downloading'
                              ? 'pill-accent'
                              : ep.seedState === 'error'
                                ? 'err-pill'
                                : 'mu'
                        }
                        style={{ fontSize: 12, whiteSpace: 'nowrap' }}
                      >
                        {ep.uploadedStoragePath
                          ? `✓ Uploadé (${formatSize(ep.sizeBytes || 0)})`
                          : ep.videoFile
                            ? `✓ Local (${formatSize(ep.videoFile.size)})`
                            : ep.seedState === 'downloading'
                              ? `Seed · ${ep.seedPct || 0} %`
                              : ep.seedState === 'queued'
                                ? `En attente (${formatSize(ep.sizeBytes || 0)})`
                                : ep.seedState === 'error'
                                  ? (ep.seedErr || 'Seed lent')
                                  : formatSize(ep.sizeBytes || 0)}
                      </span>
                    </div>
                    {ep.seedState === 'downloading' && (
                      <div className="dl-progress-track" style={{ marginTop: 6 }}>
                        <div className="dl-progress-fill" style={{ width: `${ep.seedPct || 3}%` }} />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <label className="check-inline">
            <input type="checkbox" checked={publishNow} onChange={e => setPublishNow(e.target.checked)} />
            <span>Publier immédiatement dans le catalogue Kora dès que l’upload des épisodes est terminé</span>
          </label>

          {autoPublishPending && seedTransferRunning && (
            <div className="status-box">
              Publication automatique activée : la série sera mise en ligne dès la fin du téléchargement des épisodes restants ({totalSeedPct} %)…
            </div>
          )}

          {busyMsg && (
            <div className="status-box">
              <div className="row-between">
                <span>{busyMsg}</span>
                <strong>{uploadPct}%</strong>
              </div>
              <div className="dl-progress-track" style={{ marginTop: 8 }}>
                <div className="dl-progress-fill" style={{ width: `${uploadPct}%` }} />
              </div>
            </div>
          )}

          {err && <p className="err-msg">{err}</p>}
          {okMsg && <p className="status-box">{okMsg}</p>}

          <div className="btns">
            {mode === 'admin' ? (
              <button
                type="button"
                className="btn p"
                disabled={Boolean(busyMsg) || autoPublishPending}
                onClick={submitAdminImport}
              >
                <Icon n="upload" s={18} />
                {autoPublishPending
                  ? `Publication auto à la fin (${totalSeedPct} %)…`
                  : seedTransferRunning
                    ? 'Publier automatiquement dès la fin du téléchargement seed'
                    : 'Enregistrer et publier sur Kora'}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn p"
                  disabled={Boolean(busyMsg) || autoPublishPending}
                  onClick={submitDirectStudioPublish}
                >
                  <Icon n="upload" s={18} />
                  {autoPublishPending
                    ? `Publication auto à la fin (${totalSeedPct} %)…`
                    : seedTransferRunning
                      ? 'Publier automatiquement dès la fin du téléchargement seed'
                      : 'Publier directement sur ma chaîne Kora'}
                </button>
                <button type="button" className="btn" onClick={submitStudioPrefill}>
                  <Icon n="edit" s={17} />
                  Ouvrir dans l’assistant détaillé
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
