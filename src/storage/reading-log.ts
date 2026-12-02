import type { ReadingInterval, ReadingDay } from '../domain/reading.ts'
import { splitReadingInterval } from '../domain/reading.ts'
import { runStoreRequest, runStoreTransaction } from './database.ts'

let readingWriteQueue = Promise.resolve()

export async function listReadingDays() {
  await readingWriteQueue
  return runStoreRequest<ReadingDay[]>('reading', 'readonly', store => store.getAll())
}

export function recordReadingTime(bookId: string, interval: ReadingInterval) {
  const write = readingWriteQueue.then(() => runStoreTransaction('reading', 'readwrite', store => {
    for (const { day, milliseconds } of splitReadingInterval(interval)) {
      const id = `${day}:${bookId}`
      const request = store.get(id)
      request.onsuccess = () => {
        const previous = request.result as ReadingDay | undefined
        store.put({
          id,
          day,
          bookId,
          milliseconds: (previous?.milliseconds || 0) + milliseconds,
          updatedAt: Math.max(previous?.updatedAt || 0, interval.end),
        } satisfies ReadingDay)
      }
    }
  }, '阅读时长未能保存，请检查浏览器存储空间。'))
  readingWriteQueue = write.then(() => undefined, () => undefined)
  return write
}
