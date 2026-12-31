import { editableBookMetadataFields } from '../domain/ebook-file.ts'
import type { EditableBookMetadataField, EbookFormat, PrivateBookMetadata } from '../domain/ebook-file.ts'
import { isMediaKind, isScore, isShelfStatus, safeCoverUrl, safePublicUrl } from '../domain/library.ts'
import type { MediaItem, PersonalRecord } from '../domain/library.ts'
import type { ReadingDay, ReadingDeviceContribution, ReadingTimeSlots } from '../domain/reading.ts'
import {
  readLocalDeletes,
  readPositionMeta,
  readStorage,
  storageKeys,
  writeLocalDeletes,
  writePositionMeta,
  writeStorage,
} from './browser-storage.ts'
import type { LocalSyncDeletes } from './browser-storage.ts'
import { runDatabaseTransaction, runStoreRequest } from './database.ts'
import { listPersonalRecords } from './personal-records.ts'
import { listReadingDays } from './reading-log.ts'
import { listUserEntries } from './user-entries.ts'

export const SYNC_SCHEMA_VERSION = 1
export const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024
export const MAX_SYNC_ENVELOPE_BYTES = 12 * 1024 * 1024
const MAX_PREFERENCES_LENGTH = 16 * 1024
const MAX_POSITION_VALUE_LENGTH = 4096
const POSITION_KEY_PATTERN = /^(?:shelf-position-|shelf-pdf-page-)[^\u0000-\u001f]{1,160}$/
const DEVICE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,63}$/i
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const EDITABLE_FIELD_SET = new Set<string>(editableBookMetadataFields)
const textEncoder = new TextEncoder()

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

export interface SyncDeletions {
  records?: Record<string, number>
  entries?: Record<string, number>
  books?: Record<string, number>
}

export interface ShelfSyncSnapshot {
  schemaVersion: 1
  exportedAt: string
  records: PersonalRecord[]
  entries: MediaItem[]
  reading: ReadingDay[]
  books: SyncBookMetadata[]
  positions: Record<string, string>
  positionUpdatedAt?: Record<string, number>
  deletions?: SyncDeletions
  preferences?: string
  theme?: string
}

export interface SyncBaseline {
  syncUrl: string
  bucketId: string
  version: number
  savedAt: string
  records: Record<string, string>
  entries: Record<string, string>
  books: Record<string, string>
  positions: Record<string, string>
  preferences?: string
  theme?: string
}

export type MergePreference = 'remote' | 'local'
export type SyncMergeMode = 'manual' | 'cloud'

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

export function utf8ByteLength(value: string): number {
  return textEncoder.encode(value).byteLength
}

function formatMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(',')}]`
  const keys = Object.keys(value as Record<string, unknown>).sort()
  const entries: string[] = []
  for (const key of keys) {
    const v = (value as Record<string, unknown>)[key]
    if (v !== undefined) entries.push(`${JSON.stringify(key)}:${canonicalStringify(v)}`)
  }
  return `{${entries.join(',')}}`
}

function digestValue(value: unknown): string {
  const text = canonicalStringify(value)
  let h1 = 0x811c9dc5
  let h2 = 0x050c5d1f
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ code, 0x01000193)
    h2 = Math.imul(h2 ^ ((code + i) & 0xffff), 0x01000193)
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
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

function cloneReadingDay(day: ReadingDay): ReadingDay {
  let devices: Record<string, ReadingDeviceContribution> | undefined
  if (day.devices && Object.keys(day.devices).length > 0) {
    devices = {}
    for (const key of Object.keys(day.devices).sort()) {
      const entry = day.devices[key]
      devices[key] = {
        milliseconds: entry.milliseconds,
        ...(entry.chars !== undefined ? { chars: entry.chars } : {}),
        ...(entry.slots ? { slots: [...entry.slots] as ReadingTimeSlots } : {}),
      }
    }
  }
  return {
    id: day.id,
    day: day.day,
    bookId: day.bookId,
    milliseconds: day.milliseconds,
    updatedAt: day.updatedAt,
    ...(day.chars !== undefined ? { chars: day.chars } : {}),
    ...(day.slots ? { slots: [...day.slots] as ReadingTimeSlots } : {}),
    ...(devices ? { devices } : {}),
  }
}

function cleanDeleteRecord(
  map: Record<string, number> | undefined,
  liveIds: Set<string>,
): Record<string, number> | undefined {
  if (!map) return undefined
  const out: Record<string, number> = {}
  for (const key of Object.keys(map).sort()) {
    if (!liveIds.has(key) && isNonNegativeFinite(map[key])) {
      out[key] = map[key]
    }
  }
  return Object.keys(out).length ? out : undefined
}

function normalizeDeletions(
  deletions: SyncDeletions | undefined,
  liveRecords: Set<string>,
  liveEntries: Set<string>,
  liveBooks: Set<string>,
): SyncDeletions | undefined {
  if (!deletions) return undefined
  const records = cleanDeleteRecord(deletions.records, liveRecords)
  const entries = cleanDeleteRecord(deletions.entries, liveEntries)
  const books = cleanDeleteRecord(deletions.books, liveBooks)
  if (!records && !entries && !books) return undefined
  return {
    ...(records ? { records } : {}),
    ...(entries ? { entries } : {}),
    ...(books ? { books } : {}),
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

  const sortedRecords = records.map(record => ({ ...record })).sort((a, b) => a.id.localeCompare(b.id))
  const sortedEntries = entries.map(entry => ({ ...entry, tags: [...entry.tags] })).sort((a, b) => a.id.localeCompare(b.id))
  const sortedBooks = storedBooks.map(projectBookMetadata).sort((a, b) => a.id.localeCompare(b.id))
  const positions = readLocalPositions()

  const rawMeta = readPositionMeta()
  const positionUpdatedAt: Record<string, number> = {}
  for (const key of Object.keys(positions)) {
    if (isNonNegativeFinite(rawMeta[key])) positionUpdatedAt[key] = rawMeta[key]
  }

  const deletions = normalizeDeletions(
    readLocalDeletes(),
    new Set(sortedRecords.map(r => r.id)),
    new Set(sortedEntries.map(e => e.id)),
    new Set(sortedBooks.map(b => b.id)),
  )

  const rawPreferences = readStorage(storageKeys.readerPreferences)
  const preferences = rawPreferences && isValidPreferencesJson(rawPreferences) ? rawPreferences : undefined
  const rawTheme = readStorage(storageKeys.theme)
  const theme = rawTheme === 'light' || rawTheme === 'dark' ? rawTheme : undefined

  return {
    schemaVersion: SYNC_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    records: sortedRecords,
    entries: sortedEntries,
    reading: reading.map(cloneReadingDay).sort((a, b) => a.id.localeCompare(b.id)),
    books: sortedBooks,
    positions,
    ...(Object.keys(positionUpdatedAt).length ? { positionUpdatedAt } : {}),
    ...(deletions ? { deletions } : {}),
    ...(preferences !== undefined ? { preferences } : {}),
    ...(theme !== undefined ? { theme } : {}),
  }
}

export function serializeSyncSnapshot(
  snapshot: ShelfSyncSnapshot,
  options?: { pretty?: boolean; verifyReadable?: boolean },
): { json: string; bytes: number } {
  let json = options?.pretty ? JSON.stringify(snapshot, null, 2) : JSON.stringify(snapshot)
  let bytes = utf8ByteLength(json)
  if (options?.pretty && bytes > MAX_SNAPSHOT_BYTES) {
    json = JSON.stringify(snapshot)
    bytes = utf8ByteLength(json)
  }
  if (bytes > MAX_SNAPSHOT_BYTES) {
    throw Error(`同步快照体积（${formatMiB(bytes)}）超出 8 MiB 上限，请精简长感想或自建封面图片后重试。`)
  }
  if (options?.verifyReadable) {
    parseSyncSnapshot(json)
  }
  return { json, bytes }
}

export function buildSyncBaseline(
  snapshot: ShelfSyncSnapshot,
  syncUrl: string,
  bucketId: string,
  version: number,
): SyncBaseline {
  const records: Record<string, string> = {}
  for (const record of snapshot.records) records[record.id] = digestValue(record)
  const entries: Record<string, string> = {}
  for (const entry of snapshot.entries) entries[entry.id] = digestValue(entry)
  const books: Record<string, string> = {}
  for (const book of snapshot.books) books[book.id] = digestValue(book)
  const positions: Record<string, string> = {}
  for (const [key, value] of Object.entries(snapshot.positions)) positions[key] = value
  return {
    syncUrl,
    bucketId,
    version,
    savedAt: new Date().toISOString(),
    records,
    entries,
    books,
    positions,
    ...(snapshot.preferences !== undefined ? { preferences: snapshot.preferences } : {}),
    ...(snapshot.theme !== undefined ? { theme: snapshot.theme } : {}),
  }
}

function parseStringRecord(raw: unknown): Record<string, string> | null {
  if (!isPlainObject(raw)) return null
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== 'string') return null
    out[key] = value
  }
  return out
}

export function loadSyncBaseline(syncUrl: string, bucketId: string): SyncBaseline | undefined {
  const raw = readStorage(storageKeys.syncBaseline)
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!isPlainObject(parsed)) return undefined
    if (parsed.syncUrl !== syncUrl || parsed.bucketId !== bucketId) return undefined
    if (typeof parsed.version !== 'number' || !Number.isInteger(parsed.version) || parsed.version < 1) return undefined
    if (typeof parsed.savedAt !== 'string') return undefined
    const records = parseStringRecord(parsed.records)
    const entries = parseStringRecord(parsed.entries)
    const books = parseStringRecord(parsed.books)
    const positions = parseStringRecord(parsed.positions)
    if (!records || !entries || !books || !positions) return undefined
    return {
      syncUrl: parsed.syncUrl,
      bucketId: parsed.bucketId,
      version: parsed.version,
      savedAt: parsed.savedAt,
      records,
      entries,
      books,
      positions,
      ...(typeof parsed.preferences === 'string' ? { preferences: parsed.preferences } : {}),
      ...(typeof parsed.theme === 'string' ? { theme: parsed.theme } : {}),
    }
  } catch {
    return undefined
  }
}

export function saveSyncBaseline(baseline: SyncBaseline): boolean {
  return writeStorage(storageKeys.syncBaseline, JSON.stringify(baseline))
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

function parseSlots(raw: unknown): ReadingTimeSlots | null {
  if (!Array.isArray(raw) || raw.length !== 4 || !raw.every(isNonNegativeFinite)) return null
  return [raw[0], raw[1], raw[2], raw[3]]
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
    const parsedSlots = parseSlots(raw.slots)
    if (!parsedSlots) return fail('时段分布格式无效')
    slots = parsedSlots
  }
  let devices: Record<string, ReadingDeviceContribution> | undefined
  if (raw.devices !== undefined) {
    if (!isPlainObject(raw.devices)) return fail('设备增量格式无效')
    devices = {}
    for (const [devId, entry] of Object.entries(raw.devices)) {
      if (!DEVICE_ID_PATTERN.test(devId) || !isPlainObject(entry)) return fail('设备增量条目无效')
      if (!isNonNegativeFinite(entry.milliseconds)) return fail('设备阅读时长无效')
      if (entry.chars !== undefined && !isNonNegativeFinite(entry.chars)) return fail('设备字数无效')
      let devSlots: ReadingTimeSlots | undefined
      if (entry.slots !== undefined) {
        const parsedDevSlots = parseSlots(entry.slots)
        if (!parsedDevSlots) return fail('设备时段分布格式无效')
        devSlots = parsedDevSlots
      }
      devices[devId] = {
        milliseconds: entry.milliseconds,
        ...(entry.chars !== undefined ? { chars: entry.chars } : {}),
        ...(devSlots ? { slots: devSlots } : {}),
      }
    }
    if (!Object.keys(devices).length) devices = undefined
  }
  return {
    id: raw.id,
    day: raw.day,
    bookId: raw.bookId,
    milliseconds: raw.milliseconds,
    updatedAt: raw.updatedAt,
    ...(raw.chars !== undefined ? { chars: raw.chars } : {}),
    ...(slots ? { slots } : {}),
    ...(devices ? { devices } : {}),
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

function parseDeletionBucket(raw: unknown, label: string): Record<string, number> | undefined {
  if (raw === undefined) return undefined
  if (!isPlainObject(raw)) throw Error(`备份中的删除记录（${label}）格式无效。`)
  const out: Record<string, number> = {}
  for (const [id, ts] of Object.entries(raw)) {
    if (!id.trim() || !isNonNegativeFinite(ts)) throw Error(`备份中的删除记录（${label}）包含无效项。`)
    out[id] = ts
  }
  return Object.keys(out).length ? out : undefined
}

export function parseSyncSnapshot(jsonText: string): ShelfSyncSnapshot {
  if (typeof jsonText !== 'string') {
    throw Error('备份内容为空。')
  }
  if (jsonText.length > MAX_SNAPSHOT_BYTES || utf8ByteLength(jsonText) > MAX_SNAPSHOT_BYTES) {
    throw Error('备份文件超出大小上限（8 MiB）。')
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

  let positionUpdatedAt: Record<string, number> | undefined
  if (raw.positionUpdatedAt !== undefined) {
    if (!isPlainObject(raw.positionUpdatedAt)) throw Error('备份中的阅读位置时间戳格式无效。')
    positionUpdatedAt = {}
    for (const [key, value] of Object.entries(raw.positionUpdatedAt)) {
      if (!POSITION_KEY_PATTERN.test(key) || !isNonNegativeFinite(value)) {
        throw Error(`备份中的阅读位置时间戳无效：${key}`)
      }
      positionUpdatedAt[key] = value
    }
    if (!Object.keys(positionUpdatedAt).length) positionUpdatedAt = undefined
  }

  let deletions: SyncDeletions | undefined
  if (raw.deletions !== undefined) {
    if (!isPlainObject(raw.deletions)) throw Error('备份中的 deletions 格式无效。')
    const records = parseDeletionBucket(raw.deletions.records, 'records')
    const entries = parseDeletionBucket(raw.deletions.entries, 'entries')
    const books = parseDeletionBucket(raw.deletions.books, 'books')
    if (records || entries || books) {
      deletions = {
        ...(records ? { records } : {}),
        ...(entries ? { entries } : {}),
        ...(books ? { books } : {}),
      }
    }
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
    ...(positionUpdatedAt ? { positionUpdatedAt } : {}),
    ...(deletions ? { deletions } : {}),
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

function sumSlots(slots: ReadingTimeSlots | undefined): number {
  return slots ? slots[0] + slots[1] + slots[2] + slots[3] : 0
}

function extractUnattributed(day: ReadingDay): {
  milliseconds: number
  chars: number
  slots?: ReadingTimeSlots
} {
  let devMs = 0
  let devChars = 0
  const devSlots: ReadingTimeSlots = [0, 0, 0, 0]
  if (day.devices) {
    for (const entry of Object.values(day.devices)) {
      devMs += entry.milliseconds
      devChars += entry.chars ?? 0
      if (entry.slots) {
        for (let i = 0; i < 4; i++) devSlots[i] += entry.slots[i]
      }
    }
  }
  const slots: ReadingTimeSlots | undefined = day.slots
    ? [
        Math.max(0, day.slots[0] - devSlots[0]),
        Math.max(0, day.slots[1] - devSlots[1]),
        Math.max(0, day.slots[2] - devSlots[2]),
        Math.max(0, day.slots[3] - devSlots[3]),
      ]
    : undefined
  return {
    milliseconds: Math.max(0, day.milliseconds - devMs),
    chars: Math.max(0, (day.chars ?? 0) - devChars),
    slots,
  }
}

/**
 * 合并单日单书阅读统计：
 * - 带 `devices` 归属的新数据按设备取逐项最大值再求和，可精确区分两端独立增量与共享历史，且重复合并严格幂等；
 * - 缺少 `devices` 的历史数据保守按时段取最大值并保证 `milliseconds >= sum(slots)`（不重算共享历史，但两份旧数据在同一 6 小时时段内的独立阅读无法区分，会保守取较大值）。
 */
function mergeReadingDay(local: ReadingDay, remote: ReadingDay): ReadingDay {
  const hasChars = local.chars !== undefined || remote.chars !== undefined
  const hasSlots = Boolean(local.slots || remote.slots)

  const localUnattr = extractUnattributed(local)
  const remoteUnattr = extractUnattributed(remote)
  const unattrSlots: ReadingTimeSlots | undefined = (localUnattr.slots || remoteUnattr.slots)
    ? [
        Math.max(localUnattr.slots?.[0] ?? 0, remoteUnattr.slots?.[0] ?? 0),
        Math.max(localUnattr.slots?.[1] ?? 0, remoteUnattr.slots?.[1] ?? 0),
        Math.max(localUnattr.slots?.[2] ?? 0, remoteUnattr.slots?.[2] ?? 0),
        Math.max(localUnattr.slots?.[3] ?? 0, remoteUnattr.slots?.[3] ?? 0),
      ]
    : undefined
  const unattrMs = Math.max(localUnattr.milliseconds, remoteUnattr.milliseconds, sumSlots(unattrSlots))
  const unattrChars = Math.max(localUnattr.chars, remoteUnattr.chars)

  const devIds = new Set([
    ...Object.keys(local.devices ?? {}),
    ...Object.keys(remote.devices ?? {}),
  ])
  let devices: Record<string, ReadingDeviceContribution> | undefined
  let devTotalMs = 0
  let devTotalChars = 0
  const devTotalSlots: ReadingTimeSlots = [0, 0, 0, 0]

  if (devIds.size > 0) {
    devices = {}
    for (const devId of [...devIds].sort()) {
      const l = local.devices?.[devId]
      const r = remote.devices?.[devId]
      const devHasChars = l?.chars !== undefined || r?.chars !== undefined
      const devHasSlots = Boolean(l?.slots || r?.slots)
      const slots: ReadingTimeSlots | undefined = devHasSlots
        ? [
            Math.max(l?.slots?.[0] ?? 0, r?.slots?.[0] ?? 0),
            Math.max(l?.slots?.[1] ?? 0, r?.slots?.[1] ?? 0),
            Math.max(l?.slots?.[2] ?? 0, r?.slots?.[2] ?? 0),
            Math.max(l?.slots?.[3] ?? 0, r?.slots?.[3] ?? 0),
          ]
        : undefined
      const milliseconds = Math.max(l?.milliseconds ?? 0, r?.milliseconds ?? 0, sumSlots(slots))
      const chars = devHasChars ? Math.max(l?.chars ?? 0, r?.chars ?? 0) : undefined
      devices[devId] = {
        milliseconds,
        ...(chars !== undefined ? { chars } : {}),
        ...(slots ? { slots } : {}),
      }
      devTotalMs += milliseconds
      devTotalChars += chars ?? 0
      if (slots) {
        for (let i = 0; i < 4; i++) devTotalSlots[i] += slots[i]
      }
    }
  }

  const slots: ReadingTimeSlots | undefined = hasSlots
    ? [
        (unattrSlots?.[0] ?? 0) + devTotalSlots[0],
        (unattrSlots?.[1] ?? 0) + devTotalSlots[1],
        (unattrSlots?.[2] ?? 0) + devTotalSlots[2],
        (unattrSlots?.[3] ?? 0) + devTotalSlots[3],
      ]
    : undefined
  const milliseconds = Math.max(unattrMs + devTotalMs, sumSlots(slots))
  const totalChars = unattrChars + devTotalChars

  return {
    id: local.id,
    day: local.day,
    bookId: local.bookId,
    milliseconds,
    updatedAt: Math.max(local.updatedAt, remote.updatedAt),
    ...(hasChars ? { chars: totalChars } : {}),
    ...(slots ? { slots } : {}),
    ...(devices ? { devices } : {}),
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

function resolveCollection<T extends { id: string }>(
  localItems: readonly T[],
  remoteItems: readonly T[],
  options: {
    mode: SyncMergeMode
    baseDigests?: Record<string, string>
    localDeletes?: Record<string, number>
    remoteDeletes?: Record<string, number>
    clone: (item: T) => T
    mergeConflict: (local: T, remote: T) => T
    now: number
  },
): { items: T[]; deletions: Record<string, number> } {
  const localMap = new Map(localItems.map(item => [item.id, item]))
  const remoteMap = new Map(remoteItems.map(item => [item.id, item]))
  const ids = new Set<string>([
    ...localMap.keys(),
    ...remoteMap.keys(),
    ...Object.keys(options.localDeletes ?? {}),
    ...Object.keys(options.remoteDeletes ?? {}),
  ])

  const merged: T[] = []
  const mergedDeletes: Record<string, number> = {}

  for (const id of [...ids].sort()) {
    const localItem = localMap.get(id)
    const remoteItem = remoteMap.get(id)
    const baseDigest = options.mode === 'cloud' ? options.baseDigests?.[id] : undefined
    const localDeleteTs = options.mode === 'cloud' ? options.localDeletes?.[id] : undefined
    const remoteDeleteTs = options.mode === 'cloud' ? options.remoteDeletes?.[id] : undefined

    if (localItem && remoteItem) {
      if (baseDigest !== undefined) {
        const localChanged = digestValue(localItem) !== baseDigest
        const remoteChanged = digestValue(remoteItem) !== baseDigest
        if (localChanged && !remoteChanged) {
          merged.push(options.clone(localItem))
          continue
        }
        if (!localChanged && remoteChanged) {
          merged.push(options.clone(remoteItem))
          continue
        }
        if (!localChanged && !remoteChanged) {
          merged.push(options.clone(localItem))
          continue
        }
      }
      merged.push(options.mergeConflict(localItem, remoteItem))
      continue
    }

    if (localItem && !remoteItem) {
      if (options.mode === 'cloud') {
        const deletedOnRemote = remoteDeleteTs !== undefined || baseDigest !== undefined
        const localChanged = baseDigest !== undefined && digestValue(localItem) !== baseDigest
        if (deletedOnRemote && !localChanged) {
          mergedDeletes[id] = remoteDeleteTs ?? options.now
          continue
        }
      }
      merged.push(options.clone(localItem))
      continue
    }

    if (!localItem && remoteItem) {
      if (options.mode === 'cloud') {
        const deletedOnLocal = localDeleteTs !== undefined || baseDigest !== undefined
        const remoteChanged = baseDigest !== undefined && digestValue(remoteItem) !== baseDigest
        if (deletedOnLocal && !remoteChanged) {
          mergedDeletes[id] = localDeleteTs ?? options.now
          continue
        }
      }
      merged.push(options.clone(remoteItem))
      continue
    }

    // Absent on both sides: preserve tombstone in cloud mode so offline devices receive the deletion later.
    if (options.mode === 'cloud' && (localDeleteTs !== undefined || remoteDeleteTs !== undefined)) {
      mergedDeletes[id] = Math.max(localDeleteTs ?? 0, remoteDeleteTs ?? 0)
    }
  }

  return { items: merged, deletions: mergedDeletes }
}

function resolveScalar(
  localVal: string | undefined,
  remoteVal: string | undefined,
  baseVal: string | undefined,
  mode: SyncMergeMode,
  prefer: MergePreference,
): string | undefined {
  if (localVal === remoteVal) return localVal
  if (mode === 'cloud' && baseVal !== undefined) {
    const localChanged = localVal !== baseVal
    const remoteChanged = remoteVal !== baseVal
    if (localChanged && !remoteChanged) return localVal
    if (!localChanged && remoteChanged) return remoteVal
  }
  return prefer === 'local' ? (localVal ?? remoteVal) : (remoteVal ?? localVal)
}

export function attachSameRevisionDeletions(
  local: ShelfSyncSnapshot,
  remote: ShelfSyncSnapshot,
  base: SyncBaseline | undefined,
  now = Date.now(),
): ShelfSyncSnapshot {
  const liveRecords = new Set(local.records.map(r => r.id))
  const liveEntries = new Set(local.entries.map(e => e.id))
  const liveBooks = new Set(local.books.map(b => b.id))

  const buildBucket = (
    liveIds: Set<string>,
    baseIds: Record<string, string> | undefined,
    localDel: Record<string, number> | undefined,
    remoteDel: Record<string, number> | undefined,
  ) => {
    const out: Record<string, number> = {}
    for (const [id, ts] of Object.entries(remoteDel ?? {})) {
      if (!liveIds.has(id)) out[id] = Math.max(out[id] ?? 0, ts)
    }
    for (const [id, ts] of Object.entries(localDel ?? {})) {
      if (!liveIds.has(id)) out[id] = Math.max(out[id] ?? 0, ts)
    }
    for (const id of Object.keys(baseIds ?? {})) {
      if (!liveIds.has(id) && out[id] === undefined) out[id] = now
    }
    return Object.keys(out).length ? out : undefined
  }

  const records = buildBucket(liveRecords, base?.records, local.deletions?.records, remote.deletions?.records)
  const entries = buildBucket(liveEntries, base?.entries, local.deletions?.entries, remote.deletions?.entries)
  const books = buildBucket(liveBooks, base?.books, local.deletions?.books, remote.deletions?.books)
  const deletions = records || entries || books
    ? {
        ...(records ? { records } : {}),
        ...(entries ? { entries } : {}),
        ...(books ? { books } : {}),
      }
    : undefined

  return {
    ...local,
    ...(deletions ? { deletions } : {}),
  }
}

export function mergeSnapshots(
  local: ShelfSyncSnapshot,
  remote: ShelfSyncSnapshot,
  options?: { prefer?: MergePreference; mode?: SyncMergeMode; base?: SyncBaseline },
): ShelfSyncSnapshot {
  const prefer: MergePreference = options?.prefer ?? 'remote'
  const mode: SyncMergeMode = options?.mode ?? 'manual'
  const base = mode === 'cloud' ? options?.base : undefined
  const now = Date.now()

  const recordsRes = resolveCollection(local.records, remote.records, {
    mode,
    baseDigests: base?.records,
    localDeletes: local.deletions?.records,
    remoteDeletes: remote.deletions?.records,
    clone: item => ({ ...item }),
    mergeConflict: (l, r) => mergePersonalRecord(l, r, prefer),
    now,
  })

  const entriesRes = resolveCollection(local.entries, remote.entries, {
    mode,
    baseDigests: base?.entries,
    localDeletes: local.deletions?.entries,
    remoteDeletes: remote.deletions?.entries,
    clone: item => ({ ...item, tags: [...item.tags] }),
    mergeConflict: (l, r) => mergeMediaItem(l, r, prefer),
    now,
  })

  const readingMap = new Map<string, ReadingDay>()
  for (const day of local.reading) readingMap.set(day.id, cloneReadingDay(day))
  for (const day of remote.reading) {
    const existing = readingMap.get(day.id)
    readingMap.set(day.id, existing ? mergeReadingDay(existing, day) : cloneReadingDay(day))
  }

  const booksRes = resolveCollection(local.books, remote.books, {
    mode,
    baseDigests: base?.books,
    localDeletes: local.deletions?.books,
    remoteDeletes: remote.deletions?.books,
    clone: projectBookMetadata,
    mergeConflict: (l, r) => mergeSyncBook(l, r, prefer),
    now,
  })

  const positionKeys = new Set([...Object.keys(local.positions), ...Object.keys(remote.positions)])
  const positions: Record<string, string> = {}
  const positionUpdatedAt: Record<string, number> = {}
  const localExportTs = Date.parse(local.exportedAt)
  const remoteExportTs = Date.parse(remote.exportedAt)

  for (const key of [...positionKeys].sort()) {
    const localVal = local.positions[key]
    const remoteVal = remote.positions[key]
    const localTs = local.positionUpdatedAt?.[key]
    const remoteTs = remote.positionUpdatedAt?.[key]

    if (localVal && !remoteVal) {
      positions[key] = localVal
      if (localTs !== undefined) positionUpdatedAt[key] = localTs
      continue
    }
    if (!localVal && remoteVal) {
      positions[key] = remoteVal
      if (remoteTs !== undefined) positionUpdatedAt[key] = remoteTs
      continue
    }
    if (!localVal || !remoteVal) continue

    if (localVal === remoteVal) {
      positions[key] = localVal
      if (localTs !== undefined || remoteTs !== undefined) {
        positionUpdatedAt[key] = Math.max(localTs ?? 0, remoteTs ?? 0)
      }
      continue
    }

    let winner: 'local' | 'remote' | undefined
    if (base) {
      const baseVal = base.positions[key]
      const localChanged = localVal !== baseVal
      const remoteChanged = remoteVal !== baseVal
      if (localChanged && !remoteChanged) winner = 'local'
      else if (!localChanged && remoteChanged) winner = 'remote'
    }
    if (!winner) {
      if (localTs !== undefined && remoteTs !== undefined && localTs !== remoteTs) {
        winner = localTs > remoteTs ? 'local' : 'remote'
      } else if (localTs !== undefined && remoteTs === undefined && Number.isFinite(remoteExportTs) && localTs > remoteExportTs) {
        winner = 'local'
      } else if (remoteTs !== undefined && localTs === undefined && Number.isFinite(localExportTs) && remoteTs > localExportTs) {
        winner = 'remote'
      } else {
        winner = prefer
      }
    }

    positions[key] = winner === 'local' ? localVal : remoteVal
    const chosenTs = winner === 'local' ? localTs : remoteTs
    if (chosenTs !== undefined) {
      positionUpdatedAt[key] = chosenTs
    } else if (base) {
      positionUpdatedAt[key] = now
    }
  }

  const deletions = mode === 'cloud'
    ? normalizeDeletions(
        { records: recordsRes.deletions, entries: entriesRes.deletions, books: booksRes.deletions },
        new Set(recordsRes.items.map(r => r.id)),
        new Set(entriesRes.items.map(e => e.id)),
        new Set(booksRes.items.map(b => b.id)),
      )
    : undefined

  const preferences = resolveScalar(local.preferences, remote.preferences, base?.preferences, mode, prefer)
  const theme = resolveScalar(local.theme, remote.theme, base?.theme, mode, prefer)

  return {
    schemaVersion: SYNC_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    records: recordsRes.items,
    entries: entriesRes.items,
    reading: [...readingMap.values()].sort((a, b) => a.id.localeCompare(b.id)),
    books: booksRes.items,
    positions,
    ...(Object.keys(positionUpdatedAt).length ? { positionUpdatedAt } : {}),
    ...(deletions ? { deletions } : {}),
    ...(preferences !== undefined ? { preferences } : {}),
    ...(theme !== undefined ? { theme } : {}),
  }
}

export function syncLocalDeletesFromSnapshot(snapshot: ShelfSyncSnapshot): void {
  const next: LocalSyncDeletes = {
    records: { ...(snapshot.deletions?.records ?? {}) },
    entries: { ...(snapshot.deletions?.entries ?? {}) },
    books: { ...(snapshot.deletions?.books ?? {}) },
  }
  for (const record of snapshot.records) delete next.records[record.id]
  for (const entry of snapshot.entries) delete next.entries[entry.id]
  for (const book of snapshot.books) delete next.books[book.id]
  writeLocalDeletes(next)
}

export async function applySnapshot(
  snapshot: ShelfSyncSnapshot,
  options?: { mode?: SyncMergeMode },
): Promise<void> {
  const mode: SyncMergeMode = options?.mode ?? 'manual'
  const keepRecordIds = new Set(snapshot.records.map(r => r.id))
  const keepEntryIds = new Set(snapshot.entries.map(e => e.id))
  const deletedBookIds = new Set(Object.keys(snapshot.deletions?.books ?? {}))

  // Never include `bookFiles` in this transaction so local ebook binaries are strictly untouched.
  await runDatabaseTransaction(['books', 'records', 'reading', 'entries'], 'readwrite', transaction => {
    const recordsStore = transaction.objectStore('records')
    for (const record of snapshot.records) recordsStore.put({ ...record })
    if (mode === 'cloud') {
      const keyReq = recordsStore.getAllKeys()
      keyReq.onsuccess = () => {
        for (const key of keyReq.result) {
          if (typeof key === 'string' && !key.startsWith('example-') && !keepRecordIds.has(key)) {
            recordsStore.delete(key)
          }
        }
      }
    }

    const entriesStore = transaction.objectStore('entries')
    for (const entry of snapshot.entries) entriesStore.put({ ...entry, tags: [...entry.tags] })
    if (mode === 'cloud') {
      const keyReq = entriesStore.getAllKeys()
      keyReq.onsuccess = () => {
        for (const key of keyReq.result) {
          if (typeof key === 'string' && !keepEntryIds.has(key)) {
            entriesStore.delete(key)
          }
        }
      }
    }

    const readingStore = transaction.objectStore('reading')
    for (const day of snapshot.reading) {
      readingStore.put(cloneReadingDay(day))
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
    if (mode === 'cloud' && deletedBookIds.size > 0) {
      for (const bookId of deletedBookIds) {
        const request = booksStore.get(bookId)
        request.onsuccess = () => {
          const existing = request.result as { blob?: Blob } | undefined
          // Protect any legacy inline blob even when metadata tombstone arrives.
          if (existing && !(existing.blob instanceof Blob)) {
            booksStore.delete(bookId)
          }
        }
      }
    }
  }, '同步数据写入本机失败，请检查浏览器存储空间。')

  const nextMeta = readPositionMeta()
  let metaChanged = false
  for (const [key, value] of Object.entries(snapshot.positions)) {
    if (POSITION_KEY_PATTERN.test(key) && value.length > 0) {
      writeStorage(key, value)
      const ts = snapshot.positionUpdatedAt?.[key]
      if (ts !== undefined && nextMeta[key] !== ts) {
        nextMeta[key] = ts
        metaChanged = true
      }
    }
  }
  if (metaChanged) writePositionMeta(nextMeta)

  if (snapshot.preferences !== undefined && isValidPreferencesJson(snapshot.preferences)) {
    writeStorage(storageKeys.readerPreferences, snapshot.preferences)
  }
  if (snapshot.theme === 'light' || snapshot.theme === 'dark') {
    writeStorage(storageKeys.theme, snapshot.theme)
  }

  if (mode === 'cloud') {
    syncLocalDeletesFromSnapshot(snapshot)
  }
}
