import type { PersonalRecord } from './library.ts'
import { splitReadingInterval } from './reading.ts'
import type { ReadingDay, ReadingInterval } from './reading.ts'

export interface PrivateBook { id: string; filename: string; format: 'pdf' | 'epub'; size: number; blob: Blob; addedAt: string; entryId: string | null; trashed: boolean }
export const maxFileBytes = 100 * 1024 * 1024
let pending: Promise<IDBDatabase> | undefined
function openDB(): Promise<IDBDatabase> {
  if (pending) return pending
  pending = new Promise<IDBDatabase>((resolve, reject) => {
    if (!globalThis.indexedDB) { reject(Error('浏览器无法保存电子书，请允许保存网站数据后重试。')); return }
    const request = indexedDB.open('szoxidy-private-books', 3)
    let blocked = false
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' })
      if (!db.objectStoreNames.contains('records')) db.createObjectStore('records', { keyPath: 'id' })
      if (!db.objectStoreNames.contains('reading')) db.createObjectStore('reading', { keyPath: 'id' })
    }
    request.onsuccess = () => {
      if (blocked) { request.result.close(); return }
      const db = request.result
      db.onversionchange = () => { db.close(); pending = undefined }
      resolve(db)
    }
    request.onerror = () => reject(Error('无法打开本机书架，请检查网站存储权限。'))
    request.onblocked = () => { blocked = true; reject(Error('其他标签页还在使用旧版书架，请关闭后重试。')) }
  }).catch(error => { pending = undefined; throw error })
  return pending
}
async function transaction<T>(storeName: string, mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode)
    const request = operation(tx.objectStore(storeName))
    tx.oncomplete = () => resolve(request.result)
    tx.onerror = tx.onabort = () => reject(Error(tx.error?.name === 'QuotaExceededError' ? '浏览器空间不足，文件未保存。请保留原文件后整理存储。' : '浏览器未确认保存，请重试。'))
  })
}
export function validateFileHeader(name: string, bytes: ArrayBuffer) {
  const format = name.split('.').pop()?.toLowerCase()
  if (format !== 'pdf' && format !== 'epub') throw Error('请选择 EPUB 或 PDF；MOBI 需要先转换格式。')
  if (!bytes.byteLength || bytes.byteLength > maxFileBytes) throw Error('文件应大于 0，且不超过 100 MB。')
  const header = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 1024))
  if (format === 'pdf' ? !new TextDecoder().decode(header).includes('%PDF-') : !(header[0] === 0x50 && header[1] === 0x4b && header[2] === 3 && header[3] === 4)) throw Error('文件内容与扩展名不符，请选择有效的电子书。')
  return format
}

// Reading and updating under one write lock preserves changes made in another tab.
async function updateBook(id: string, change: (current: PrivateBook | undefined) => PrivateBook | undefined) {
  let item: PrivateBook | undefined
  const previous = await transaction<PrivateBook | undefined>('books', 'readwrite', store => {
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
  if (!globalThis.crypto?.subtle) throw Error('请通过 HTTPS 或本地预览打开书架后再导入。')
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const id = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('')
  const blob = new Blob([bytes], { type: format === 'pdf' ? 'application/pdf' : 'application/epub+zip' })
  return updateBook(id, current => ({
    id, filename: file.name, format, size: file.size, blob,
    addedAt: current?.addedAt || new Date().toISOString(),
    entryId: entryId || current?.entryId || null,
    trashed: false,
  }))
}
export const listPrivateBooks = () => transaction<PrivateBook[]>('books', 'readonly', store => store.getAll())
export const getPrivateBook = (id: string) => transaction<PrivateBook | undefined>('books', 'readonly', store => store.get(id))
export async function setTrashed(id: string, trashed: boolean) {
  await updateBook(id, current => current && { ...current, trashed })
}
export const listPersonalRecords = () => transaction<PersonalRecord[]>('records', 'readonly', store => store.getAll())
export async function savePersonalRecord(record: PersonalRecord) { await transaction('records', 'readwrite', store => store.put(record)) }
export const listReadingDays = () => transaction<ReadingDay[]>('reading', 'readonly', store => store.getAll())
export async function recordReadingTime(bookId: string, interval: ReadingInterval) {
  const db = await openDB()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('reading', 'readwrite')
    const store = tx.objectStore('reading')
    for (const { day, milliseconds } of splitReadingInterval(interval)) {
      const id = `${day}:${bookId}`
      const request = store.get(id)
      request.onsuccess = () => {
        const previous = request.result as ReadingDay | undefined
        store.put({ id, day, bookId, milliseconds: (previous?.milliseconds || 0) + milliseconds, updatedAt: interval.end } satisfies ReadingDay)
      }
    }
    tx.oncomplete = () => resolve()
    tx.onerror = tx.onabort = () => reject(Error('阅读时长未能保存，请检查浏览器存储空间。'))
  })
}
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  Object.assign(anchor, { href: url, download: filename })
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
