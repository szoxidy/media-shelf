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
