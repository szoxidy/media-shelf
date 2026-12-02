import fs from 'node:fs'
import path from 'node:path'
import { siteConfig } from '../src/config/site.ts'
import { normalizeMedia } from '../src/domain/library.ts'

const PUBLIC_COVER_PATTERN = /^covers\/book-[a-f0-9]{14}\.webp$/
const PRIVATE_OUTPUT_PATTERN = /\.(epub|pdf|mobi|azw3?|db|zip)$/i
const ALLOWED_DIST_PATTERNS = [
  /^assets\/.+\.(js|mjs|css|svg)$/,
  /^assets\/reader-(serif|sans|wenkai)-[A-Za-z0-9_-]+\.woff2$/,
  /^assets\/font-licenses\/(noto-serif|noto-sans|wenkai)-OFL\.txt$/,
  /^assets\/pdf\/cmaps\/[\w.+-]+\.bcmap$/,
  /^assets\/pdf\/standard_fonts\/[\w.+-]+\.(pfb|ttf)$/,
  /^assets\/pdf\/wasm\/[\w.+-]+\.(wasm|js)$/,
  /^assets\/pdf\/licenses\/[\w.+-]+\.txt$/,
  PUBLIC_COVER_PATTERN,
  /^(index\.html|CNAME|robots\.txt|sitemap\.xml)$/,
]

function toPosixPath(value: string) {
  return value.replaceAll(path.sep, '/')
}

export function resolveSiteOrigin(rawOrigin: string = siteConfig.defaultOrigin): URL {
  const origin = new URL(rawOrigin)
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    throw Error('SITE_URL must be a bare HTTPS origin')
  }
  return origin
}

export function isAllowedDistFile(relativePath: string) {
  const normalized = toPosixPath(relativePath)
  return ALLOWED_DIST_PATTERNS.some(pattern => pattern.test(normalized))
}

export function validateDistDirectory(directory: string) {
  if (!fs.existsSync(directory)) return
  for (const entry of fs.readdirSync(directory, { recursive: true })) {
    const relative = toPosixPath(String(entry))
    const file = path.join(directory, relative)
    if (!fs.statSync(file).isFile()) continue
    if (!isAllowedDistFile(relative)) {
      throw Error(`Unexpected build file; inspect before removing: ${relative}`)
    }
  }
}

export function assertNoPrivateOutput(files: string[]) {
  for (const name of files) {
    if (PRIVATE_OUTPUT_PATTERN.test(toPosixPath(name))) {
      throw Error(`A private file reached build output: ${name}`)
    }
  }
}

export function validatePublicDirectory(directory: string, declared: Set<string>) {
  if (!fs.existsSync(directory)) return
  for (const entry of fs.readdirSync(directory, { recursive: true })) {
    const file = path.join(directory, String(entry))
    if (!fs.statSync(file).isFile()) continue
    const relative = toPosixPath(String(entry))
    if (!declared.has('/' + relative) || !PUBLIC_COVER_PATTERN.test(relative)) {
      throw Error(`Unexpected public asset; inspect before publishing: ${relative}`)
    }
  }
}

export function validateCatalogs(project: string) {
  const data = JSON.parse(fs.readFileSync(path.join(project, 'data/media.json'), 'utf8'))
  const samples = JSON.parse(fs.readFileSync(path.join(project, 'data/examples.json'), 'utf8'))
  const items = normalizeMedia(data)
  const examples = normalizeMedia({ items: samples })
  if (items.some(item => item.id.startsWith('example-'))) throw Error('Example entries cannot be part of the real collection')
  if (examples.some(item => !item.id.startsWith('example-'))) throw Error('Example entries must use example- ids')
  const declared = new Set([...items, ...examples].map(item => item.cover).filter((cover): cover is string => !!cover?.startsWith('/')))
  validatePublicDirectory(path.join(project, 'public'), declared)
  for (const cover of declared) if (!fs.existsSync(path.join(project, 'public', cover))) throw Error(`Missing declared cover: ${cover}`)
  return { items, examples }
}

export function validateReleaseCatalog(project: string) {
  const file = path.join(project, 'data/public-books.json')
  const items = normalizeMedia(JSON.parse(fs.readFileSync(file, 'utf8')))
  const sources = new Set(['zh.wikisource.org', 'standardebooks.org'])
  if (!items.length || items.some(item => {
    const source = item.readingUrl && URL.parse(item.readingUrl)
    return !item.id.startsWith('public-') || item.kind !== 'book' || item.status !== 'unmarked' ||
      !source || !sources.has(source.hostname) || item.cover !== undefined || item.metadataSource !== undefined ||
      item.review !== undefined || item.reviewUrl !== undefined || item.score !== undefined ||
      item.date !== undefined || item.spoiler !== undefined
  })) throw Error('The release catalog must contain only independent public books with verified reading sources')
  return items
}
