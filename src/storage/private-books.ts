import { editableBookMetadataFields, maxFileBytes, validateFileHeader } from '../domain/ebook-file.ts'
import type { EditableBookMetadataField, PrivateBook, PrivateBookMetadata } from '../domain/ebook-file.ts'
import { extractPrivateBookMetadata } from '../infrastructure/ebook-extractor.ts'
import { safeCoverUrl } from '../domain/library.ts'
import { clearLocalDelete, recordLocalDelete } from './browser-storage.ts'
import { runDatabaseTransaction, runStoreRequest } from './database.ts'

type StoredPrivateBook = Omit<PrivateBook, 'blob'> & { blob?: Blob }
interface StoredBookFile {
  id: string
  data?: ArrayBuffer
  type?: string
  blob?: Blob
}

const LARGE_IMPORT_BYTES = 16 * 1024 * 1024
const MIN_VALID_EBOOK_BYTES = 4

function bookMimeType(format: PrivateBook['format']) {
  return format === 'pdf' ? 'application/pdf' : 'application/epub+zip'
}

function legacyBlobSize(book: StoredPrivateBook | undefined) {
  return book?.blob instanceof Blob ? book.blob.size : 0
}

function storedFileSize(file: StoredBookFile | undefined) {
  if (file?.data instanceof ArrayBuffer) return file.data.byteLength
  if (file?.blob instanceof Blob) return file.blob.size
  return 0
}

function storedFileToBlob(
  file: StoredBookFile | undefined,
  fallbackBlob: Blob | undefined,
  format: PrivateBook['format'],
  expectedSize: number,
) {
  const primary = file?.data instanceof ArrayBuffer && file.data.byteLength > 0
    ? new Blob([file.data], { type: file.type || bookMimeType(format) })
    : (file?.blob instanceof Blob && file.blob.size > 0 ? file.blob : undefined)
  const fallback = fallbackBlob instanceof Blob && fallbackBlob.size > 0 ? fallbackBlob : undefined
  if (primary && expectedSize > 0 && primary.size === expectedSize) return primary
  if (fallback && expectedSize > 0 && fallback.size === expectedSize) return fallback
  const candidate = primary && fallback
    ? (fallback.size > primary.size ? fallback : primary)
    : (primary ?? fallback)
  return candidate && candidate.size >= MIN_VALID_EBOOK_BYTES ? candidate : undefined
}

let hashQueue = Promise.resolve()

function toStoredBook(book: PrivateBook): StoredPrivateBook {
  const { blob: _blob, ...metadata } = book
  return metadata
}

function withEmptyBlob(book: StoredPrivateBook): PrivateBook {
  const { blob: _legacy, ...metadata } = book
  return { ...metadata, blob: new Blob() }
}

async function readStoredBook(id: string) {
  return runStoreRequest<StoredPrivateBook | undefined>('books', 'readonly', store => store.get(id))
}

async function readStoredBookFile(id: string) {
  return runStoreRequest<StoredBookFile | undefined>('bookFiles', 'readonly', store => store.get(id))
}

async function updateBook(id: string, change: (current: StoredPrivateBook | undefined) => StoredPrivateBook | undefined) {
  let item: StoredPrivateBook | undefined
  const previous = await runStoreRequest<StoredPrivateBook | undefined>('books', 'readwrite', store => {
    const request = store.get(id)
    request.onsuccess = () => {
      item = change(request.result)
      if (item) store.put(item)
    }
    return request
  })
  if (!item) throw Error('这本书已不在本机书架，请刷新后重试。')
  return { item, duplicate: Boolean(previous) }
}

async function readAndDigestFile(file: File) {
  const queued = hashQueue.then(async () => {
    const bytes = await file.arrayBuffer()
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    const id = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('')
    return { id, bytes }
  })
  hashQueue = queued.then(() => undefined, () => undefined)
  return queued
}

function mergeImportedBook(
  current: StoredPrivateBook,
  file: File,
  format: PrivateBook['format'],
  entryId: string | undefined,
): StoredPrivateBook {
  const { blob: _legacy, ...rest } = current
  return {
    ...rest,
    filename: file.name,
    format,
    size: file.size,
    entryId: entryId || current.entryId || null,
    trashed: false,
  }
}

async function upsertImportedBook(
  id: string,
  file: File,
  format: PrivateBook['format'],
  entryId: string | undefined,
  bytes: ArrayBuffer,
  mimeType: string,
  fallbackRecord: StoredPrivateBook,
) {
  let stored = fallbackRecord
  let duplicate = false
  let repaired = false
  await runDatabaseTransaction(['books', 'bookFiles'], 'readwrite', transaction => {
    const books = transaction.objectStore('books')
    const bookFiles = transaction.objectStore('bookFiles')
    const request = books.get(id)
    request.onsuccess = () => {
      const current = request.result as StoredPrivateBook | undefined
      if (!current) {
        books.put(stored)
        // 存 ArrayBuffer 而非 Blob/File，避免 Safari / iOS WKWebView IndexedDB 序列化 Blob 抛 UnknownError。
        bookFiles.put({ id, data: bytes, type: mimeType } satisfies StoredBookFile)
        return
      }
      stored = mergeImportedBook(current, file, format, entryId)
      const fileCheck = bookFiles.get(id)
      fileCheck.onsuccess = () => {
        const hasValidBookFile = storedFileSize(fileCheck.result as StoredBookFile | undefined) === bytes.byteLength
        const hadLegacy = legacyBlobSize(current) > 0
        const hadValidLegacy = legacyBlobSize(current) === bytes.byteLength
        if (!hasValidBookFile || hadLegacy) {
          // bookFiles 缺失/空/截断，或仍残留旧版 books.blob（即便存在同长度损坏副本）时，直接写入本次已校验哈希的完整原件，再同事务清旧 blob。
          bookFiles.put({ id, data: bytes, type: mimeType } satisfies StoredBookFile)
        }
        duplicate = hasValidBookFile || hadValidLegacy
        repaired = !hasValidBookFile && !hadValidLegacy
        books.put(stored)
      }
    }
  })
  return { stored, duplicate, repaired }
}

export async function importPrivateBook(file: File, entryId?: string) {
  if (!file.size || file.size > maxFileBytes) throw Error('请选择小于 100 MB 的有效电子书。')
  const header = await file.slice(0, 1024).arrayBuffer()
  const format = validateFileHeader(file.name, header)
  if (!globalThis.crypto?.subtle) throw Error('请在安全连接（HTTPS）下打开后再导入。')
  const { id, bytes } = await readAndDigestFile(file)
  const mimeType = bookMimeType(format)
  const existing = await readStoredBook(id)
  if (existing) {
    if (!legacyBlobSize(existing)) {
      const storedFile = await readStoredBookFile(id)
      if (storedFileSize(storedFile) === bytes.byteLength) {
        const result = await updateBook(id, current => current && mergeImportedBook(current, file, format, entryId))
        clearLocalDelete('books', id)
        return { item: withEmptyBlob(result.item), duplicate: true, repaired: false }
      }
    }
    const { stored, duplicate, repaired } = await upsertImportedBook(
      id, file, format, entryId, bytes, mimeType, mergeImportedBook(existing, file, format, entryId),
    )
    clearLocalDelete('books', id)
    return { item: withEmptyBlob(stored), duplicate, repaired }
  }

  const blob = file.slice(0, file.size, mimeType)
  const metadata: PrivateBookMetadata = {
    ...await extractPrivateBookMetadata(blob, file.name, format, bytes),
    manualFields: [],
  }
  const candidate: PrivateBook = {
    id,
    filename: file.name,
    format,
    size: file.size,
    blob,
    addedAt: new Date().toISOString(),
    entryId: entryId || null,
    trashed: false,
    metadata,
  }
  const { stored, duplicate, repaired } = await upsertImportedBook(
    id, file, format, entryId, bytes, mimeType, toStoredBook(candidate),
  )
  clearLocalDelete('books', id)
  return { item: duplicate || repaired ? withEmptyBlob(stored) : candidate, duplicate, repaired }
}

export interface PrivateBookImportProgress {
  completed: number
  total: number
  file: File
  result?: Awaited<ReturnType<typeof importPrivateBook>>
  error?: unknown
}

export async function importPrivateBooks(
  files: readonly File[],
  entryId?: string,
  onProgress?: (progress: PrivateBookImportProgress) => void | Promise<void>,
) {
  const results: PrivateBookImportProgress[] = []
  let nextIndex = 0
  let completed = 0
  async function worker() {
    while (nextIndex < files.length) {
      const index = nextIndex++
      const file = files[index]
      const progress: PrivateBookImportProgress = { completed: 0, total: files.length, file }
      try {
        progress.result = await importPrivateBook(file, files.length === 1 ? entryId : undefined)
      } catch (cause) {
        progress.error = cause
      }
      progress.completed = ++completed
      results[index] = progress
      await onProgress?.(progress)
    }
  }
  const hasLargeFile = files.some(file => file.size > LARGE_IMPORT_BYTES)
  await Promise.all(hasLargeFile ? [worker()] : [worker(), worker()])
  return results
}

export async function listPrivateBookMetadata() {
  const books = await runStoreRequest<StoredPrivateBook[]>('books', 'readonly', store => store.getAll())
  return books.map(withEmptyBlob)
}

export async function listPrivateBooks() {
  const books = await listPrivateBookMetadata()
  const loaded = await Promise.all(books.map(book => getPrivateBook(book.id).catch(() => undefined)))
  return loaded.filter((book): book is PrivateBook => Boolean(book))
}

export async function getPrivateBook(id: string) {
  const book = await readStoredBook(id)
  if (!book) return undefined
  const file = await readStoredBookFile(id)
  const blob = storedFileToBlob(file, book.blob, book.format, book.size)
  if (!blob) throw Error('本机缺少该电子书原件，请重新导入同一文件恢复。')
  const { blob: _legacy, ...metadata } = book
  return { ...metadata, blob }
}

function isFilled(value: string | string[] | undefined): boolean {
  return Array.isArray(value) ? value.length > 0 : typeof value === 'string' && value.trim().length > 0
}

export async function updatePrivateBookMetadata(id: string, patch: Partial<PrivateBookMetadata>) {
  if (patch.cover && !safeCoverUrl(patch.cover)) throw Error('封面地址无效，仅支持 HTTPS 链接或图片文件。')
  const changedFields = editableBookMetadataFields.filter(field => Object.hasOwn(patch, field))
  if (!changedFields.length) {
    const existing = await readStoredBook(id)
    if (!existing) throw Error('这本书已不在本机书架，请刷新后重试。')
    return withEmptyBlob(existing)
  }
  const result = await updateBook(id, current => {
    if (!current) return undefined
    const previous = current.metadata
    const manual = new Set<EditableBookMetadataField>(
      Array.isArray(previous?.manualFields)
        ? previous.manualFields
        : (!current.entryId && previous
            ? editableBookMetadataFields.filter(field => isFilled(previous[field]))
            : []),
    )
    const nextMetadata: PrivateBookMetadata = { ...previous }
    for (const field of changedFields) {
      const value = patch[field]
      if (field === 'tags') nextMetadata.tags = Array.isArray(value) ? [...value] : undefined
      else nextMetadata[field] = value as string | undefined
      if (isFilled(value)) manual.add(field)
      else manual.delete(field)
    }
    nextMetadata.manualFields = [...manual]
    return {
      ...current,
      metadata: nextMetadata,
    }
  })
  return withEmptyBlob(result.item)
}

export async function reextractPrivateBookMetadata(id: string) {
  const current = await getPrivateBook(id)
  if (!current) throw Error('这本书已不在本机书架，请刷新后重试。')
  const extracted = await extractPrivateBookMetadata(current.blob, current.filename, current.format, undefined, { strict: true })
  const updated = await updateBook(id, item => {
    if (!item) return undefined
    const previous = item.metadata
    // 历史记录无 manualFields 时无法确认字段来源：只保护已有非空值，不将其伪造为「用户手动编辑」。
    const legacyUnknown = previous !== undefined && !Array.isArray(previous.manualFields)
    const manual = new Set<EditableBookMetadataField>(previous?.manualFields ?? [])
    const merged: PrivateBookMetadata = {
      ...previous,
      ...extracted,
      manualFields: legacyUnknown ? undefined : [...manual],
    }
    for (const field of editableBookMetadataFields) {
      const keepPrevious = (legacyUnknown || manual.has(field)) && isFilled(previous?.[field])
      if (field === 'tags') merged.tags = keepPrevious ? previous?.tags : (extracted.tags ?? previous?.tags)
      else merged[field] = keepPrevious ? previous?.[field] : (extracted[field] ?? previous?.[field])
    }
    return { ...item, metadata: merged }
  })
  return withEmptyBlob(updated.item)
}

export async function backfillPrivateBookMetadata(
  books: PrivateBook[],
  onBook: (book: PrivateBook) => void,
) {
  for (const book of books) {
    if (book.metadata?.extractedVersion) continue
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    try {
      const updated = await reextractPrivateBookMetadata(book.id)
      onBook(updated)
    } catch {
      // A legacy record remains usable when background extraction is unavailable.
    }
  }
}

export async function setTrashed(id: string, trashed: boolean) {
  await updateBook(id, current => current && { ...current, trashed })
}

export async function deletePrivateBook(id: string) {
  await runDatabaseTransaction(['books', 'bookFiles'], 'readwrite', transaction => {
    transaction.objectStore('books').delete(id)
    transaction.objectStore('bookFiles').delete(id)
  })
  recordLocalDelete('books', id)
}
