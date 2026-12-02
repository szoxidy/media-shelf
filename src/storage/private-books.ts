import { maxFileBytes, validateFileHeader } from '../domain/ebook-file.ts'
import type { PrivateBook } from '../domain/ebook-file.ts'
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
  return updateBook(id, current => ({
    id,
    filename: file.name,
    format,
    size: file.size,
    blob,
    addedAt: current?.addedAt || new Date().toISOString(),
    entryId: entryId || current?.entryId || null,
    trashed: false,
  }))
}

export const listPrivateBooks = () => runStoreRequest<PrivateBook[]>('books', 'readonly', store => store.getAll())

export async function listPrivateBookMetadata() {
  const books = await listPrivateBooks()
  return books.map(({ blob: _blob, ...metadata }) => ({ ...metadata, blob: new Blob() }))
}

export const getPrivateBook = (id: string) => runStoreRequest<PrivateBook | undefined>('books', 'readonly', store => store.get(id))

export async function setTrashed(id: string, trashed: boolean) {
  await updateBook(id, current => current && { ...current, trashed })
}
