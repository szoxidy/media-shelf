export type ShelfStoreName = 'books' | 'records' | 'reading'

const DATABASE_NAME = 'szoxidy-private-books'
const DATABASE_VERSION = 3

let pendingConnection: Promise<IDBDatabase> | undefined

export function openDatabase(): Promise<IDBDatabase> {
  if (pendingConnection) return pendingConnection
  pendingConnection = new Promise<IDBDatabase>((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(Error('浏览器无法保存电子书，请允许保存网站数据后重试。'))
      return
    }
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION)
    let blocked = false
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains('books')) database.createObjectStore('books', { keyPath: 'id' })
      if (!database.objectStoreNames.contains('records')) database.createObjectStore('records', { keyPath: 'id' })
      if (!database.objectStoreNames.contains('reading')) database.createObjectStore('reading', { keyPath: 'id' })
    }
    request.onsuccess = () => {
      if (blocked) { request.result.close(); return }
      const database = request.result
      database.onversionchange = () => { database.close(); pendingConnection = undefined }
      resolve(database)
    }
    request.onerror = () => reject(Error('无法打开本机书架，请检查网站存储权限。'))
    request.onblocked = () => { blocked = true; reject(Error('其他标签页还在使用旧版书架，请关闭后重试。')) }
  }).catch(error => {
    pendingConnection = undefined
    throw error
  })
  return pendingConnection
}

function transactionError(transaction: IDBTransaction, fallbackMessage: string) {
  return Error(
    transaction.error?.name === 'QuotaExceededError'
      ? '浏览器空间不足，文件未保存。请保留原文件后整理存储。'
      : fallbackMessage,
  )
}

export async function runStoreRequest<T>(
  storeName: ShelfStoreName,
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
  fallbackMessage = '浏览器未确认保存，请重试。',
): Promise<T> {
  const database = await openDatabase()
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, mode)
    const request = operation(transaction.objectStore(storeName))
    transaction.oncomplete = () => resolve(request.result)
    transaction.onerror = transaction.onabort = () => reject(transactionError(transaction, fallbackMessage))
  })
}

export async function runStoreTransaction(
  storeName: ShelfStoreName,
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => void,
  fallbackMessage = '浏览器未确认保存，请重试。',
): Promise<void> {
  const database = await openDatabase()
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, mode)
    operation(transaction.objectStore(storeName))
    transaction.oncomplete = () => resolve()
    transaction.onerror = transaction.onabort = () => reject(transactionError(transaction, fallbackMessage))
  })
}
