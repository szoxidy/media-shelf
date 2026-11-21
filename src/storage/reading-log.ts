import { splitReadingInterval } from '../domain/reading.ts'
import type { ReadingDay, ReadingInterval } from '../domain/reading.ts'
import { runStoreRequest, runStoreTransaction } from './database.ts'

export const listReadingDays = () => runStoreRequest<ReadingDay[]>('reading', 'readonly', store => store.getAll())

export async function recordReadingTime(bookId: string, interval: ReadingInterval) {
  await runStoreTransaction('reading', 'readwrite', store => {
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
          updatedAt: interval.end,
        } satisfies ReadingDay)
      }
    }
  }, '阅读时长未能保存，请检查浏览器存储空间。')
}
