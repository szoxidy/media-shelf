export const storageKeys = {
  theme: 'shelf-theme',
  readerPreferences: 'shelf-reader-preferences',
  syncConfig: 'shelf-sync-config',
  syncPassphrase: 'shelf-sync-passphrase',
  syncDeviceId: 'shelf-sync-device-id',
  syncBaseline: 'shelf-sync-baseline',
  syncDeletes: 'shelf-sync-deletes',
  positionMeta: 'shelf-position-meta',
  epubPosition: (bookId: string) => `shelf-position-${bookId}`,
  pdfPage: (bookId: string) => `shelf-pdf-page-${bookId}`,
} as const

export type SyncDeleteBucket = 'records' | 'entries' | 'books'
export interface LocalSyncDeletes {
  records: Record<string, number>
  entries: Record<string, number>
  books: Record<string, number>
}

const DEVICE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{3,47}$/i

export function readStorage(key: string): string | null {
  try { return localStorage.getItem(key) }
  catch { return null }
}

export function writeStorage(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

export function removeStorage(key: string): boolean {
  try {
    localStorage.removeItem(key)
    return true
  } catch {
    return false
  }
}

function generateDeviceId(): string {
  const bytes = new Uint8Array(8)
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes)
    return `dev-${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`
  }
  return `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function getOrCreateDeviceId(): string {
  const existing = readStorage(storageKeys.syncDeviceId)
  if (existing && DEVICE_ID_PATTERN.test(existing)) return existing
  const created = generateDeviceId()
  writeStorage(storageKeys.syncDeviceId, created)
  return created
}

export function readPositionMeta(): Record<string, number> {
  const raw = readStorage(storageKeys.positionMeta)
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, number> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) out[key] = value
    }
    return out
  } catch {
    return {}
  }
}

export function writePositionMeta(meta: Record<string, number>): boolean {
  if (!Object.keys(meta).length) return removeStorage(storageKeys.positionMeta)
  return writeStorage(storageKeys.positionMeta, JSON.stringify(meta))
}

export function saveReadingPosition(key: string, value: string, now = Date.now()): boolean {
  const previous = readStorage(key)
  const written = writeStorage(key, value)
  if (written && value.length > 0 && value !== previous) {
    const meta = readPositionMeta()
    meta[key] = now
    writePositionMeta(meta)
  }
  return written
}

function emptyDeletes(): LocalSyncDeletes {
  return { records: {}, entries: {}, books: {} }
}

function parseDeleteMap(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, number> = {}
  for (const [id, ts] of Object.entries(raw as Record<string, unknown>)) {
    if (id.trim() && typeof ts === 'number' && Number.isFinite(ts) && ts >= 0) out[id] = ts
  }
  return out
}

export function readLocalDeletes(): LocalSyncDeletes {
  const raw = readStorage(storageKeys.syncDeletes)
  if (!raw) return emptyDeletes()
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return emptyDeletes()
    return {
      records: parseDeleteMap(parsed.records),
      entries: parseDeleteMap(parsed.entries),
      books: parseDeleteMap(parsed.books),
    }
  } catch {
    return emptyDeletes()
  }
}

export function writeLocalDeletes(deletes: LocalSyncDeletes): boolean {
  const hasAny = Object.keys(deletes.records).length > 0
    || Object.keys(deletes.entries).length > 0
    || Object.keys(deletes.books).length > 0
  if (!hasAny) return removeStorage(storageKeys.syncDeletes)
  return writeStorage(storageKeys.syncDeletes, JSON.stringify(deletes))
}

export function recordLocalDelete(bucket: SyncDeleteBucket, id: string, now = Date.now()): void {
  if (!id.trim()) return
  const deletes = readLocalDeletes()
  deletes[bucket][id] = now
  writeLocalDeletes(deletes)
}

export function clearLocalDelete(bucket: SyncDeleteBucket, id: string): void {
  const deletes = readLocalDeletes()
  if (!Object.hasOwn(deletes[bucket], id)) return
  delete deletes[bucket][id]
  writeLocalDeletes(deletes)
}
