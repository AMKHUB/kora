/* Kora PWA Service Worker — Mode hors ligne & mise en cache intelligente */
const SHELL_PREFIX = 'kora-shell-'
const POSTERS_CACHE = 'kora-posters-v1'
const FONTS_CACHE = 'kora-fonts-v1'
const FALLBACK_SHELL = 'kora-shell-fallback'

async function resolveShellCache() {
  const keys = await caches.keys()
  const shellKeys = keys.filter(k => k.startsWith(SHELL_PREFIX)).sort()
  return shellKeys[shellKeys.length - 1] || FALLBACK_SHELL
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    try {
      const resp = await fetch('/sw-assets.json', { cache: 'no-store' })
      if (!resp.ok) throw new Error('sw-assets missing')
      const manifest = await resp.json()
      const cacheName = SHELL_PREFIX + (manifest.version || 'v1')
      const cache = await caches.open(cacheName)
      const list = Array.isArray(manifest.assets) ? manifest.assets : ['/']
      await Promise.allSettled(list.map(u => cache.add(new Request(u, { cache: 'reload' }))))
    } catch {
      const cache = await caches.open(FALLBACK_SHELL)
      await Promise.allSettled(['/', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/favicon.svg'].map(u => cache.add(u)))
    }
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const activeShell = await resolveShellCache()
    const keys = await caches.keys()
    await Promise.all(
      keys.map(k => {
        if (k.startsWith(SHELL_PREFIX) && k !== activeShell) {
          return caches.delete(k)
        }
        return Promise.resolve(false)
      })
    )
    await self.clients.claim()
  })())
})

function isBypassedMediaOrApi(url, req) {
  if (req.method !== 'GET') return true
  if (req.headers.has('range')) return true
  if (url.pathname === '/sw.js' || url.pathname === '/sw-assets.json') return true
  if (url.pathname.startsWith('/api/')) return true
  const host = url.hostname.toLowerCase()
  if (
    host.endsWith('.r2.cloudflarestorage.com') ||
    host.endsWith('.r2.dev') ||
    host.endsWith('.workers.dev') ||
    (host.endsWith('archive.org') && url.pathname.startsWith('/download/')) ||
    url.pathname.includes('/storage/v1/object/sign/')
  ) {
    return true
  }
  return false
}

function isPosterImage(url) {
  const host = url.hostname.toLowerCase()
  return (
    host === 'i.ytimg.com' ||
    (host.endsWith('archive.org') && url.pathname.startsWith('/services/img/')) ||
    url.pathname.includes('/storage/v1/object/public/posters/')
  )
}

self.addEventListener('fetch', event => {
  const req = event.request
  let url
  try {
    url = new URL(req.url)
  } catch {
    return
  }

  if (isBypassedMediaOrApi(url, req)) return

  // 1. Navigation (ouverture de l'application en ligne ou en Mode Avion)
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), 3500)
      try {
        const net = await fetch(req, { signal: ctrl.signal })
        clearTimeout(timer)
        if (net && net.ok) {
          const shellName = await resolveShellCache()
          const cache = await caches.open(shellName)
          const cacheKey = url.pathname.startsWith('/studio') ? '/studio.html' : '/'
          cache.put(cacheKey, net.clone()).catch(() => {})
        }
        return net
      } catch {
        clearTimeout(timer)
        const shellName = await resolveShellCache()
        const cache = await caches.open(shellName)
        if (url.pathname.startsWith('/studio')) {
          const studioCached = await cache.match('/studio.html')
          if (studioCached) return studioCached
        }
        const rootCached = (await cache.match('/')) || (await caches.match('/'))
        if (rootCached) return rootCached
        return new Response('Hors connexion', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
      }
    })())
    return
  }

  // 2. Ressources statiques de l'application (JS/CSS compilés, icônes, manifeste)
  if (
    url.origin === self.location.origin &&
    (url.pathname.startsWith('/assets/') ||
      url.pathname === '/manifest.webmanifest' ||
      url.pathname === '/favicon.svg' ||
      /^\/icon-\d+\.png$/i.test(url.pathname))
  ) {
    event.respondWith((async () => {
      const cached = await caches.match(req)
      if (cached) {
        const cachedCt = (cached.headers.get('content-type') || '').toLowerCase()
        const badHtmlForAsset = url.pathname.startsWith('/assets/') && cachedCt.includes('text/html')
        if (!badHtmlForAsset) return cached
      }
      const net = await fetch(req)
      if (net && net.ok) {
        const ct = (net.headers.get('content-type') || '').toLowerCase()
        const validAsset = !url.pathname.startsWith('/assets/') || !ct.includes('text/html')
        if (validAsset) {
          const shellName = await resolveShellCache()
          const cache = await caches.open(shellName)
          cache.put(req, net.clone()).catch(() => {})
        }
      }
      return net
    })())
    return
  }

  // 3. Polices Google Fonts
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith((async () => {
      const cache = await caches.open(FONTS_CACHE)
      const cached = await cache.match(req)
      if (cached) return cached
      const net = await fetch(req)
      if (net && net.ok) cache.put(req, net.clone()).catch(() => {})
      return net
    })())
    return
  }

  // 4. Affiches du catalogue (Stale-While-Revalidate pour affichage hors ligne)
  if (isPosterImage(url)) {
    event.respondWith((async () => {
      const cache = await caches.open(POSTERS_CACHE)
      const cached = await cache.match(req)
      const fetchPromise = fetch(req)
        .then(net => {
          if (net && net.ok) cache.put(req, net.clone()).catch(() => {})
          return net
        })
        .catch(() => null)
      if (cached) return cached
      const fresh = await fetchPromise
      return fresh || Response.error()
    })())
  }
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const targetUrl = (event.notification.data && event.notification.data.url) || '/#/'
  event.waitUntil((async () => {
    const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const client of allClients) {
      if ('focus' in client) {
        await client.focus()
        if (targetUrl.startsWith('#')) {
          client.navigate('/' + targetUrl).catch(() => {})
        } else {
          client.navigate(targetUrl).catch(() => {})
        }
        return
      }
    }
    if (self.clients.openWindow) {
      await self.clients.openWindow(targetUrl.startsWith('#') ? '/' + targetUrl : targetUrl)
    }
  })())
})
