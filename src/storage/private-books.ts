import { maxFileBytes, validateFileHeader } from '../domain/ebook-file.ts'
import type { PrivateBook, PrivateBookMetadata } from '../domain/ebook-file.ts'
import { extractPrivateBookMetadata } from '../infrastructure/ebook-extractor.ts'
import { safeCoverUrl } from '../domain/library.ts'
import { runDatabaseTransaction, runStoreRequest } from './database.ts'

type StoredPrivateBook = Omit<PrivateBook, 'blob'>

let hashQueue = Promise.resolve()

function toStoredBook(book: PrivateBook): StoredPrivateBook {
  const { blob: _blob, ...metadata } = book
  return metadata
}

function withEmptyBlob(book: StoredPrivateBook): PrivateBook {
  return { ...book, blob: new Blob() }
}

async function readStoredBook(id: string) {
  return runStoreRequest<StoredPrivateBook | undefined>('books', 'readonly', store => store.get(id))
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

async function digestFile(file: File) {
  const queued = hashQueue.then(async () => {
    let bytes: ArrayBuffer | undefined = await file.arrayBuffer()
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    bytes = undefined
    return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('')
  })
  hashQueue = queued.then(() => undefined, () => undefined)
  return queued
}

export async function importPrivateBook(file: File, entryId?: string) {
  if (!file.size || file.size > maxFileBytes) throw Error('请选择小于 100 MB 的有效电子书。')
  const header = await file.slice(0, 1024).arrayBuffer()
  const format = validateFileHeader(file.name, header)
  if (!globalThis.crypto?.subtle) throw Error('请在安全连接（HTTPS）下打开后再导入。')
  const id = await digestFile(file)
  const existing = await readStoredBook(id)
  if (existing) {
    const result = await updateBook(id, current => current && ({
      ...current,
      filename: file.name,
      format,
      size: file.size,
      entryId: entryId || current.entryId || null,
      trashed: false,
    }))
    return { item: withEmptyBlob(result.item), duplicate: true }
  }

  const blob = file.slice(0, file.size, format === 'pdf' ? 'application/pdf' : 'application/epub+zip')
  const metadata = await extractPrivateBookMetadata(blob, file.name, format)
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
  let stored: StoredPrivateBook = toStoredBook(candidate)
  let duplicate = false
  await runDatabaseTransaction(['books', 'bookFiles'], 'readwrite', transaction => {
    const books = transaction.objectStore('books')
    const bookFiles = transaction.objectStore('bookFiles')
    const request = books.get(id)
    request.onsuccess = () => {
      const current = request.result as StoredPrivateBook | undefined
      if (current) {
        duplicate = true
        stored = {
          ...current,
          filename: file.name,
          format,
          size: file.size,
          entryId: entryId || current.entryId || null,
          trashed: false,
        }
        books.put(stored)
        return
      }
      books.put(stored)
      bookFiles.put({ id, blob })
    }
  })
  return { item: duplicate ? withEmptyBlob(stored) : candidate, duplicate }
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
  await Promise.all([worker(), worker()])
  return results
}

export async function listPrivateBookMetadata() {
  const books = await runStoreRequest<StoredPrivateBook[]>('books', 'readonly', store => store.getAll())
  return books.map(withEmptyBlob)
}

export async function listPrivateBooks() {
  const books = await listPrivateBookMetadata()
  const loaded = await Promise.all(books.map(book => getPrivateBook(book.id)))
  return loaded.filter((book): book is PrivateBook => Boolean(book))
}

export async function getPrivateBook(id: string) {
  const book = await readStoredBook(id)
  if (!book) return undefined
  const file = await runStoreRequest<{ id: string; blob: Blob } | undefined>('bookFiles', 'readonly', store => store.get(id))
  return { ...book, blob: file?.blob || new Blob() }
}

export async function updatePrivateBookMetadata(id: string, patch: Partial<PrivateBookMetadata>) {
  if (patch.cover !== undefined && patch.cover && !safeCoverUrl(patch.cover)) throw Error('封面地址无效，仅支持 HTTPS 链接或图片文件。')
  const result = await updateBook(id, current => current && {
    ...current,
    metadata: { ...current.metadata, ...patch },
  })
  return withEmptyBlob(result.item)
}

export async function reextractPrivateBookMetadata(id: string) {
  const current = await getPrivateBook(id)
  if (!current) throw Error('这本书已不在本机书架，请刷新后重试。')
  const metadata = await extractPrivateBookMetadata(current.blob, current.filename, current.format)
  const updated = await updateBook(id, item => item && { ...item, metadata })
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
}
