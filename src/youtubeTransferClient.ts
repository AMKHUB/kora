import { apiPost } from './api'

export type YoutubeRightsBasis = 'cc_by' | 'own_channel'

export type YoutubeTransferResult =
  | {
      ok: true
      storagePath: string
      sizeBytes: number
      mime: string
      qualityLabel: string
    }
  | {
      ok: false
      cancelled?: boolean
      error: string
    }

export async function transferYoutubeVideoToKora(
  endpointBase: '/api/admin' | '/api/studio',
  params: {
    videoId: string
    title?: string
    rightsBasis: YoutubeRightsBasis
    rightsConfirmed: boolean
  },
  onProgress?: (pct: number, speedBps: number, qualityLabel: string) => void,
  isCancelled?: () => boolean
): Promise<YoutubeTransferResult> {
  const initRes = await apiPost<{
    ok?: boolean
    mode?: string
    uploadId?: string
    partUrls?: string[]
    objectKey?: string
    storagePath?: string
    totalParts?: number
    sizeBytes?: number
    qualityLabel?: string
    streamKind?: string
    vItag?: number | null
    aItag?: number | null
    initBase64?: string
    partsPlan?: any[]
    error?: string
  }>(`${endpointBase}?action=youtube-transfer-init`, {
    videoId: params.videoId,
    title: params.title || params.videoId,
    rightsBasis: params.rightsBasis,
    rightsConfirmed: params.rightsConfirmed
  })

  if (!initRes.ok || !initRes.data?.partUrls?.length || !initRes.data.storagePath) {
    return {
      ok: false,
      error: initRes.data?.error || 'Impossible d’initialiser le transfert YouTube vers Kora.'
    }
  }

  const {
    mode = 'single',
    uploadId = '',
    partUrls,
    objectKey = '',
    storagePath,
    sizeBytes = 0,
    qualityLabel = '720p',
    streamKind = 'fmp4_mux',
    vItag,
    aItag,
    initBase64,
    partsPlan = []
  } = initRes.data

  onProgress?.(4, 0, qualityLabel)

  const completedParts: { partNumber: number; etag: string }[] = []
  let uploadedBytes = 0
  const totalBytes = Math.max(1, Number(sizeBytes) || 1)

  for (let i = 0; i < partUrls.length; i++) {
    if (isCancelled?.()) {
      if (mode === 'multipart' && objectKey && uploadId) {
        apiPost(`${endpointBase}?action=youtube-transfer-abort`, { objectKey, uploadId }).catch(() => {})
      }
      return { ok: false, cancelled: true, error: 'Transfert interrompu.' }
    }

    const partNumber = i + 1
    let partOk = false
    let lastErr = ''

    for (let attempt = 0; attempt < 2 && !partOk; attempt++) {
      const partRes = await apiPost<{
        ok?: boolean
        etag?: string
        bytesUploaded?: number
        speedBps?: number
        error?: string
      }>(`${endpointBase}?action=youtube-transfer-part`, {
        videoId: params.videoId,
        vItag,
        aItag,
        streamKind,
        targetPutUrl: partUrls[i],
        partSpec: partsPlan[i] || { partNumber },
        initBase64: i === 0 ? initBase64 : undefined
      })

      if (partRes.ok && partRes.data?.ok && partRes.data.etag) {
        partOk = true
        completedParts.push({ partNumber, etag: partRes.data.etag })
        uploadedBytes += Number(partRes.data.bytesUploaded || 0)
        const pct = Math.min(98, Math.max(6, Math.round((uploadedBytes / totalBytes) * 100)))
        onProgress?.(pct, Number(partRes.data.speedBps || 0), qualityLabel)
      } else {
        lastErr = partRes.data?.error || 'Échec du téléchargement d’une tranche vidéo.'
      }
    }

    if (!partOk) {
      if (mode === 'multipart' && objectKey && uploadId) {
        apiPost(`${endpointBase}?action=youtube-transfer-abort`, { objectKey, uploadId }).catch(() => {})
      }
      return { ok: false, error: lastErr }
    }
  }

  const compRes = await apiPost<{ ok?: boolean; storagePath?: string; error?: string }>(
    `${endpointBase}?action=youtube-transfer-complete`,
    {
      mode,
      objectKey,
      storagePath,
      uploadId,
      parts: completedParts
    }
  )

  if (!compRes.ok || !compRes.data?.ok) {
    return {
      ok: false,
      error: compRes.data?.error || 'Impossible de finaliser l’hébergement de la vidéo sur Kora.'
    }
  }

  onProgress?.(100, 0, qualityLabel)
  return {
    ok: true,
    storagePath: compRes.data.storagePath || storagePath,
    sizeBytes: uploadedBytes || Number(sizeBytes) || 0,
    mime: 'video/mp4',
    qualityLabel
  }
}
