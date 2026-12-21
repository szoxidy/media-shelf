import type { PrivateBookMetadata } from './ebook-file.ts'

export const kindLabels = { book: '书籍', movie: '电影', tv: '剧集' } as const
export type MediaKind = keyof typeof kindLabels

const statusLabels = {
  unmarked: { book: '未标记', screen: '未标记' },
  wish: { book: '想读', screen: '想看' },
  current: { book: '在读', screen: '在看' },
  done: { book: '读过', screen: '看过' },
} as const
export type ShelfStatus = keyof typeof statusLabels
export const shelfStatuses = Object.keys(statusLabels) as ShelfStatus[]

export function isMediaKind(value: unknown): value is MediaKind {
  return typeof value === 'string' && Object.hasOwn(kindLabels, value)
}
export function isShelfStatus(value: unknown): value is ShelfStatus {
  return typeof value === 'string' && Object.hasOwn(statusLabels, value)
}
export function isScore(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 10
}
export interface MediaItem {
  id: string
  kind: MediaKind
  status: ShelfStatus
  title: string
  subtitle?: string
  creator?: string
  year?: string
  publisher?: string
  cover?: string
  summary?: string
  review?: string
  date?: string
  score?: number
  tags: string[]
  metadataSource?: string
  sourceUrl?: string
  readingUrl?: string
  reviewUrl?: string
  spoiler?: boolean
}
export interface PersonalRecord { id: string; status: ShelfStatus; review: string; score?: number; spoiler: boolean; date?: string }
export function statusLabel(item: Pick<MediaItem, 'kind' | 'status'>) {
  return statusLabels[item.status][item.kind === 'book' ? 'book' : 'screen']
}
export function safePublicUrl(value: string | undefined): string | undefined {
  if (!value || /[\\\u0000-\u001f]/.test(value)) return undefined
  if (value.startsWith('/') && !value.startsWith('//')) return value
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined
  } catch { return undefined }
}
const DATA_IMAGE_URL = /^data:image\/(?:webp|png|jpeg);base64,[A-Za-z0-9+/=]+$/
export function safeCoverUrl(value: string | undefined): string | undefined {
  if (!value) return undefined
  if (DATA_IMAGE_URL.test(value)) return value
  return safePublicUrl(value)
}
const fields = new Set(['id', 'kind', 'status', 'title', 'subtitle', 'creator', 'year', 'publisher', 'cover', 'summary', 'review', 'date', 'score', 'tags', 'metadataSource', 'sourceUrl', 'readingUrl', 'reviewUrl', 'spoiler'])
export function normalizeMedia(data: unknown): MediaItem[] {
  if (!data || typeof data !== 'object' || !('items' in data) || !Array.isArray(data.items)) throw Error('media.json: items must be an array')
  const ids = new Set<string>()
  return data.items.map((raw: unknown, index: number) => {
    const fail = (message: string): never => { throw Error(`media.json: item ${index + 1}: ${message}`) }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail('expected an object')
    const item = raw as Record<string, unknown>
    for (const field of Object.keys(item)) if (!fields.has(field)) fail(`unexpected public field: ${field}`)
    if (typeof item.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(item.id) || ids.has(item.id)) fail('invalid or duplicate id')
    ids.add(item.id as string)
    if (!isMediaKind(item.kind)) fail('invalid kind')
    if (!isShelfStatus(item.status)) fail('invalid status')
    if (typeof item.title !== 'string' || !item.title.trim()) fail('title is required')
    for (const field of ['subtitle', 'creator', 'year', 'publisher', 'cover', 'summary', 'review', 'date', 'metadataSource', 'sourceUrl', 'readingUrl', 'reviewUrl']) if (item[field] !== undefined && typeof item[field] !== 'string') fail(`${field} must be text`)
    if (item.score !== undefined && !isScore(item.score)) fail('score must be between 0 and 10')
    if (item.spoiler !== undefined && typeof item.spoiler !== 'boolean') fail('spoiler must be boolean')
    if (item.tags !== undefined && (!Array.isArray(item.tags) || item.tags.some(tag => typeof tag !== 'string'))) fail('tags must be text')
    if (item.date && (!/^\d{4}-\d{2}-\d{2}$/.test(item.date as string) || !Number.isFinite(Date.parse(item.date as string)) || new Date(item.date as string).toISOString().slice(0, 10) !== item.date)) fail('invalid date')
    for (const field of ['cover', 'sourceUrl', 'readingUrl', 'reviewUrl']) if (item[field] && !safePublicUrl(item[field] as string)) fail(`invalid ${field}`)
    return { ...item, title: (item.title as string).trim(), tags: item.tags || [] } as unknown as MediaItem
  })
}

export interface PrivateBookSummary {
  id: string
  filename: string
  format: 'epub' | 'pdf'
  trashed: boolean
  entryId: string | null
  metadata?: PrivateBookMetadata
}

export interface MergedShelf {
  items: MediaItem[]
  hiddenStarterKinds: Set<MediaKind>
  userEntryIds: Set<string>
  privateBookFiles: Map<string, string>
}

export function isStarterItem(item: Pick<MediaItem, 'id'>) {
  return item.id.startsWith('public-')
}

export function privateBookEntryId(bookId: string) {
  return `private-book-${bookId.slice(0, 14).toLowerCase().replace(/[^a-z0-9]/g, '0')}`
}

export function mergeShelfCollection(
  baseItems: MediaItem[],
  userEntries: MediaItem[],
  privateBooks: PrivateBookSummary[],
  records: Record<string, PersonalRecord>,
  resolveTitle?: (book: PrivateBookSummary) => string,
): MergedShelf {
  const activePrivateBooks = privateBooks.filter(book => !book.trashed)
  const hiddenStarterKinds = new Set<MediaKind>()
  for (const entry of userEntries) hiddenStarterKinds.add(entry.kind)
  if (activePrivateBooks.length > 0) hiddenStarterKinds.add('book')

  const userEntryIds = new Set(userEntries.map(entry => entry.id))
  const privateBookFiles = new Map<string, string>()
  const privateBookItems: MediaItem[] = []
  const linkedMetadata = new Map<string, PrivateBookMetadata>()
  for (const book of activePrivateBooks) {
    if (book.entryId && userEntryIds.has(book.entryId)) {
      privateBookFiles.set(book.entryId, book.id)
      if (book.metadata) linkedMetadata.set(book.entryId, book.metadata)
      continue
    }
    const id = privateBookEntryId(book.id)
    if (privateBookFiles.has(id)) continue
    privateBookFiles.set(id, book.id)
    const fallbackTitle = book.metadata?.title || book.filename.replace(/\.(epub|pdf)$/i, '').split(/[（(]/)[0].trim() || book.filename
    privateBookItems.push({
      id,
      kind: 'book',
      status: 'unmarked',
      title: book.metadata?.title || (resolveTitle ? resolveTitle(book) : fallbackTitle),
      subtitle: book.metadata?.subtitle || `${book.format.toUpperCase()} · 本机电子书`,
      creator: book.metadata?.creator,
      publisher: book.metadata?.publisher,
      year: book.metadata?.year,
      cover: book.metadata?.cover,
      summary: book.metadata?.summary,
      tags: book.metadata?.tags || [],
    })
  }

  const visibleBase = baseItems.filter(item => !(isStarterItem(item) && hiddenStarterKinds.has(item.kind)))
  const items = [...userEntries, ...privateBookItems, ...visibleBase].map(item => {
    const metadata = linkedMetadata.get(item.id)
    const enriched = metadata ? {
      ...item,
      title: metadata.title || item.title,
      subtitle: metadata.subtitle || item.subtitle,
      creator: metadata.creator || item.creator,
      publisher: metadata.publisher || item.publisher,
      year: metadata.year || item.year,
      cover: metadata.cover || item.cover,
      summary: metadata.summary || item.summary,
      tags: metadata.tags || item.tags,
    } : item
    const record = records[item.id]
    return record ? { ...enriched, ...record } : enriched
  })
  return { items, hiddenStarterKinds, userEntryIds, privateBookFiles }
}

function makeUserId(seed: string, taken: Set<string>) {
  const slug = seed.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32)
  const suffix = Math.random().toString(36).slice(2, 8)
  let candidate = `user-${slug || 'item'}-${suffix}`
  while (taken.has(candidate)) candidate = `user-${slug || 'item'}-${Math.random().toString(36).slice(2, 8)}`
  taken.add(candidate)
  return candidate
}

export interface UserEntryDraft {
  kind: MediaKind
  title: string
  subtitle?: string
  creator?: string
  publisher?: string
  year?: string
  status?: ShelfStatus
  tags?: string[]
  summary?: string
  cover?: string
  sourceUrl?: string
}

export function createUserEntry(draft: UserEntryDraft, takenIds = new Set<string>()): MediaItem {
  const title = draft.title.trim()
  if (!title) throw Error('请输入作品名称。')
  const cover = draft.cover?.trim() || undefined
  if (cover && !safeCoverUrl(cover)) throw Error('封面地址无效，仅支持 HTTPS 链接或图片文件。')
  const sourceUrl = draft.sourceUrl?.trim() || undefined
  if (sourceUrl && !safePublicUrl(sourceUrl)) throw Error('来源链接仅支持 HTTPS 地址。')
  return {
    id: makeUserId(draft.kind, takenIds),
    kind: draft.kind,
    status: draft.status && isShelfStatus(draft.status) ? draft.status : 'unmarked',
    title,
    subtitle: draft.subtitle?.trim() || undefined,
    creator: draft.creator?.trim() || undefined,
    publisher: draft.publisher?.trim() || undefined,
    year: draft.year?.trim() || undefined,
    summary: draft.summary?.trim() || undefined,
    cover,
    sourceUrl,
    tags: (draft.tags || []).map(tag => tag.trim()).filter(Boolean),
  }
}

export function parseImportedCollection(raw: unknown, existingIds: Iterable<string> = []): MediaItem[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && 'items' in raw && Array.isArray((raw as { items: unknown }).items)
      ? (raw as { items: unknown[] }).items
      : null
  if (!list || !list.length) throw Error('清单为空或格式不正确，请导入包含书影音数组或 items 字段的 JSON。')

  const taken = new Set(existingIds)
  const results: MediaItem[] = []
  for (const [index, entry] of list.entries()) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw Error(`第 ${index + 1} 条记录格式无效。`)
    const obj = entry as Record<string, unknown>
    if (!isMediaKind(obj.kind)) throw Error(`第 ${index + 1} 条缺少有效分类（book / movie / tv）。`)
    if (typeof obj.title !== 'string' || !obj.title.trim()) throw Error(`第 ${index + 1} 条缺少名称。`)
    const status = isShelfStatus(obj.status) ? obj.status : 'unmarked'
    const rawId = typeof obj.id === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(obj.id) ? obj.id : ''
    const id = rawId && !rawId.startsWith('public-') && !rawId.startsWith('example-') && !taken.has(rawId)
      ? (taken.add(rawId), rawId)
      : makeUserId(obj.kind, taken)
    const cover = typeof obj.cover === 'string' && obj.cover.trim() ? obj.cover.trim() : undefined
    if (cover && !safeCoverUrl(cover)) throw Error(`第 ${index + 1} 条封面地址无效。`)
    const sourceUrl = typeof obj.sourceUrl === 'string' && obj.sourceUrl.trim() ? safePublicUrl(obj.sourceUrl.trim()) : undefined
    const readingUrl = typeof obj.readingUrl === 'string' && obj.readingUrl.trim() ? safePublicUrl(obj.readingUrl.trim()) : undefined
    const reviewUrl = typeof obj.reviewUrl === 'string' && obj.reviewUrl.trim() ? safePublicUrl(obj.reviewUrl.trim()) : undefined
    const score = isScore(obj.score) ? obj.score : undefined
    const date = typeof obj.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.date) ? obj.date : undefined
    const tags = Array.isArray(obj.tags) ? obj.tags.filter((t): t is string => typeof t === 'string' && !!t.trim()).map(t => t.trim()) : []
    results.push({
      id,
      kind: obj.kind,
      status,
      title: obj.title.trim(),
      subtitle: typeof obj.subtitle === 'string' && obj.subtitle.trim() ? obj.subtitle.trim() : undefined,
      creator: typeof obj.creator === 'string' && obj.creator.trim() ? obj.creator.trim() : undefined,
      publisher: typeof obj.publisher === 'string' && obj.publisher.trim() ? obj.publisher.trim() : undefined,
      year: typeof obj.year === 'string' && obj.year.trim() ? obj.year.trim() : undefined,
      cover,
      summary: typeof obj.summary === 'string' && obj.summary.trim() ? obj.summary.trim() : undefined,
      review: typeof obj.review === 'string' && obj.review.trim() ? obj.review.trim() : undefined,
      date,
      score,
      tags,
      sourceUrl,
      readingUrl,
      reviewUrl,
      spoiler: typeof obj.spoiler === 'boolean' ? obj.spoiler : undefined,
    })
  }
  return results
}
