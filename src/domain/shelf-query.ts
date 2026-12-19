import { isMediaKind, isShelfStatus, kindLabels } from './library.ts'
import type { MediaItem, ShelfStatus } from './library.ts'

export const sectionLabels = { all: '全部', ...kindLabels, notes: '札记' } as const
export const mediaKinds = Object.keys(kindLabels).filter(isMediaKind)
export type ShelfSection = keyof typeof sectionLabels

export const featuredTopics = [
  { name: '认知与决策', label: '认知' },
  { name: '关系与沟通', label: '关系' },
  { name: '自然与科学', label: '科学' },
] as const
export type FeaturedTopicName = typeof featuredTopics[number]['name']

function yearPoint(year: string | undefined, edge: 'latest' | 'earliest'): number | null {
  const matches = year?.match(/\d{4}/g)
  if (!matches?.length) return null
  const numbers = matches.map(Number)
  return edge === 'latest' ? Math.max(...numbers) : Math.min(...numbers)
}

function compareYear(a: MediaItem, b: MediaItem, direction: 'desc' | 'asc') {
  const edge = direction === 'desc' ? 'latest' : 'earliest'
  const yearA = yearPoint(a.year, edge)
  const yearB = yearPoint(b.year, edge)
  if (yearA === null && yearB === null) return a.title.localeCompare(b.title, 'zh-Hans-CN')
  if (yearA === null) return 1
  if (yearB === null) return -1
  if (yearA !== yearB) return direction === 'desc' ? yearB - yearA : yearA - yearB
  return a.title.localeCompare(b.title, 'zh-Hans-CN')
}

const sorts = {
  yearDesc: { label: '年份（新到旧）', compare: (a: MediaItem, b: MediaItem) => compareYear(a, b, 'desc') },
  yearAsc: { label: '年份（旧到新）', compare: (a: MediaItem, b: MediaItem) => compareYear(a, b, 'asc') },
  curated: { label: '顺序', compare: () => 0 },
  recent: { label: '最近', compare: (a: MediaItem, b: MediaItem) => (b.date || '').localeCompare(a.date || '') },
  title: { label: '名称', compare: (a: MediaItem, b: MediaItem) => a.title.localeCompare(b.title, 'zh-Hans-CN') },
  score: { label: '评分', compare: (a: MediaItem, b: MediaItem) => (b.score ?? -1) - (a.score ?? -1) },
} satisfies Record<string, { label: string; compare: (a: MediaItem, b: MediaItem) => number }>
type ShelfSort = keyof typeof sorts
export const sortOptions = (Object.keys(sorts) as ShelfSort[]).map(value => ({ value, label: sorts[value].label }))

export interface ShelfQuery {
  kind: ShelfSection
  status: ShelfStatus | 'all'
  query: string
  topic: string
  sort: ShelfSort
  view: 'grid' | 'list'
  demo: boolean
}
export const clearedFilters = { query: '', topic: '', status: 'all' } as const
export const defaultShelfQuery: ShelfQuery = { ...clearedFilters, kind: 'all', sort: 'yearDesc', view: 'grid', demo: false }

export function readShelfQuery(params: Record<string, unknown>): ShelfQuery {
  const { kind, status, q, topic, sort, view, demo } = params
  return {
    kind: isMediaKind(kind) || kind === 'notes' ? kind : defaultShelfQuery.kind,
    status: isShelfStatus(status) ? status : defaultShelfQuery.status,
    query: typeof q === 'string' ? q : defaultShelfQuery.query,
    topic: typeof topic === 'string' ? topic : defaultShelfQuery.topic,
    sort: typeof sort === 'string' && Object.hasOwn(sorts, sort) ? sort as ShelfSort : defaultShelfQuery.sort,
    view: view === 'list' ? view : defaultShelfQuery.view,
    demo: demo === '1',
  }
}

export function writeShelfQuery(filters: ShelfQuery): Record<string, string> {
  const params: Record<string, string> = {}
  if (filters.kind !== defaultShelfQuery.kind) params.kind = filters.kind
  if (filters.status !== defaultShelfQuery.status) params.status = filters.status
  if (filters.query) params.q = filters.query
  if (filters.topic) params.topic = filters.topic
  if (filters.sort !== defaultShelfQuery.sort) params.sort = filters.sort
  if (filters.view !== defaultShelfQuery.view) params.view = filters.view
  if (filters.demo) params.demo = '1'
  return params
}

export function belongsToSection(item: MediaItem, section: ShelfSection) {
  return section === 'all' || (section === 'notes' ? Boolean(item.review) : item.kind === section)
}

export function hasShelfFilters(filters: ShelfQuery) {
  return !!filters.query || !!filters.topic || filters.status !== 'all'
}

export function shelfGroups(filtered: MediaItem[], filters: ShelfQuery) {
  if (filters.kind !== 'all' || hasShelfFilters(filters) || filters.view !== 'grid') return []

  return mediaKinds.map(kind => {
    const items = filtered.filter(item => item.kind === kind)
    return { kind, total: items.length, items: items.slice(0, 6) }
  }).filter(group => group.total > 0)
}

export function filterMedia(items: MediaItem[], filters: Omit<ShelfQuery, 'view' | 'demo'>): MediaItem[] {
  const query = filters.query.trim().toLocaleLowerCase()
  const results = items.filter(item => {
    if (!belongsToSection(item, filters.kind)) return false
    if (filters.status !== 'all' && item.status !== filters.status) return false
    if (filters.topic && !item.tags.includes(filters.topic)) return false
    return !query || [item.title, item.subtitle, item.creator, item.publisher, ...item.tags]
      .join(' ').toLocaleLowerCase().includes(query)
  })
  return filters.sort === 'curated' ? results : results.sort(sorts[filters.sort].compare)
}
