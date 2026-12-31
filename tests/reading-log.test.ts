import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { recordReadingChars, recordReadingTime, listReadingDays } from '../src/storage/reading-log.ts'
import { runStoreTransaction } from '../src/storage/database.ts'

test('阅读记录的 updatedAt 不会被较早区间回拨', async () => {
  const start = new Date(2026, 11, 1, 10).getTime()
  await runStoreTransaction('reading', 'readwrite', store => {
    store.put({ id: '2026-12-01:book-a', day: '2026-12-01', bookId: 'book-a', milliseconds: 100, updatedAt: start + 500 })
  })
  await recordReadingTime('book-a', { start, end: start + 100 })
  const day = (await listReadingDays()).find(item => item.id === '2026-12-01:book-a')
  assert.equal(day?.milliseconds, 200)
  assert.equal(day?.updatedAt, start + 500)
})

test('读取阅读记录会等待已经开始的在途写入', async () => {
  const start = new Date(2026, 11, 2, 10).getTime()
  const writing = recordReadingTime('book-in-flight', { start, end: start + 100 })
  const records = await listReadingDays()
  await writing
  const record = records.find(item => item.id === '2026-12-02:book-in-flight')
  assert.ok(record)
  assert.equal(record.id, '2026-12-02:book-in-flight')
  assert.equal(record.day, '2026-12-02')
  assert.equal(record.bookId, 'book-in-flight')
  assert.equal(record.milliseconds, 100)
  assert.deepEqual(record.slots, [0, 100, 0, 0])
  assert.equal(record.updatedAt, start + 100)
  assert.ok(record.devices && Object.keys(record.devices).length === 1)
  const [devEntry] = Object.values(record.devices)
  assert.deepEqual(devEntry, { milliseconds: 100, slots: [0, 100, 0, 0] })
})

test('记录已读字数按日期和书籍累加且不覆盖时长与时段', async () => {
  const start = new Date(2026, 11, 4, 21).getTime()
  await recordReadingTime('book-chars', { start, end: start + 60_000 })
  await recordReadingChars('book-chars', '2026-12-04', 420)
  await recordReadingChars('book-chars', '2026-12-04', 180)
  const record = (await listReadingDays()).find(item => item.id === '2026-12-04:book-chars')
  assert.equal(record?.milliseconds, 60_000)
  assert.equal(record?.chars, 600)
  assert.deepEqual(record?.slots, [0, 0, 0, 60_000])
})

test('排队中的同书写入各计一次，并保持不同书籍分开', async () => {
  const start = new Date(2026, 11, 3, 10).getTime()
  await Promise.all([
    recordReadingTime('book-queued', { start, end: start + 100 }),
    recordReadingTime('book-queued', { start: start + 100, end: start + 300 }),
    recordReadingTime('other-book-queued', { start, end: start + 50 }),
  ])
  const records = await listReadingDays()
  assert.equal(records.find(item => item.id === '2026-12-03:book-queued')?.milliseconds, 300)
  assert.equal(records.find(item => item.id === '2026-12-03:other-book-queued')?.milliseconds, 50)
})
