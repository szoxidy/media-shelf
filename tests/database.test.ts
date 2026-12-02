import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { openDatabase, runStoreRequest } from '../src/storage/database.ts'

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
