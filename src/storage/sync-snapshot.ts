import { editableBookMetadataFields } from '../domain/ebook-file.ts'
import type { EditableBookMetadataField, EbookFormat, PrivateBookMetadata } from '../domain/ebook-file.ts'
import { isMediaKind, isScore, isShelfStatus, safeCoverUrl, safePublicUrl } from '../domain/library.ts'
import type { MediaItem, PersonalRecord } from '../domain/library.ts'
import type { ReadingDay, ReadingTimeSlots } from '../domain/reading.ts'
import { readStorage, storageKeys, writeStorage } from './browser-storage.ts'
import { runDatabaseTransaction, runStoreRequest } from './database.ts'
import { listPersonalRecords } from './personal-records.ts'
import { listReadingDays } from './reading-log.ts'
import { listUserEntries } from './user-entries.ts'

export const SYNC_SCHEMA_VERSION = 1
export const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024
const MAX_PREFERENCES_LENGTH = 16 * 1024
const MAX_POSITION_VALUE_LENGTH = 4096
const POSITION_KEY_PATTERN = /^(?:shelf-position-|shelf-pdf-page-)[^\u0000-\u001f]{1,160}$/
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const EDITABLE_FIELD_SET = new Set<string>(editableBookMetadataFields)

export interface SyncBookMetadata {
  id: string
  filename: string
  format: EbookFormat
  size: number
  addedAt: string
  entryId: string | null
  trashed: boolean
  metadata?: PrivateBookMetadata
}

export interface ShelfSyncSnapshot {
  schemaVersion: 1
  exportedAt: string
  records: PersonalRecord[]
  entries: MediaItem[]
  reading: ReadingDay[]
  books: SyncBookMetadata[]
  positions: Record<string, string>
  preferences?: string
  theme?: string
}

export type MergePreference = 'remote' | 'local'

type StoredBookRow = SyncBookMetadata & { blob?: unknown }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isValidDay(value: unknown): value is string {
  if (typeof value !== 'string' || !DAY_PATTERN.test(value)) return false
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
}

function isValidIsoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value))
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function isFilled(value: string | string[] | undefined): boolean {
  return Array.isArray(value) ? value.length > 0 : typeof value === 'string' && value.trim().length > 0
}

function isValidPreferencesJson(value: string): boolean {
  if (!value || value.length > MAX_PREFERENCES_LENGTH) return false
  try {
    return isPlainObject(JSON.parse(value))
  } catch {
    return false
  }
}

function cloneBookMetadata(metadata: PrivateBookMetadata | undefined): PrivateBookMetadata | undefined {
  if (!metadata) return undefined
  const next: PrivateBookMetadata = {}
  if (metadata.title !== undefined) next.title = metadata.title
  if (metadata.subtitle !== undefined) next.subtitle = metadata.subtitle
  if (metadata.creator !== undefined) next.creator = metadata.creator
  if (metadata.publisher !== undefined) next.publisher = metadata.publisher
  if (metadata.year !== undefined) next.year = metadata.year
  if (metadata.summary !== undefined) next.summary = metadata.summary
  if (metadata.cover !== undefined) next.cover = metadata.cover
  if (Array.isArray(metadata.tags)) next.tags = [...metadata.tags]
  if (Array.isArray(metadata.manualFields)) next.manualFields = [...metadata.manualFields]
  if (metadata.extractedVersion !== undefined) next.extractedVersion = metadata.extractedVersion
  return next
}

function projectBookMetadata(book: StoredBookRow): SyncBookMetadata {
  return {
    id: book.id,
    filename: book.filename,
    format: book.format,
    size: book.size,
    addedAt: book.addedAt,
    entryId: book.entryId ?? null,
    trashed: Boolean(book.trashed),
    ...(book.metadata ? { metadata: cloneBookMetadata(book.metadata) } : {}),
  }
}

function readLocalPositions(): Record<string, string> {
  const positions: Record<string, string> = {}
  try {
    if (typeof localStorage === 'undefined' || typeof localStorage.length !== 'number' || typeof localStorage.key !== 'function') {
      return positions
    }
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key && POSITION_KEY_PATTERN.test(key)) keys.push(key)
    }
    keys.sort()
    for (const key of keys) {
      const value = localStorage.getItem(key)
      if (typeof value === 'string' && value.length > 0 && value.length <= MAX_POSITION_VALUE_LENGTH) {
        positions[key] = value
      }
    }
  } catch {
    return positions
  }
  return positions
}

export async function exportLocalSnapshot(): Promise<ShelfSyncSnapshot> {
  const [records, entries, reading, storedBooks] = await Promise.all([
    listPersonalRecords(),
    listUserEntries(),
    listReadingDays(),
    runStoreRequest<StoredBookRow[]>('books', 'readonly', store => store.getAll()),
  ])

  const books = storedBooks
    .map(projectBookMetadata)
    .sort((a, b) => a.id.localeCompare(b.id))

  const rawPreferences = readStorage(storageKeys.readerPreferences)
  const preferences = rawPreferences && isValidPreferencesJson(rawPreferences) ? rawPreferences : undefined
  const rawTheme = readStorage(storageKeys.theme)
  const theme = rawTheme === 'light' || rawTheme === 'dark' ? rawTheme : undefined

  return {
    schemaVersion: SYNC_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    records: records.map(record => ({ ...record })).sort((a, b) => a.id.localeCompare(b.id)),
    entries: entries.map(entry => ({ ...entry, tags: [...entry.tags] })).sort((a, b) => a.id.localeCompare(b.id)),
    reading: reading
      .map(day => ({
        ...day,
        ...(day.slots ? { slots: [...day.slots] as ReadingTimeSlots } : {}),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    books,
    positions: readLocalPositions(),
    ...(preferences !== undefined ? { preferences } : {}),
    ...(theme !== undefined ? { theme } : {}),
  }
}

function parsePersonalRecord(raw: unknown, index: number): PersonalRecord {
  const fail = (reason: string): never => { throw Error(`备份中的个人记录第 ${index + 1} 项无效：${reason}`) }
  if (!isPlainObject(raw)) return fail('应为对象')
  if (typeof raw.id !== 'string' || !raw.id.trim()) return fail('缺少有效 id')
  if (!isShelfStatus(raw.status)) return fail('状态无效')
  if (typeof raw.review !== 'string') return fail('感想格式无效')
  if (typeof raw.spoiler !== 'boolean') return fail('剧透标记无效')
  if (raw.score !== undefined && !isScore(raw.score)) return fail('评分超出范围')
  if (raw.date !== undefined && raw.date !== '' && !isValidDay(raw.date)) return fail('日期格式无效')
  return {
    id: raw.id,
    status: raw.status,
    review: raw.review,
    spoiler: raw.spoiler,
    ...(raw.score !== undefined ? { score: raw.score } : {}),
    ...(raw.date ? { date: raw.date } : {}),
  }
}

function parseMediaItem(raw: unknown, index: number): MediaItem {
  const fail = (reason: string): never => { throw Error(`备份中的自建条目第 ${index + 1} 项无效：${reason}`) }
  if (!isPlainObject(raw)) return fail('应为对象')
  if (typeof raw.id !== 'string' || !raw.id.trim()) return fail('缺少有效 id')
  if (!isMediaKind(raw.kind)) return fail('分类无效')
  if (!isShelfStatus(raw.status)) return fail('状态无效')
  if (typeof raw.title !== 'string' || !raw.title.trim()) return fail('缺少标题')
  if (!Array.isArray(raw.tags) || raw.tags.some(tag => typeof tag !== 'string')) return fail('标签格式无效')
  for (const field of ['subtitle', 'creator', 'year', 'publisher', 'summary', 'review', 'date', 'metadataSource', 'cover', 'sourceUrl', 'readingUrl', 'reviewUrl'] as const) {
    if (raw[field] !== undefined && typeof raw[field] !== 'string') return fail(`${field} 应为文本`)
  }
  if (raw.score !== undefined && !isScore(raw.score)) return fail('评分超出范围')
  if (raw.spoiler !== undefined && typeof raw.spoiler !== 'boolean') return fail('剧透标记无效')
  if (raw.date && !isValidDay(raw.date)) return fail('日期格式无效')
  if (raw.cover && !safeCoverUrl(raw.cover as string)) return fail('封面地址不安全')
  for (const urlField of ['sourceUrl', 'readingUrl', 'reviewUrl'] as const) {
    if (raw[urlField] && !safePublicUrl(raw[urlField] as string)) return fail(`${urlField} 链接无效`)
  }
  const item: MediaItem = {
    id: raw.id,
    kind: raw.kind,
    status: raw.status,
    title: raw.title.trim(),
    tags: [...(raw.tags as string[])],
  }
  for (const field of ['subtitle', 'creator', 'year', 'publisher', 'cover', 'summary', 'review', 'date', 'metadataSource', 'sourceUrl', 'readingUrl', 'reviewUrl'] as const) {
    if (raw[field] !== undefined) item[field] = raw[field] as string
  }
  if (raw.score !== undefined) item.score = raw.score
  if (raw.spoiler !== undefined) item.spoiler = raw.spoiler
  return item
}

function parseReadingDay(raw: unknown, index: number): ReadingDay {
  const fail = (reason: string): never => { throw Error(`备份中的阅读记录第 ${index + 1} 项无效：${reason}`) }
  if (!isPlainObject(raw)) return fail('应为对象')
  if (typeof raw.id !== 'string' || !raw.id.trim()) return fail('缺少有效 id')
  if (!isValidDay(raw.day)) return fail('日期无效')
  if (typeof raw.bookId !== 'string' || !raw.bookId.trim()) return fail('缺少 bookId')
  if (!isNonNegativeFinite(raw.milliseconds)) return fail('阅读时长无效')
  if (!isNonNegativeFinite(raw.updatedAt)) return fail('更新时间无效')
  if (raw.chars !== undefined && !isNonNegativeFinite(raw.chars)) return fail('字数无效')
  let slots: ReadingTimeSlots | undefined
  if (raw.slots !== undefined) {
    if (!Array.isArray(raw.slots) || raw.slots.length !== 4 || !raw.slots.every(isNonNegativeFinite)) {
      return fail('时段分布格式无效')
    }
    slots = [raw.slots[0], raw.slots[1], raw.slots[2], raw.slots[3]]
  }
  return {
    id: raw.id,
    day: raw.day,
    bookId: raw.bookId,
    milliseconds: raw.milliseconds,
    updatedAt: raw.updatedAt,
    ...(raw.chars !== undefined ? { chars: raw.chars } : {}),
    ...(slots ? { slots } : {}),
  }
}

function parsePrivateBookMetadata(raw: unknown, index: number): PrivateBookMetadata {
  const fail = (reason: string): never => { throw Error(`备份中的电子书元数据第 ${index + 1} 项无效：${reason}`) }
  if (!isPlainObject(raw)) return fail('metadata 应为对象')
  const metadata: PrivateBookMetadata = {}
  for (const field of ['title', 'subtitle', 'creator', 'publisher', 'year', 'summary', 'cover'] as const) {
    if (raw[field] !== undefined) {
      if (typeof raw[field] !== 'string') return fail(`${field} 应为文本`)
      if (field === 'cover' && raw[field] && !safeCoverUrl(raw[field] as string)) return fail('封面地址不安全')
      metadata[field] = raw[field] as string
    }
  }
  if (raw.tags !== undefined) {
    if (!Array.isArray(raw.tags) || raw.tags.some(tag => typeof tag !== 'string')) return fail('tags 应为字符串数组')
    metadata.tags = [...(raw.tags as string[])]
  }
  if (raw.manualFields !== undefined) {
    if (!Array.isArray(raw.manualFields) || raw.manualFields.some(field => typeof field !== 'string')) {
      return fail('manualFields 格式无效')
    }
    metadata.manualFields = raw.manualFields.filter((field): field is EditableBookMetadataField =>
      EDITABLE_FIELD_SET.has(field),
    )
  }
  if (raw.extractedVersion !== undefined) {
    if (!isNonNegativeFinite(raw.extractedVersion)) return fail('extractedVersion 无效')
    metadata.extractedVersion = raw.extractedVersion
  }
  return metadata
}

function parseSyncBook(raw: unknown, index: number): SyncBookMetadata {
  const fail = (reason: string): never => { throw Error(`备份中的电子书记录第 ${index + 1} 项无效：${reason}`) }
  if (!isPlainObject(raw)) return fail('应为对象')
  if (Object.hasOwn(raw, 'blob') && raw.blob !== undefined) return fail('备份不应包含电子书原件数据')
  if (typeof raw.id !== 'string' || !raw.id.trim()) return fail('缺少有效 id')
  if (typeof raw.filename !== 'string' || !raw.filename.trim()) return fail('缺少文件名')
  if (raw.format !== 'epub' && raw.format !== 'mobi' && raw.format !== 'pdf') return fail('格式不支持')
  if (!isNonNegativeFinite(raw.size)) return fail('文件大小无效')
  if (!isValidIsoTimestamp(raw.addedAt)) return fail('添加时间无效')
  if (raw.entryId !== null && typeof raw.entryId !== 'string') return fail('entryId 无效')
  if (typeof raw.trashed !== 'boolean') return fail('trashed 标记无效')
  return {
    id: raw.id,
    filename: raw.filename,
    format: raw.format,
    size: raw.size,
    addedAt: raw.addedAt,
    entryId: raw.entryId,
    trashed: raw.trashed,
    ...(raw.metadata !== undefined ? { metadata: parsePrivateBookMetadata(raw.metadata, index) } : {}),
  }
}

export function parseSyncSnapshot(jsonText: string): ShelfSyncSnapshot {
  if (typeof jsonText !== 'string') {
    throw Error('备份内容为空。')
  }
  if (jsonText.length > MAX_SNAPSHOT_BYTES || new TextEncoder().encode(jsonText).byteLength > MAX_SNAPSHOT_BYTES) {
    throw Error('备份文件超出大小上限（8 MB）。')
  }
  if (!jsonText.trim()) {
    throw Error('备份内容为空。')
  }
  let raw: unknown
  try {
    raw = JSON.parse(jsonText)
  } catch {
    throw Error('备份文件不是有效的 JSON 格式。')
  }
  if (!isPlainObject(raw)) {
    throw Error('备份文件顶层结构无效。')
  }
  if (raw.schemaVersion !== SYNC_SCHEMA_VERSION) {
    throw Error('不支持的备份版本，请确认文件来自书页与光影。')
  }
  if (!isValidIsoTimestamp(raw.exportedAt)) {
    throw Error('备份缺少有效的导出时间。')
  }
  if (!Array.isArray(raw.records)) throw Error('备份中的 records 应为数组。')
  if (!Array.isArray(raw.entries)) throw Error('备份中的 entries 应为数组。')
  if (!Array.isArray(raw.reading)) throw Error('备份中的 reading 应为数组。')
  if (!Array.isArray(raw.books)) throw Error('备份中的 books 应为数组。')
  if (!isPlainObject(raw.positions)) throw Error('备份中的 positions 应为对象。')

  const positions: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw.positions)) {
    if (!POSITION_KEY_PATTERN.test(key)) throw Error(`备份中包含无效的阅读位置键：${key}`)
    if (typeof value !== 'string' || value.length > MAX_POSITION_VALUE_LENGTH) {
      throw Error(`备份中的阅读位置值无效：${key}`)
    }
    if (value.length > 0) positions[key] = value
  }

  let preferences: string | undefined
  if (raw.preferences !== undefined) {
    if (typeof raw.preferences !== 'string' || !isValidPreferencesJson(raw.preferences)) {
      throw Error('备份中的阅读排版偏好格式无效。')
    }
    preferences = raw.preferences
  }

  let theme: string | undefined
  if (raw.theme !== undefined) {
    if (raw.theme !== 'light' && raw.theme !== 'dark') {
      throw Error('备份中的主题设置无效。')
    }
    theme = raw.theme
  }

  return {
    schemaVersion: SYNC_SCHEMA_VERSION,
    exportedAt: raw.exportedAt,
    records: raw.records.map(parsePersonalRecord),
    entries: raw.entries.map(parseMediaItem),
    reading: raw.reading.map(parseReadingDay),
    books: raw.books.map(parseSyncBook),
    positions,
    ...(preferences !== undefined ? { preferences } : {}),
    ...(theme !== undefined ? { theme } : {}),
  }
}

function recordRichness(record: PersonalRecord): number {
  let score = 0
  if (record.status !== 'unmarked') score += 1
  if (record.review.trim().length > 0) score += 2
  if (record.score !== undefined) score += 1
  return score
}

function mergePersonalRecord(local: PersonalRecord, remote: PersonalRecord, prefer: MergePreference): PersonalRecord {
  const localDate = local.date ?? ''
  const remoteDate = remote.date ?? ''
  if (localDate !== remoteDate) {
    return localDate > remoteDate ? { ...local } : { ...remote }
  }
  const localRichness = recordRichness(local)
  const remoteRichness = recordRichness(remote)
  let primary: PersonalRecord
  let secondary: PersonalRecord
  if (localRichness !== remoteRichness) {
    primary = localRichness > remoteRichness ? local : remote
    secondary = primary === local ? remote : local
  } else {
    primary = prefer === 'local' ? local : remote
    secondary = primary === local ? remote : local
  }
  return {
    id: primary.id,
    status: primary.status !== 'unmarked' ? primary.status : secondary.status,
    review: primary.review.trim() ? primary.review : secondary.review,
    spoiler: primary.review.trim() ? primary.spoiler : secondary.spoiler,
    ...(primary.score !== undefined
      ? { score: primary.score }
      : (secondary.score !== undefined ? { score: secondary.score } : {})),
    ...(primary.date ? { date: primary.date } : (secondary.date ? { date: secondary.date } : {})),
  }
}

function mergeMediaItem(local: MediaItem, remote: MediaItem, prefer: MergePreference): MediaItem {
  const localDate = local.date ?? ''
  const remoteDate = remote.date ?? ''
  let primary: MediaItem
  let secondary: MediaItem
  if (localDate !== remoteDate) {
    primary = localDate > remoteDate ? local : remote
    secondary = primary === local ? remote : local
  } else {
    primary = prefer === 'local' ? local : remote
    secondary = primary === local ? remote : local
  }
  const merged: MediaItem = {
    id: primary.id,
    kind: primary.kind,
    status: primary.status !== 'unmarked' ? primary.status : secondary.status,
    title: primary.title || secondary.title,
    tags: primary.tags.length > 0 ? [...primary.tags] : [...secondary.tags],
  }
  for (const field of ['subtitle', 'creator', 'year', 'publisher', 'cover', 'summary', 'review', 'date', 'metadataSource', 'sourceUrl', 'readingUrl', 'reviewUrl'] as const) {
    const value = primary[field] || secondary[field]
    if (value !== undefined) merged[field] = value
  }
  if (primary.score !== undefined || secondary.score !== undefined) {
    merged.score = primary.score ?? secondary.score
  }
  if (primary.spoiler !== undefined || secondary.spoiler !== undefined) {
    merged.spoiler = primary.spoiler ?? secondary.spoiler
  }
  return merged
}

function mergeReadingDay(local: ReadingDay, remote: ReadingDay): ReadingDay {
  const hasChars = local.chars !== undefined || remote.chars !== undefined
  const hasSlots = Boolean(local.slots || remote.slots)
  const slots: ReadingTimeSlots | undefined = hasSlots
    ? [
        Math.max(local.slots?.[0] ?? 0, remote.slots?.[0] ?? 0),
        Math.max(local.slots?.[1] ?? 0, remote.slots?.[1] ?? 0),
        Math.max(local.slots?.[2] ?? 0, remote.slots?.[2] ?? 0),
        Math.max(local.slots?.[3] ?? 0, remote.slots?.[3] ?? 0),
      ]
    : undefined
  return {
    id: local.id,
    day: local.day,
    bookId: local.bookId,
    milliseconds: Math.max(local.milliseconds, remote.milliseconds),
    updatedAt: Math.max(local.updatedAt, remote.updatedAt),
    ...(hasChars ? { chars: Math.max(local.chars ?? 0, remote.chars ?? 0) } : {}),
    ...(slots ? { slots } : {}),
  }
}

function mergeBookMetadata(
  local: PrivateBookMetadata | undefined,
  remote: PrivateBookMetadata | undefined,
  prefer: MergePreference,
): PrivateBookMetadata | undefined {
  if (!local && !remote) return undefined
  if (!local) return cloneBookMetadata(remote)
  if (!remote) return cloneBookMetadata(local)

  const primary = prefer === 'local' ? local : remote
  const secondary = primary === local ? remote : local
  const primaryManual = new Set(primary.manualFields ?? [])
  const secondaryManual = new Set(secondary.manualFields ?? [])

  const merged: PrivateBookMetadata = {}
  for (const field of editableBookMetadataFields) {
    const preferSecondary = secondaryManual.has(field) && !primaryManual.has(field) && isFilled(secondary[field])
    if (field === 'tags') {
      const value = preferSecondary
        ? secondary.tags
        : (isFilled(primary.tags) ? primary.tags : secondary.tags)
      if (value !== undefined) merged.tags = [...value]
    } else {
      const value = preferSecondary
        ? secondary[field]
        : (isFilled(primary[field]) ? primary[field] : secondary[field])
      if (value !== undefined) merged[field] = value
    }
  }
  if (Array.isArray(local.manualFields) || Array.isArray(remote.manualFields)) {
    const combined = new Set<EditableBookMetadataField>([
      ...(local.manualFields ?? []),
      ...(remote.manualFields ?? []),
    ])
    merged.manualFields = [...combined].sort()
  }
  const version = Math.max(local.extractedVersion ?? 0, remote.extractedVersion ?? 0)
  if (version > 0) merged.extractedVersion = version
  return merged
}

function mergeSyncBook(local: SyncBookMetadata, remote: SyncBookMetadata, prefer: MergePreference): SyncBookMetadata {
  const primary = prefer === 'local' ? local : remote
  const secondary = primary === local ? remote : local
  const metadata = mergeBookMetadata(local.metadata, remote.metadata, prefer)
  return {
    id: local.id,
    filename: primary.filename || secondary.filename,
    format: local.format,
    size: local.size || remote.size,
    addedAt: local.addedAt <= remote.addedAt ? local.addedAt : remote.addedAt,
    entryId: primary.entryId ?? secondary.entryId,
    trashed: primary.trashed,
    ...(metadata ? { metadata } : {}),
  }
}

export function mergeSnapshots(
  local: ShelfSyncSnapshot,
  remote: ShelfSyncSnapshot,
  options?: { prefer?: MergePreference },
): ShelfSyncSnapshot {
  const prefer: MergePreference = options?.prefer ?? 'remote'

  const recordMap = new Map<string, PersonalRecord>()
  for (const record of local.records) recordMap.set(record.id, { ...record })
  for (const record of remote.records) {
    const existing = recordMap.get(record.id)
    recordMap.set(record.id, existing ? mergePersonalRecord(existing, record, prefer) : { ...record })
  }

  const entryMap = new Map<string, MediaItem>()
  for (const entry of local.entries) entryMap.set(entry.id, { ...entry, tags: [...entry.tags] })
  for (const entry of remote.entries) {
    const existing = entryMap.get(entry.id)
    entryMap.set(entry.id, existing ? mergeMediaItem(existing, entry, prefer) : { ...entry, tags: [...entry.tags] })
  }

  const readingMap = new Map<string, ReadingDay>()
  for (const day of local.reading) {
    readingMap.set(day.id, { ...day, ...(day.slots ? { slots: [...day.slots] as ReadingTimeSlots } : {}) })
  }
  for (const day of remote.reading) {
    const existing = readingMap.get(day.id)
    readingMap.set(day.id, existing
      ? mergeReadingDay(existing, day)
      : { ...day, ...(day.slots ? { slots: [...day.slots] as ReadingTimeSlots } : {}) })
  }

  const bookMap = new Map<string, SyncBookMetadata>()
  for (const book of local.books) bookMap.set(book.id, projectBookMetadata(book))
  for (const book of remote.books) {
    const existing = bookMap.get(book.id)
    bookMap.set(book.id, existing ? mergeSyncBook(existing, book, prefer) : projectBookMetadata(book))
  }

  const positionKeys = new Set([...Object.keys(local.positions), ...Object.keys(remote.positions)])
  const positions: Record<string, string> = {}
  for (const key of [...positionKeys].sort()) {
    const localVal = local.positions[key]
    const remoteVal = remote.positions[key]
    const chosen = prefer === 'local' ? (localVal || remoteVal) : (remoteVal || localVal)
    if (chosen) positions[key] = chosen
  }

  const preferences = prefer === 'local'
    ? (local.preferences ?? remote.preferences)
    : (remote.preferences ?? local.preferences)
  const theme = prefer === 'local'
    ? (local.theme ?? remote.theme)
    : (remote.theme ?? local.theme)

  return {
    schemaVersion: SYNC_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    records: [...recordMap.values()].sort((a, b) => a.id.localeCompare(b.id)),
    entries: [...entryMap.values()].sort((a, b) => a.id.localeCompare(b.id)),
    reading: [...readingMap.values()].sort((a, b) => a.id.localeCompare(b.id)),
    books: [...bookMap.values()].sort((a, b) => a.id.localeCompare(b.id)),
    positions,
    ...(preferences !== undefined ? { preferences } : {}),
    ...(theme !== undefined ? { theme } : {}),
  }
}

export async function applySnapshot(snapshot: ShelfSyncSnapshot): Promise<void> {
  // Never include `bookFiles` in this transaction so local ebook binaries are strictly untouched.
  await runDatabaseTransaction(['books', 'records', 'reading', 'entries'], 'readwrite', transaction => {
    const recordsStore = transaction.objectStore('records')
    for (const record of snapshot.records) recordsStore.put({ ...record })

    const entriesStore = transaction.objectStore('entries')
    for (const entry of snapshot.entries) entriesStore.put({ ...entry, tags: [...entry.tags] })

    const readingStore = transaction.objectStore('reading')
    for (const day of snapshot.reading) {
      readingStore.put({
        ...day,
        ...(day.slots ? { slots: [...day.slots] as ReadingTimeSlots } : {}),
      })
    }

    const booksStore = transaction.objectStore('books')
    for (const book of snapshot.books) {
      const clean = projectBookMetadata(book)
      const request = booksStore.get(clean.id)
      request.onsuccess = () => {
        const existing = request.result as { blob?: Blob } | undefined
        // Preserve any unmigrated legacy books.blob if present.
        if (existing?.blob instanceof Blob) {
          booksStore.put({ ...clean, blob: existing.blob })
        } else {
          booksStore.put(clean)
        }
      }
    }
  }, '同步数据写入本机失败，请检查浏览器存储空间。')

  for (const [key, value] of Object.entries(snapshot.positions)) {
    if (POSITION_KEY_PATTERN.test(key) && value.length > 0) {
      writeStorage(key, value)
    }
  }
  if (snapshot.preferences !== undefined && isValidPreferencesJson(snapshot.preferences)) {
    writeStorage(storageKeys.readerPreferences, snapshot.preferences)
  }
  if (snapshot.theme === 'light' || snapshot.theme === 'dark') {
    writeStorage(storageKeys.theme, snapshot.theme)
  }
}
