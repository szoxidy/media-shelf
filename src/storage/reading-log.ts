import type { ReadingInterval, ReadingDay, ReadingTimeSlots } from '../domain/reading.ts'
import { splitReadingSlots } from '../domain/reading.ts'
import { runStoreRequest, runStoreTransaction } from './database.ts'

let readingWriteQueue = Promise.resolve()

export async function listReadingDays() {
  await readingWriteQueue
  return runStoreRequest<ReadingDay[]>('reading', 'readonly', store => store.getAll())
}

function mergeSlots(previous: ReadingTimeSlots | undefined, delta: ReadingTimeSlots): ReadingTimeSlots {
  return [
    (previous?.[0] || 0) + delta[0],
    (previous?.[1] || 0) + delta[1],
    (previous?.[2] || 0) + delta[2],
    (previous?.[3] || 0) + delta[3],
  ]
}

export function recordReadingTime(bookId: string, interval: ReadingInterval) {
  const write = readingWriteQueue.then(() => runStoreTransaction('reading', 'readwrite', store => {
    for (const { day, milliseconds, slots } of splitReadingSlots(interval)) {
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
          ...(previous?.chars ? { chars: previous.chars } : {}),
          slots: mergeSlots(previous?.slots, slots),
        } satisfies ReadingDay)
      }
    }
  }, '阅读时长未能保存，请检查浏览器存储空间。'))
  readingWriteQueue = write.then(() => undefined, () => undefined)
  return write
}

export function recordReadingChars(bookId: string, day: string, chars: number) {
  if (chars <= 0) return Promise.resolve()
  const write = readingWriteQueue.then(() => runStoreTransaction('reading', 'readwrite', store => {
    const id = `${day}:${bookId}`
    const request = store.get(id)
    request.onsuccess = () => {
      const previous = request.result as ReadingDay | undefined
      store.put({
        id,
        day,
        bookId,
        milliseconds: previous?.milliseconds || 0,
        updatedAt: Math.max(previous?.updatedAt || 0, Date.now()),
        chars: (previous?.chars || 0) + chars,
        ...(previous?.slots ? { slots: previous.slots } : {}),
      } satisfies ReadingDay)
    }
  }))
  readingWriteQueue = write.then(() => undefined, () => undefined)
  return write
}
