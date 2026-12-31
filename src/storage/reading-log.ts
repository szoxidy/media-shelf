import type { ReadingDeviceContribution, ReadingInterval, ReadingDay, ReadingTimeSlots } from '../domain/reading.ts'
import { splitReadingSlots } from '../domain/reading.ts'
import { getOrCreateDeviceId } from './browser-storage.ts'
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

function cloneDevices(
  devices: Record<string, ReadingDeviceContribution> | undefined,
): Record<string, ReadingDeviceContribution> {
  if (!devices) return {}
  const next: Record<string, ReadingDeviceContribution> = {}
  for (const [id, entry] of Object.entries(devices)) {
    next[id] = {
      milliseconds: entry.milliseconds,
      ...(entry.chars !== undefined ? { chars: entry.chars } : {}),
      ...(entry.slots ? { slots: [...entry.slots] as ReadingTimeSlots } : {}),
    }
  }
  return next
}

export function recordReadingTime(bookId: string, interval: ReadingInterval) {
  const deviceId = getOrCreateDeviceId()
  const write = readingWriteQueue.then(() => runStoreTransaction('reading', 'readwrite', store => {
    for (const { day, milliseconds, slots } of splitReadingSlots(interval)) {
      const id = `${day}:${bookId}`
      const request = store.get(id)
      request.onsuccess = () => {
        const previous = request.result as ReadingDay | undefined
        const devices = cloneDevices(previous?.devices)
        const prevDev = devices[deviceId]
        devices[deviceId] = {
          milliseconds: (prevDev?.milliseconds || 0) + milliseconds,
          ...(prevDev?.chars !== undefined ? { chars: prevDev.chars } : {}),
          slots: mergeSlots(prevDev?.slots, slots),
        }
        store.put({
          id,
          day,
          bookId,
          milliseconds: (previous?.milliseconds || 0) + milliseconds,
          updatedAt: Math.max(previous?.updatedAt || 0, interval.end),
          ...(previous?.chars ? { chars: previous.chars } : {}),
          slots: mergeSlots(previous?.slots, slots),
          devices,
        } satisfies ReadingDay)
      }
    }
  }, '阅读时长未能保存，请检查浏览器存储空间。'))
  readingWriteQueue = write.then(() => undefined, () => undefined)
  return write
}

export function recordReadingChars(bookId: string, day: string, chars: number) {
  if (chars <= 0) return Promise.resolve()
  const deviceId = getOrCreateDeviceId()
  const write = readingWriteQueue.then(() => runStoreTransaction('reading', 'readwrite', store => {
    const id = `${day}:${bookId}`
    const request = store.get(id)
    request.onsuccess = () => {
      const previous = request.result as ReadingDay | undefined
      const devices = cloneDevices(previous?.devices)
      const prevDev = devices[deviceId]
      devices[deviceId] = {
        milliseconds: prevDev?.milliseconds || 0,
        chars: (prevDev?.chars || 0) + chars,
        ...(prevDev?.slots ? { slots: prevDev.slots } : {}),
      }
      store.put({
        id,
        day,
        bookId,
        milliseconds: previous?.milliseconds || 0,
        updatedAt: Math.max(previous?.updatedAt || 0, Date.now()),
        chars: (previous?.chars || 0) + chars,
        ...(previous?.slots ? { slots: previous.slots } : {}),
        devices,
      } satisfies ReadingDay)
    }
  }))
  readingWriteQueue = write.then(() => undefined, () => undefined)
  return write
}
