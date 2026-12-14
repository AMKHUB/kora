import express from 'express'
import compression from 'compression'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import catalogHandler from './api/catalog.js'
import checkoutHandler from './api/checkout.js'
import authHandler from './api/auth.js'
import meHandler from './api/me.js'
import playHandler from './api/play.js'
import subtitlesHandler from './api/subtitles.js'
import studioHandler from './api/studio.js'
import adminHandler from './api/admin.js'
import adsHandler from './api/ads.js'

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist')
const PORT = process.env.PORT || 3000
const prod = process.env.NODE_ENV === 'production'

const escAttr = s => String(s || '').replace(/[&"'<>]/g, c => ({ '&': '&amp;', '"': '&quot;', "'": '&#39;', '<': '&lt;', '>': '&gt;' }[c]))
const rawSite = (process.env.SITE_URL || '').trim().replace(/\/$/, '')
const site = /^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(rawSite) ? rawSite : ''
const rawPlausible = (process.env.PLAUSIBLE_DOMAIN || '').trim()
const plausible = /^[a-z0-9.-]+$/i.test(rawPlausible) ? rawPlausible : ''

const app = express()
app.disable('x-powered-by')
app.set('trust proxy', 1)

const CSP = [
  "default-src 'self'",
  "script-src 'self' https://plausible.io",
  "worker-src 'self' blob:",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://*.r2.cloudflarestorage.com https://*.r2.dev https://*.workers.dev https://archive.org https://*.archive.org https://plausible.io",
  "img-src 'self' data: blob: https:",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "media-src 'self' blob: https:",
  "frame-src 'self' https://www.youtube-nocookie.com https://www.youtube.com",
  "object-src 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  'upgrade-insecure-requests'
].join('; ')

// HTTPS forcé en production (origine canonique uniquement, jamais d'open-redirect sur Host) + en-têtes de sécurité complets
app.use((req, res, next) => {
  if (prod && req.headers['x-forwarded-proto'] === 'http' && site) {
    const safePath = req.originalUrl.startsWith('/') && !req.originalUrl.startsWith('//') ? req.originalUrl : '/'
    return res.redirect(301, `${site}${safePath}`)
  }
  if (prod) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy': CSP
  })
  next()
})
app.use(compression())
app.use(express.json({
  limit: '2mb',
  verify: (req, _res, buf) => {
    req.rawBody = buf
  }
}))

// Toutes les clés API et accès base de données restent exclusivement côté serveur.
app.get('/api/catalog', (req, res) => catalogHandler(req, res))
app.get('/s/:id', (req, res) => {
  req.url = `/api/catalog?action=share&id=${encodeURIComponent(req.params.id)}`
  return catalogHandler(req, res)
})
app.get('/api/health', (_req, res) => {
  res.set('Cache-Control', 'no-store')
  res.json({ status: 'ok', service: 'kora', timestamp: new Date().toISOString() })
})
app.all('/api/auth', (req, res) => authHandler(req, res))
app.all('/api/me', (req, res) => meHandler(req, res))
app.post('/api/play', (req, res) => playHandler(req, res))
app.all('/api/subtitles', (req, res) => subtitlesHandler(req, res))
app.all('/api/studio', (req, res) => studioHandler(req, res))
app.all('/api/admin', (req, res) => adminHandler(req, res))
app.all('/api/ads', (req, res) => adsHandler(req, res))
app.all('/api/checkout', (req, res) => checkoutHandler(req, res))
app.post('/api/webhooks/saspay', (req, res) => checkoutHandler(req, res))
app.use('/api', (_req, res) => res.status(404).json({ error: 'not_found' }))

if (prod) {
  const html = readFileSync(path.join(dist, 'index.html'), 'utf8')
    .replaceAll('%SITE_URL%', escAttr(site))
    .replace('<!--ANALYTICS-->', plausible
      ? `<script defer data-domain="${escAttr(plausible)}" src="https://plausible.io/js/script.hash.js"></script>` : '')
  const studioPath = path.join(dist, 'studio.html')
  const studioHtml = existsSync(studioPath) ? readFileSync(studioPath, 'utf8') : html

  app.use(express.static(dist, {
    index: false,
    setHeaders: (res, p) => {
      if (p.endsWith('sw.js') || p.endsWith('sw-assets.json')) {
        res.set('Cache-Control', 'no-cache, no-store, must-revalidate')
      } else if (p.includes(`${path.sep}assets${path.sep}`)) {
        res.set('Cache-Control', 'public, max-age=31536000, immutable')
      } else {
        res.set('Cache-Control', 'public, max-age=3600')
      }
    }
  }))
  app.get(['/studio', '/studio/'], (_req, res) => {
    res.set('Cache-Control', 'no-cache').status(200).type('html').send(studioHtml)
  })
  app.get('*', (req, res) => {
    res.set('Cache-Control', 'no-cache').status(req.path === '/' ? 200 : 404).type('html').send(html)
  })
}
app.listen(PORT, () => console.log(`Kora sur http://localhost:${PORT} (Studio sur /studio/)`))
