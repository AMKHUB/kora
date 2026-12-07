import { useRef, useState } from 'react'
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

export type TorrentDraftEpisode = {
  idKey: string
  season: number
  number: number
  title: string
  synopsis: string
  duration_min: number
  fileName?: string
  webSeedUrl?: string
  sizeBytes?: number
  videoFile?: File | null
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
  episodes: TorrentDraftEpisode[]
}

function formatSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '—'
  const gb = bytes / (1024 * 1024 * 1024)
  if (gb >= 1) return `${gb.toFixed(2)} Go`
  const mb = bytes / (1024 * 1024)
  return `${Math.max(1, Math.round(mb))} Mo`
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
  onStudioApply
}: {
  mode: 'admin' | 'studio'
  availableGenres?: { id: number; name: string }[]
  onAdminImported?: (msg: string) => void
  onStudioApply?: (payload: StudioTorrentApplyPayload) => void
}) {
  const endpointBase = mode === 'admin' ? '/api/admin' : '/api/studio'

  const [torrentInfo, setTorrentInfo] = useState<ParsedTorrentInfo | null>(null)
  const [torrentFileName, setTorrentFileName] = useState('')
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

  const mergeEpisodesWithOnline = (
    baseTorrent: ParsedTorrentInfo | null,
    onlineEps?: OnlineEpisodeMeta[]
  ): TorrentDraftEpisode[] => {
    const onlineMap = new Map<string, OnlineEpisodeMeta>()
    ;(onlineEps || []).forEach(e => {
      onlineMap.set(`${e.season}:${e.number}`, e)
    })

    if (baseTorrent && baseTorrent.episodes.length > 0) {
      return baseTorrent.episodes.map((te, idx) => {
        const hit = onlineMap.get(`${te.season}:${te.number}`)
        return {
          idKey: `tep-${idx}-${te.season}-${te.number}`,
          season: te.season,
          number: te.number,
          title: hit?.title || te.title || `Épisode ${te.number}`,
          synopsis: hit?.synopsis || '',
          duration_min: hit?.duration_min || te.duration_min || 42,
          fileName: te.fileName,
          webSeedUrl: te.webSeedUrl || '',
          sizeBytes: te.sizeBytes,
          videoFile: null
        }
      })
    }

    if (onlineEps && onlineEps.length > 0) {
      return onlineEps.slice(0, 60).map((oe, idx) => ({
        idKey: `oep-${idx}-${oe.season}-${oe.number}`,
        season: oe.season,
        number: oe.number,
        title: oe.title || `Épisode ${oe.number}`,
        synopsis: oe.synopsis || '',
        duration_min: oe.duration_min || 42,
        videoFile: null
      }))
    }

    return []
  }

  const applyCandidate = async (cand: OnlineMetadataCandidate, baseTorrent: ParsedTorrentInfo | null, alreadyMirroredPoster?: string) => {
    setTitle(cand.title || baseTorrent?.cleanTitle || '')
    setContentType(baseTorrent?.inferredType === 'series' ? 'series' : (cand.type || 'film'))
    setYear(cand.year || baseTorrent?.year || new Date().getFullYear())
    setDurationMin(cand.duration_min || (baseTorrent?.inferredType === 'series' ? 42 : 95))
    if (cand.country) setCountry(cand.country)
    if (cand.director) setDirector(cand.director)
    if (Array.isArray(cand.genres) && cand.genres.length) setSelectedGenreNames(cand.genres.slice(0, 4))
    setSynLong(cand.synopsis_long || '')
    setSynShort(cand.synopsis_short || (cand.synopsis_long || '').slice(0, 175))

    setEpisodes(prev => {
      const merged = mergeEpisodesWithOnline(baseTorrent, cand.episodes)
      if (!merged.length) return prev
      // Préserver les fichiers vidéo déjà attachés par l'utilisateur
      return merged.map(ep => {
        const old = prev.find(p => p.season === ep.season && p.number === ep.number)
        return old?.videoFile ? { ...ep, videoFile: old.videoFile } : ep
      })
    })

    if (alreadyMirroredPoster) {
      setPosterUrl(alreadyMirroredPoster)
    } else if (cand.poster_url) {
      await chooseOnlinePoster(cand.poster_url)
    }
  }

  const runOnlineSearch = async (qRaw: string, tHint: string, baseTorrent: ParsedTorrentInfo | null) => {
    const q = qRaw.trim()
    if (!q) return
    setSearching(true)
    setErr('')
    const res = await apiPost<{
      metadata?: OnlineMetadataCandidate
      posters?: OnlinePosterOption[]
      candidates?: OnlineMetadataCandidate[]
      error?: string
    }>(`${endpointBase}?action=search-metadata`, { query: q, typeHint: tHint })
    setSearching(false)

    if (!res.ok || !res.data?.metadata) {
      setErr(res.data?.error || 'Aucun résultat trouvé en ligne pour ce titre. Vous pouvez modifier les champs manuellement.')
      return
    }
    setPosters(res.data.posters || [])
    setCandidates(res.data.candidates || [])
    await applyCandidate(res.data.metadata, baseTorrent, res.data.metadata.poster_url)
  }

  const handleTorrentFile = async (file?: File | null) => {
    if (!file) return
    setErr('')
    setOkMsg('')
    try {
      const parsed = await parseTorrentFileClient(file)
      setTorrentFileName(file.name)
      setTorrentInfo(parsed)
      setSearchQuery(parsed.cleanTitle)
      setTitle(parsed.cleanTitle)
      setYear(parsed.year)
      setContentType(parsed.inferredType)
      setMainWebSeedUrl(parsed.mainWebSeedUrl || '')
      if (parsed.inferredType === 'series' && parsed.episodes.length) {
        setEpisodes(mergeEpisodesWithOnline(parsed, []))
      } else {
        setEpisodes([])
      }
      await runOnlineSearch(parsed.cleanTitle, parsed.inferredType, parsed)
    } catch (e: any) {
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

    // Mode série : association intelligente aux épisodes du .torrent / de la série
    if (!episodes.length) {
      const created: TorrentDraftEpisode[] = valid.map((f, idx) => ({
        idKey: `vep-${idx + 1}`,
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
          if (idx >= 0) next[idx] = { ...next[idx], videoFile: a.file, sizeBytes: a.file.size }
        } else {
          next.push({
            idKey: `extra-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            season: a.inferredSeason,
            number: a.inferredNumber,
            title: a.inferredTitle,
            synopsis: '',
            duration_min: 42,
            fileName: a.file.name,
            sizeBytes: a.file.size,
            videoFile: a.file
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
      episodes
    })
    setOkMsg('Fiche, page de couverture et épisodes transférés dans l’assistant Studio !')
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

    setErr('')
    setOkMsg('')
    setBusyMsg('Création de la fiche et des épisodes…')
    setUploadPct(5)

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
        mainWebSeedUrl: mainWebSeedUrl || undefined
      },
      selectedEpisodes: contentType === 'series'
        ? episodes.map(ep => ({
            season: ep.season,
            number: ep.number,
            title: ep.title,
            synopsis: ep.synopsis,
            duration_min: ep.duration_min,
            webSeedUrl: ep.webSeedUrl || undefined,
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

    // Téléverser les fichiers vidéo joints (film principal ou épisodes de série)
    const uploadQueue: { file: File; target: { title_id?: number; episode_id?: number }; label: string }[] = []
    if (contentType !== 'series' && mainVideoFile) {
      uploadQueue.push({ file: mainVideoFile, target: { title_id: createdTitleId }, label: title.trim() })
    } else if (contentType === 'series') {
      episodes.forEach((ep, idx) => {
        if (!ep.videoFile) return
        const mapped = createdEps.find(ce => ce.sourceIndex === idx)
        if (mapped?.episodeId) {
          uploadQueue.push({
            file: ep.videoFile,
            target: { episode_id: mapped.episodeId },
            label: `S${ep.season} · Ép. ${ep.number}`
          })
        }
      })
    }

    for (let i = 0; i < uploadQueue.length; i++) {
      const task = uploadQueue[i]
      setBusyMsg(`Téléversement vidéo (${i + 1}/${uploadQueue.length}) : ${task.label}…`)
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
        const overall = Math.round(((i + pct / 100) / uploadQueue.length) * 100)
        setUploadPct(Math.max(8, overall))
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
    }

    setBusyMsg('')
    setUploadPct(100)
    const summary = `« ${title.trim()} » a été ajouté au catalogue Kora${uploadQueue.length ? ` avec ${uploadQueue.length} vidéo(s) téléversée(s)` : ''} !`
    setOkMsg(summary)
    onAdminImported?.(summary)
  }

  const genreChoices = (availableGenres && availableGenres.length
    ? availableGenres.map(g => g.name)
    : ['Drame', 'Comédie', 'Action', 'Thriller', 'Famille', 'Documentaire', 'Historique', 'Romance', 'Musique']
  )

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
            onChange={e => handleTorrentFile(e.target.files?.[0])}
          />
          <span className="torrent-drop-ico"><Icon n="magnet" s={24} /></span>
          <strong>{torrentFileName || 'Déposer ou choisir un fichier .torrent'}</strong>
          <small className="mu">
            {torrentInfo
              ? `${torrentInfo.inferredType === 'series' ? 'Série détectée' : 'Film détecté'} · ${torrentInfo.videoFilesCount} fichier(s) vidéo · ${formatSize(torrentInfo.totalBytes)}`
              : 'Détecte automatiquement le titre, les saisons/épisodes, le synopsis et la couverture en ligne'}
          </small>
          {torrentInfo?.hasPlayableWebSeeds && (
            <span className="pill-ok" style={{ marginTop: 6 }}>Flux vidéo direct inclus dans le .torrent</span>
          )}
        </div>

        <div className="torrent-search-card">
          <strong>Rechercher la page de couverture & le synopsis en ligne</strong>
          <p className="mu">
            Recherche automatique d’affiches officielles haute définition, du résumé et de la liste des épisodes.
          </p>
          <div className="gift-redeem-row">
            <input
              className="field"
              placeholder="Titre du film ou de la série (ex. Timbuktu, Lupin, Bama…)"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  runOnlineSearch(searchQuery, contentType, torrentInfo)
                }
              }}
            />
            <button
              type="button"
              className="btn p"
              disabled={searching || !searchQuery.trim()}
              onClick={() => runOnlineSearch(searchQuery, contentType, torrentInfo)}
            >
              <Icon n="search" s={17} />
              {searching ? 'Recherche…' : 'Rechercher'}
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
                    onClick={() => applyCandidate(c, torrentInfo)}
                  >
                    {c.title} ({c.year}) · {c.type === 'series' ? 'Série' : 'Film'}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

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

      {/* Métadonnées modifiables */}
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

          {/* Téléversement des fichiers vidéo (Film ou Série) */}
          <div className="torrent-video-box">
            <div className="row-between" style={{ flexWrap: 'wrap', gap: 10 }}>
              <div>
                <strong>
                  <Icon n="upload" s={17} />{' '}
                  {contentType === 'series'
                    ? `Fichiers vidéo des épisodes (${episodes.filter(e => e.videoFile || e.webSeedUrl).length}/${episodes.length} prêts)`
                    : 'Fichier vidéo du film à téléverser sur Kora'}
                </strong>
                <p className="mu" style={{ margin: '4px 0 0' }}>
                  {contentType === 'series'
                    ? 'Sélectionnez tous les épisodes vidéo de votre dossier torrent en une seule fois : ils sont triés et associés automatiquement (S01E01, S01E02…).'
                    : 'Joignez le fichier vidéo (.mp4, .mkv, .webm, .mov) pour l’héberger et le diffuser directement sur Kora.'}
                </p>
              </div>
              <button type="button" className="btn" onClick={() => videoInputRef.current?.click()}>
                <Icon n="folder" s={17} />
                {contentType === 'series' ? 'Joindre les vidéos des épisodes' : (mainVideoFile ? 'Changer la vidéo' : 'Choisir le fichier vidéo')}
              </button>
              <input
                ref={videoInputRef}
                type="file"
                accept="video/*,.mkv,.m4v"
                multiple={contentType === 'series'}
                hidden
                onChange={e => handleVideoFilesSelected(e.target.files)}
              />
            </div>

            {contentType !== 'series' && (mainVideoFile || mainWebSeedUrl) && (
              <div className="torrent-file-pill">
                <Icon n="check" s={16} />
                <span>
                  {mainVideoFile
                    ? `${mainVideoFile.name} (${formatSize(mainVideoFile.size)}) prêt à être téléversé`
                    : 'Flux direct issu du .torrent prêt pour la lecture'}
                </span>
              </div>
            )}

            {contentType === 'series' && episodes.length > 0 && (
              <div className="torrent-ep-list">
                {episodes.map((ep, idx) => (
                  <div key={ep.idKey} className="torrent-ep-row">
                    <span className="pill-spec">S{ep.season} · Ép. {ep.number}</span>
                    <input
                      className="field"
                      value={ep.title}
                      onChange={e => {
                        const v = e.target.value
                        setEpisodes(list => list.map((x, i) => i === idx ? { ...x, title: v } : x))
                      }}
                    />
                    <span className={ep.videoFile || ep.webSeedUrl ? 'pill-ok' : 'mu'} style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                      {ep.videoFile
                        ? `✓ ${ep.videoFile.name.slice(0, 24)}`
                        : ep.webSeedUrl
                          ? '✓ Flux direct'
                          : ep.fileName
                            ? `Attendu : ${ep.fileName.slice(0, 24)}`
                            : 'Vidéo non jointe'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {mode === 'admin' && (
            <label className="check-inline">
              <input type="checkbox" checked={publishNow} onChange={e => setPublishNow(e.target.checked)} />
              <span>Publier immédiatement sur Kora dès la fin du téléversement</span>
            </label>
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
              <button type="button" className="btn p" disabled={Boolean(busyMsg)} onClick={submitAdminImport}>
                <Icon n="upload" s={18} />
                {busyMsg ? 'Importation & téléversement…' : 'Ajouter et téléverser sur la plateforme'}
              </button>
            ) : (
              <button type="button" className="btn p" onClick={submitStudioPrefill}>
                <Icon n="check" s={18} />
                Utiliser cette couverture, ce synopsis et ces vidéos
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
