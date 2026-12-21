import fs from 'node:fs'
import path from 'node:path'
import { siteConfig } from '../src/config/site.ts'
import { normalizeMedia } from '../src/domain/library.ts'
import type { MediaItem } from '../src/domain/library.ts'

const LOCAL_COVER_PATTERN = /^covers\/book-[a-f0-9]{14}\.webp$/
const PUBLIC_RELEASE_COVER_PATTERN = /^assets\/public-covers\/(public-[a-z0-9-]+)-[A-Za-z0-9_-]{8}\.webp$/
const PRIVATE_OUTPUT_PATTERN = /\.(epub|pdf|mobi|azw3?|db|zip)$/i
const ALLOWED_DIST_PATTERNS = [
  /^assets\/.+\.(js|mjs|css)$/,
  /^assets\/(?:icon|example-(?:caomu|interstellar|moon|reply|seaside|story))-[A-Za-z0-9_-]+\.svg$/,
  /^assets\/reader-(serif|sans|wenkai)-[A-Za-z0-9_-]+\.woff2$/,
  /^assets\/font-licenses\/(noto-serif|noto-sans|wenkai)-OFL\.txt$/,
  /^assets\/pdf\/cmaps\/[\w.+-]+\.bcmap$/,
  /^assets\/pdf\/standard_fonts\/[\w.+-]+\.(pfb|ttf)$/,
  /^assets\/pdf\/wasm\/[\w.+-]+\.(wasm|js)$/,
  /^assets\/pdf\/licenses\/[\w.+-]+\.txt$/,
  PUBLIC_RELEASE_COVER_PATTERN,
  /^(index\.html|CNAME|robots\.txt|sitemap\.xml|favicon\.svg)$/,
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

export function validateDistDirectory(directory: string, allowLegacyCovers = false) {
  if (!fs.existsSync(directory)) return
  for (const entry of fs.readdirSync(directory, { recursive: true })) {
    const relative = toPosixPath(String(entry))
    const file = path.join(directory, relative)
    if (!fs.statSync(file).isFile()) continue
    const allowed = isAllowedDistFile(relative) || (allowLegacyCovers && LOCAL_COVER_PATTERN.test(relative))
    if (!allowed) throw Error(`Unexpected build file; inspect before removing: ${relative}`)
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
    if (!declared.has('/' + relative) || !LOCAL_COVER_PATTERN.test(relative)) {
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
  const coverDirectory = path.join(project, 'src/assets/example-covers')
  const expected = new Set(examples.map(item => `${item.id}.svg`))
  for (const entry of fs.readdirSync(coverDirectory, { withFileTypes: true })) {
    if (!entry.isFile() || !expected.delete(entry.name)) throw Error(`Undeclared example cover: ${entry.name}`)
  }
  if (expected.size) throw Error(`Missing example cover: ${[...expected].join(', ')}`)
  return { items, examples }
}

export function validateReleaseCatalog(project: string, localItems = validateCatalogs(project).items) {
  const file = path.join(project, 'data/public-catalog.json')
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!data || Object.keys(data).some(key => key !== 'items')) throw Error('Unexpected release catalog field')
  const items = normalizeMedia(data)
  const localIds = new Set(localItems.map(item => item.id))
  if (items.some(item => localIds.has(item.id))) throw Error('Release and local catalogs overlap')
  const allowedSourceHosts = new Set(['book.douban.com', 'movie.douban.com', 'www.imdb.com', 'www.tvmaze.com', 'zh.wikisource.org', 'standardebooks.org'])
  const yearPattern = /^\d{4}(?:[–-]\d{4})?$/
  if (!items.length || items.some(item => {
    const sourceHost = item.sourceUrl ? URL.parse(item.sourceUrl)?.hostname : undefined
    const readingHost = item.readingUrl ? URL.parse(item.readingUrl)?.hostname : undefined
    const validSource = item.kind === 'book'
      ? (!sourceHost || allowedSourceHosts.has(sourceHost)) && (!readingHost || allowedSourceHosts.has(readingHost))
      : !!sourceHost && allowedSourceHosts.has(sourceHost) && item.readingUrl === undefined &&
        !!item.creator?.trim() && yearPattern.test(item.year ?? '') && !!item.summary?.trim() && item.tags.length > 0
    return !item.id.startsWith('public-') || item.status !== 'unmarked' || !validSource || item.cover !== undefined || item.metadataSource !== undefined ||
      item.review !== undefined || item.reviewUrl !== undefined || item.score !== undefined ||
      item.date !== undefined || item.spoiler !== undefined
  })) throw Error('The release catalog must contain only independent public entries with verified sources')
  const coverDirectory = path.join(project, 'src/assets/public-covers')
  const expected = new Set(items.map(item => `${item.id}.webp`))
  if (!fs.existsSync(coverDirectory)) throw Error('Missing public cover directory')
  for (const entry of fs.readdirSync(coverDirectory, { withFileTypes: true })) {
    if (!entry.isFile() || !expected.delete(entry.name)) throw Error(`Undeclared public cover: ${entry.name}`)
  }
  if (expected.size) throw Error(`Missing public cover: ${[...expected].join(', ')}`)
  return items
}

export function countReleaseCovers(files: string[], items: MediaItem[]) {
  const expected = new Set(items.map(item => item.id))
  for (const file of files) {
    const cover = PUBLIC_RELEASE_COVER_PATTERN.exec(toPosixPath(file))
    if (cover && !expected.delete(cover[1])) throw Error(`Unexpected or duplicate release cover: ${file}`)
  }
  if (expected.size) throw Error(`Missing built release cover: ${[...expected].join(', ')}`)
  return items.length
}
