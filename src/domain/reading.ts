export interface ReadingInterval { start: number; end: number }
export interface ReadingDay {
  id: string
  day: string
  bookId: string
  milliseconds: number
  updatedAt: number
}

export type ReadingSummary = ReturnType<typeof summarizeReading>

export function summarizeReading(records: ReadingDay[]) {
  const byDay = new Map<string, { milliseconds: number; records: ReadingDay[] }>()
  const byBook = new Map<string, { milliseconds: number; lastRead: number }>()
  let milliseconds = 0
  for (const record of records) {
    milliseconds += record.milliseconds
    const day = byDay.get(record.day) ?? { milliseconds: 0, records: [] }
    day.milliseconds += record.milliseconds
    day.records.push(record)
    byDay.set(record.day, day)
    const book = byBook.get(record.bookId) ?? { milliseconds: 0, lastRead: 0 }
    book.milliseconds += record.milliseconds
    book.lastRead = Math.max(book.lastRead, record.updatedAt)
    byBook.set(record.bookId, book)
  }
  return { milliseconds, byDay, byBook }
}

export function localDay(time: number) {
  const date = new Date(time)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function splitReadingInterval({ start, end }: ReadingInterval) {
  const days: Array<{ day: string; milliseconds: number }> = []
  while (start < end) {
    const midnight = new Date(start)
    midnight.setHours(24, 0, 0, 0)
    const stop = Math.min(end, midnight.getTime())
    days.push({ day: localDay(start), milliseconds: stop - start })
    start = stop
  }
  return days
}

/** Measures foreground reading, with a five-minute idle limit. */
export class ReadingClock {
  private sampledAt: number
  private activeUntil: number
  private running = false
  private readonly idleAfter: number

  constructor(now: number, idleAfter = 300_000) {
    this.sampledAt = now
    this.activeUntil = now + idleAfter
    this.idleAfter = idleAfter
  }

  take(now: number): ReadingInterval | null {
    const start = this.sampledAt
    const end = Math.min(now, this.activeUntil)
    this.sampledAt = now
    return this.running && end > start ? { start, end } : null
  }

  transition(running: boolean, now: number) {
    const interval = this.take(now)
    if (running && !this.running) this.activeUntil = now + this.idleAfter
    this.running = running
    return interval
  }

  activity(now: number) {
    const interval = this.take(now)
    this.activeUntil = now + this.idleAfter
    return interval
  }
}

export function readingDurationParts(milliseconds: number) {
  const total = Math.floor(milliseconds / 1000)
  const days = Math.floor(total / 86400)
  const hours = Math.floor(total / 3600) % 24
  const minutes = Math.floor(total / 60) % 60
  const seconds = total % 60
  const parts: Array<{ value: string; unit: string }> = []
  if (days) parts.push({ value: String(days), unit: '天' })
  if (days || hours) parts.push({ value: days ? String(hours).padStart(2, '0') : String(hours), unit: '小时' })
  parts.push({ value: days || hours ? String(minutes).padStart(2, '0') : String(minutes), unit: '分' })
  parts.push({ value: total >= 60 ? String(seconds).padStart(2, '0') : String(seconds), unit: '秒' })
  return parts
}

export function readingDuration(milliseconds: number) {
  return readingDurationParts(milliseconds).map(part => `${part.value} ${part.unit}`).join(' ')
}
