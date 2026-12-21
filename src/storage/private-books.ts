import { maxFileBytes, validateFileHeader } from '../domain/ebook-file.ts'
import type { PrivateBook, PrivateBookMetadata } from '../domain/ebook-file.ts'
import { extractPrivateBookMetadata } from '../infrastructure/ebook-extractor.ts'
import { safeCoverUrl } from '../domain/library.ts'
import { runStoreRequest } from './database.ts'

async function updateBook(id: string, change: (current: PrivateBook | undefined) => PrivateBook | undefined) {
  let item: PrivateBook | undefined
  const previous = await runStoreRequest<PrivateBook | undefined>('books', 'readwrite', store => {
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

export async function importPrivateBook(file: File, entryId?: string) {
  if (!file.size || file.size > maxFileBytes) throw Error('请选择小于 100 MB 的有效电子书。')
  const bytes = await file.arrayBuffer()
  const format = validateFileHeader(file.name, bytes)
  if (!globalThis.crypto?.subtle) throw Error('请在安全连接（HTTPS）下打开后再导入。')
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const id = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('')
  const blob = new Blob([bytes], { type: format === 'pdf' ? 'application/pdf' : 'application/epub+zip' })
  const metadata = await extractPrivateBookMetadata(blob, file.name, format)
  return updateBook(id, current => ({
    id,
    filename: file.name,
    format,
    size: file.size,
    blob,
    addedAt: current?.addedAt || new Date().toISOString(),
    entryId: entryId || current?.entryId || null,
    trashed: false,
    metadata: current?.metadata || metadata,
  }))
}

export const listPrivateBooks = () => runStoreRequest<PrivateBook[]>('books', 'readonly', store => store.getAll())

export async function listPrivateBookMetadata() {
  const books = await listPrivateBooks()
  return books.map(({ blob: _blob, ...metadata }) => ({ ...metadata, blob: new Blob() }))
}

export const getPrivateBook = (id: string) => runStoreRequest<PrivateBook | undefined>('books', 'readonly', store => store.get(id))

export async function updatePrivateBookMetadata(id: string, patch: Partial<PrivateBookMetadata>) {
  if (patch.cover !== undefined && patch.cover && !safeCoverUrl(patch.cover)) throw Error('封面地址无效，仅支持 HTTPS 链接或图片文件。')
  const result = await updateBook(id, current => current && {
    ...current,
    metadata: { ...current.metadata, ...patch },
  })
  return result.item
}

export async function reextractPrivateBookMetadata(id: string) {
  const current = await getPrivateBook(id)
  if (!current) throw Error('这本书已不在本机书架，请刷新后重试。')
  const metadata = await extractPrivateBookMetadata(current.blob, current.filename, current.format)
  return (await updateBook(id, item => item && { ...item, metadata })).item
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
