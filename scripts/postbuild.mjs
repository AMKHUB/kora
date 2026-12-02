import { copyFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'dist')

const indexHtml = path.join(dist, 'index.html')
if (existsSync(indexHtml)) {
  copyFileSync(indexHtml, path.join(dist, '404.html'))
}

const baseAssets = [
  '/',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
  '/favicon.svg'
]
if (existsSync(path.join(dist, 'studio.html'))) {
  baseAssets.push('/studio.html')
}

const assetsDir = path.join(dist, 'assets')
const bundleAssets = existsSync(assetsDir)
  ? readdirSync(assetsDir)
      .filter(name => /\.(js|css)$/i.test(name))
      .sort()
      .map(name => `/assets/${name}`)
  : []

const manifest = {
  version: String(Date.now()),
  assets: [...baseAssets, ...bundleAssets]
}

writeFileSync(path.join(dist, 'sw-assets.json'), JSON.stringify(manifest, null, 2))
console.log(`[postbuild] 404.html & sw-assets.json (${manifest.assets.length} ressources) générés.`)
