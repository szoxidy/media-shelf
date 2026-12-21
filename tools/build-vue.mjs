import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { build as viteBuild } from 'vite'
import { siteConfig } from '../src/config/site.ts'
import {
  assertNoPrivateOutput,
  countReleaseCovers,
  resolveSiteOrigin,
  validateReleaseCatalog,
  validateDistDirectory,
  validateCatalogs,
} from './build-safety.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const destination = path.join(root, 'dist')
const { items } = validateCatalogs(root)
const releaseItems = validateReleaseCatalog(root, items)
const origin = resolveSiteOrigin(process.env.SITE_URL || siteConfig.defaultOrigin)
if (fs.existsSync(destination)) {
  validateDistDirectory(destination)
  const historyRoot = path.resolve(root, 'output/build-history')
  const archived = path.resolve(historyRoot, `dist-${Date.now()}`)
  if (path.resolve(destination) !== path.resolve(root, 'dist') || !archived.startsWith(path.resolve(root, 'output') + path.sep) || fs.lstatSync(destination).isSymbolicLink()) throw Error('Unexpected build archive boundary')
  fs.mkdirSync(historyRoot, { recursive: true })
  fs.renameSync(destination, archived)
  const history = fs.readdirSync(historyRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^dist-\d{13}$/.test(entry.name))
    .sort((first, second) => second.name.localeCompare(first.name))
  for (const entry of history.slice(40)) {
    const expired = path.join(historyRoot, entry.name)
    validateDistDirectory(expired, true)
    fs.rmSync(expired, { recursive: true })
  }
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
fs.writeFileSync(htmlPath, fs.readFileSync(htmlPath, 'utf8').replaceAll(siteConfig.defaultOrigin, origin.href))
fs.writeFileSync(path.join(destination, 'CNAME'), origin.hostname + '\n')
fs.copyFileSync(path.join(root, 'src/icon.svg'), path.join(destination, 'favicon.svg'))
fs.writeFileSync(
  path.join(destination, 'robots.txt'),
  [
    'User-agent: ClaudeBot', 'Disallow: /', '',
    'User-agent: Claude-SearchBot', 'Disallow: /', '',
    'User-agent: Claude-User', 'Disallow: /', '',
    'User-agent: Claude-Web', 'Disallow: /', '',
    'User-agent: anthropic-ai', 'Disallow: /', '',
    'User-agent: *', 'Allow: /', '',
    `Sitemap: ${origin.href}sitemap.xml`,
    '',
  ].join('\n'),
)
fs.writeFileSync(path.join(destination, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${origin.href}</loc></url></urlset>\n`)
const files = fs.readdirSync(destination, { recursive: true }).filter(name => fs.statSync(path.join(destination, name)).isFile())
assertNoPrivateOutput(files)
validateDistDirectory(destination)
if (files.some(name => /^covers[/\\]/.test(name))) throw Error('Local catalog covers reached the release output')
const entryAssets = [...fs.readFileSync(htmlPath, 'utf8').matchAll(/(?:src|href)="\/(assets\/[^\"]+\.(?:js|css))"/g)].map(([, name]) => {
  const content = fs.readFileSync(path.join(destination, name))
  return { file: name, bytes: content.length, gzipBytes: gzipSync(content).length }
})
const summary = {
  verifiedAt: new Date().toISOString(), destination, domain: origin.hostname, canonical: origin.href,
  publicEntries: releaseItems.length, unmarked: releaseItems.filter(item => item.status === 'unmarked').length,
  covers: countReleaseCovers(files, releaseItems), files: files.length,
  bytes: files.reduce((sum, name) => sum + fs.statSync(path.join(destination, name)).size, 0),
  privateFiles: 0, entryAssets,
  readerFonts: files.filter(name => name.endsWith('.woff2')).map(name => ({ file: name, bytes: fs.statSync(path.join(destination, name)).size })),
}
const checks = path.join(root, 'output/checks')
fs.mkdirSync(checks, { recursive: true })
fs.writeFileSync(path.join(checks, 'build-summary.json'), JSON.stringify(summary, null, 2) + '\n')
console.log(JSON.stringify(summary))
