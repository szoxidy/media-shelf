import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { openDatabase, runStoreRequest } from '../src/storage/database.ts'

const databaseName = 'szoxidy-private-books'

function deleteDatabase() {
  return new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(databaseName)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })
}

test('IndexedDB v4 记录会把旧 Blob 平滑迁移到 bookFiles', async () => {
  await deleteDatabase()
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(databaseName, 4)
    request.onupgradeneeded = () => {
      const database = request.result
      for (const name of ['books', 'records', 'reading', 'entries']) database.createObjectStore(name, { keyPath: 'id' })
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const database = request.result
      const transaction = database.transaction('books', 'readwrite')
      transaction.objectStore('books').put({ id: 'legacy-book', filename: 'legacy.epub', blob: new Blob(['legacy bytes']) })
      transaction.oncomplete = () => { database.close(); resolve() }
      transaction.onerror = () => reject(transaction.error)
    }
  })
  const database = await openDatabase()
  assert.equal(database.version, 5)
  const book = await runStoreRequest<Record<string, unknown> | undefined>('books', 'readonly', store => store.get('legacy-book'))
  const file = await runStoreRequest<{ blob: Blob } | undefined>('bookFiles', 'readonly', store => store.get('legacy-book'))
  assert.equal(book?.blob, undefined)
  assert.equal(await file?.blob.text(), 'legacy bytes')
  database.close()
  await new Promise(resolve => setTimeout(resolve, 0))
  await deleteDatabase()
})

test('IndexedDB 连接关闭后下一次访问会自动重连', async () => {
  const database = await openDatabase()
  database.close()
  await new Promise(resolve => setTimeout(resolve, 0))
  const books = await runStoreRequest<unknown[]>('books', 'readonly', store => store.getAll())
  assert.deepEqual(books, [])
})

test('事务第一次遇到 InvalidStateError 时只重连并重试一次', async () => {
  const database = await openDatabase()
  const original = database.transaction.bind(database)
  let failed = false
  Object.defineProperty(database, 'transaction', {
    configurable: true,
    value: (...args: Parameters<IDBDatabase['transaction']>) => {
      if (!failed) {
        failed = true
        throw new DOMException('closed connection', 'InvalidStateError')
      }
      return original(...args)
    },
  })
  const books = await runStoreRequest<unknown[]>('books', 'readonly', store => store.getAll())
  assert.deepEqual(books, [])
  assert.equal(failed, true)
})

test('事务已创建后业务回调的 InvalidStateError 不会重复执行业务写', async () => {
  let calls = 0
  await assert.rejects(
    runStoreRequest('books', 'readonly', () => {
      calls += 1
      throw new DOMException('request failed', 'InvalidStateError')
    }),
    { name: 'InvalidStateError' },
  )
  assert.equal(calls, 1)
})

test('旧连接延迟触发 onclose 不会清掉已重连的新连接', async () => {
  const first = await openDatabase()
  let failed = false
  Object.defineProperty(first, 'transaction', {
    configurable: true,
    value: () => {
      if (!failed) {
        failed = true
        throw new DOMException('closed connection', 'InvalidStateError')
      }
      throw new Error('should not reuse stale connection')
    },
  })
  await runStoreRequest<unknown[]>('books', 'readonly', store => store.getAll())
  const second = await openDatabase()
  assert.notEqual(second, first)
  first.onclose?.(new Event('close'))
  const current = await openDatabase()
  assert.equal(current, second)
})
