import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { build as viteBuild } from 'vite'
import { validateCatalogs } from './build-safety.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const destination = path.join(root, 'dist')
const catalogs = validateCatalogs(root)
const origin = new URL(process.env.SITE_URL || 'https://shelf.szoxidy.com/')
if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) throw Error('SITE_URL must be a bare HTTPS origin')
if (fs.existsSync(destination)) {
  for (const name of fs.readdirSync(destination, { recursive: true })) {
    if (fs.statSync(path.join(destination, name)).isFile() && !/^(assets[\\/].+\.(js|mjs|css|svg)|assets[\\/]reader-(serif|sans|wenkai)-[A-Za-z0-9_-]+\.woff2|assets[\\/]font-licenses[\\/](noto-serif|noto-sans|wenkai)-OFL\.txt|assets[\\/]pdf[\\/](cmaps[\\/][\w.+-]+\.bcmap|standard_fonts[\\/][\w.+-]+\.(pfb|ttf)|wasm[\\/][\w.+-]+\.wasm|licenses[\\/][\w.+-]+\.txt)|covers[\\/]book-[a-f0-9]{14}\.webp|index\.html|CNAME|robots\.txt|sitemap\.xml)$/.test(name)) throw Error(`Unexpected build file; inspect before removing: ${name}`)
  }
  const historyRoot = path.resolve(root, 'output/build-history')
  const archived = path.resolve(historyRoot, `dist-${Date.now()}`)
  if (path.resolve(destination) !== path.resolve(root, 'dist') || !archived.startsWith(path.resolve(root, 'output') + path.sep) || fs.lstatSync(destination).isSymbolicLink()) throw Error('Unexpected build archive boundary')
  fs.mkdirSync(historyRoot, { recursive: true })
  fs.renameSync(destination, archived)
}
await viteBuild()
const fontLicenseDirectory = path.join(destination, 'assets/font-licenses')
fs.mkdirSync(fontLicenseDirectory, { recursive: true })
for (const [source, target] of [['NotoSerif', 'noto-serif'], ['NotoSans', 'noto-sans'], ['WenKai', 'wenkai']]) {
  fs.copyFileSync(path.join(root, `src/assets/fonts/OFL-${source}.txt`), path.join(fontLicenseDirectory, `${target}-OFL.txt`))
}
const pdfPackage = path.join(root, 'node_modules/pdfjs-dist')
const licenseDirectory = path.join(destination, 'assets/pdf/licenses')
fs.mkdirSync(licenseDirectory, { recursive: true })
for (const folder of ['', 'cmaps', 'standard_fonts', 'wasm']) {
  for (const name of fs.readdirSync(path.join(pdfPackage, folder)).filter(name => name.startsWith('LICENSE'))) {
    fs.copyFileSync(path.join(pdfPackage, folder, name), path.join(licenseDirectory, `${folder || 'pdfjs'}-${name}.txt`))
  }
}
const htmlPath = path.join(destination, 'index.html')
fs.writeFileSync(htmlPath, fs.readFileSync(htmlPath, 'utf8').replaceAll('https://shelf.szoxidy.com/', origin.href))
fs.writeFileSync(path.join(destination, 'CNAME'), origin.hostname + '\n')
fs.writeFileSync(path.join(destination, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${origin.href}sitemap.xml\n`)
fs.writeFileSync(path.join(destination, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${origin.href}</loc></url></urlset>\n`)
const files = fs.readdirSync(destination, { recursive: true }).filter(name => fs.statSync(path.join(destination, name)).isFile())
if (files.some(name => /\.(epub|pdf|mobi|azw3?|db|zip)$/i.test(name))) throw Error('A private file reached build output')
const entryAssets = [...fs.readFileSync(htmlPath, 'utf8').matchAll(/(?:src|href)="\/(assets\/[^\"]+\.(?:js|css))"/g)].map(([, name]) => {
  const content = fs.readFileSync(path.join(destination, name))
  return { file: name, bytes: content.length, gzipBytes: gzipSync(content).length }
})
const summary = {
  verifiedAt: new Date().toISOString(), destination, domain: origin.hostname, canonical: origin.href,
  publicEntries: catalogs.items.length, unmarked: catalogs.items.filter(item => item.status === 'unmarked').length,
  covers: catalogs.items.filter(item => item.cover).length, files: files.length,
  bytes: files.reduce((sum, name) => sum + fs.statSync(path.join(destination, name)).size, 0),
  privateFiles: 0, entryAssets,
  readerFonts: files.filter(name => name.endsWith('.woff2')).map(name => ({ file: name, bytes: fs.statSync(path.join(destination, name)).size })),
}
const checks = path.join(root, 'output/checks')
fs.mkdirSync(checks, { recursive: true })
fs.writeFileSync(path.join(checks, 'build-summary.json'), JSON.stringify(summary, null, 2) + '\n')
console.log(JSON.stringify(summary))
