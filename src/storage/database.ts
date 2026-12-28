export type ShelfStoreName = 'books' | 'bookFiles' | 'records' | 'reading' | 'entries'

const DATABASE_NAME = 'szoxidy-private-books'
const DATABASE_VERSION = 5

let pendingConnection: Promise<IDBDatabase> | undefined

export function openDatabase(): Promise<IDBDatabase> {
  if (pendingConnection) return pendingConnection
  const connection = new Promise<IDBDatabase>((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(Error('浏览器无法保存电子书，请允许保存网站数据后重试。'))
      return
    }
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION)
    let blocked = false
    request.onupgradeneeded = event => {
      const database = request.result
      if (!database.objectStoreNames.contains('books')) database.createObjectStore('books', { keyPath: 'id' })
      if (!database.objectStoreNames.contains('bookFiles')) database.createObjectStore('bookFiles', { keyPath: 'id' })
      if (!database.objectStoreNames.contains('records')) database.createObjectStore('records', { keyPath: 'id' })
      if (!database.objectStoreNames.contains('reading')) database.createObjectStore('reading', { keyPath: 'id' })
      if (!database.objectStoreNames.contains('entries')) database.createObjectStore('entries', { keyPath: 'id' })
      if (event.oldVersion < 5) {
        const books = request.transaction?.objectStore('books')
        const files = request.transaction?.objectStore('bookFiles')
        const cursorRequest = books?.openCursor()
        if (cursorRequest) cursorRequest.onsuccess = cursorEvent => {
          const cursor = (cursorEvent.target as IDBRequest<IDBCursorWithValue | null>).result
          if (!cursor) return
          const value = cursor.value as Record<string, unknown>
          if (value.blob instanceof Blob) {
            const putRequest = files?.put({ id: value.id, blob: value.blob })
            if (putRequest) {
              putRequest.onsuccess = () => {
                delete value.blob
                cursor.update(value)
                cursor.continue()
              }
              putRequest.onerror = errorEvent => {
                // Retain the legacy blob on books so the upgrade succeeds and reads can still recover it.
                errorEvent.preventDefault()
                cursor.continue()
              }
              return
            }
          }
          cursor.continue()
        }
      }
    }
    request.onsuccess = () => {
      if (blocked) { request.result.close(); return }
      const database = request.result
      const release = () => releaseConnection(connection)
      database.onversionchange = () => { database.close(); release() }
      database.onclose = release
      resolve(database)
    }
    request.onerror = () => reject(Error('无法打开本机书架，请检查网站存储权限。'))
    request.onblocked = () => { blocked = true; reject(Error('其他标签页还在使用旧版书架，请关闭后重试。')) }
  }).catch(error => {
    releaseConnection(connection)
    throw error
  })
  pendingConnection = connection
  return connection
}

function releaseConnection(connection: Promise<IDBDatabase>) {
  if (pendingConnection === connection) pendingConnection = undefined
}

function transactionError(transaction: IDBTransaction, fallbackMessage: string) {
  const cause = transaction.error
  if (cause?.name === 'QuotaExceededError') return Error('本地存储空间不足，文件未能保存。')
  if (cause?.name === 'InvalidStateError') return cause
  return Error(fallbackMessage)
}

function isInvalidStateError(cause: unknown) {
  return cause instanceof DOMException && cause.name === 'InvalidStateError'
    || cause instanceof Error && cause.name === 'InvalidStateError'
}

type StoreAttempt<T> =
  | { retry: true; cause: unknown }
  | { retry: false; promise: Promise<T> }

function createStoreAttempt<T>(
  database: IDBDatabase,
  storeName: ShelfStoreName,
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T> | undefined,
  fallbackMessage: string,
): StoreAttempt<T> {
  let transaction: IDBTransaction
  try {
    transaction = database.transaction(storeName, mode, { durability: 'relaxed' })
  } catch (cause) {
    if (isInvalidStateError(cause)) return { retry: true, cause }
    throw cause
  }

  return {
    retry: false,
    promise: new Promise<T>((resolve, reject) => {
      let request: IDBRequest<T> | undefined
      transaction.oncomplete = () => resolve(request?.result as T)
      transaction.onerror = transaction.onabort = () => reject(transactionError(transaction, fallbackMessage))
      try {
        request = operation(transaction.objectStore(storeName))
      } catch (cause) {
        reject(cause)
      }
    }),
  }
}

async function runStoreOperation<T>(
  storeName: ShelfStoreName,
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T> | undefined,
  fallbackMessage: string,
): Promise<T> {
  const connection = openDatabase()
  const first = createStoreAttempt(await connection, storeName, mode, operation, fallbackMessage)
  if (!first.retry) return first.promise

  releaseConnection(connection)
  const retryConnection = openDatabase()
  const retry = createStoreAttempt(await retryConnection, storeName, mode, operation, fallbackMessage)
  if (retry.retry) throw retry.cause
  return retry.promise
}

export function runStoreRequest<T>(
  storeName: ShelfStoreName,
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
  fallbackMessage = '浏览器未确认保存，请重试。',
): Promise<T> {
  return runStoreOperation(storeName, mode, operation, fallbackMessage)
}

export function runStoreTransaction(
  storeName: ShelfStoreName,
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => void,
  fallbackMessage = '浏览器未确认保存，请重试。',
): Promise<void> {
  return runStoreOperation<void>(storeName, mode, store => {
    operation(store)
    return undefined
  }, fallbackMessage)
}

export function runDatabaseTransaction(
  storeNames: ShelfStoreName[],
  mode: IDBTransactionMode,
  operation: (transaction: IDBTransaction) => void,
  fallbackMessage = '浏览器未确认保存，请重试。',
): Promise<void> {
  const connection = openDatabase()
  return connection.then(database => new Promise<void>((resolve, reject) => {
    let transaction: IDBTransaction
    try {
      transaction = database.transaction(storeNames, mode, { durability: 'relaxed' })
    } catch (cause) {
      reject(cause)
      return
    }
    transaction.oncomplete = () => resolve()
    transaction.onerror = transaction.onabort = () => reject(transactionError(transaction, fallbackMessage))
    try {
      operation(transaction)
    } catch (cause) {
      reject(cause)
    }
  }))
}
