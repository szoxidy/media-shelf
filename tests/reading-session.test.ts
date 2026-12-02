import test from 'node:test'
import assert from 'node:assert/strict'
import { ReadingSessionBuffer } from '../src/domain/reading-session.ts'

test('会话缓冲不会把不同书的连续区间合并', () => {
  const buffer = new ReadingSessionBuffer()
  buffer.enqueue('book-a', { start: 0, end: 10 })
  buffer.enqueue('book-b', { start: 10, end: 20 })

  assert.equal(buffer.size, 2)
  assert.deepEqual(buffer.take(), { bookId: 'book-a', interval: { start: 0, end: 10 } })
  assert.deepEqual(buffer.take(), { bookId: 'book-b', interval: { start: 10, end: 20 } })
})

test('不同标签的同一本书各自保留会话区间', () => {
  const firstTab = new ReadingSessionBuffer()
  const secondTab = new ReadingSessionBuffer()
  firstTab.enqueue('book', { start: 0, end: 10 })
  secondTab.enqueue('book', { start: 0, end: 20 })

  assert.deepEqual(firstTab.take(), { bookId: 'book', interval: { start: 0, end: 10 } })
  assert.deepEqual(secondTab.take(), { bookId: 'book', interval: { start: 0, end: 20 } })
})
