export interface ReadingInterval { start: number; end: number }
export type ReadingTimeSlots = [number, number, number, number]
export interface ReadingDeviceContribution {
  milliseconds: number
  chars?: number
  slots?: ReadingTimeSlots
}
export interface ReadingDay {
  id: string
  day: string
  bookId: string
  milliseconds: number
  updatedAt: number
  chars?: number
  slots?: ReadingTimeSlots
  devices?: Record<string, ReadingDeviceContribution>
}

export type ReadingSummary = ReturnType<typeof summarizeReading>

export function summarizeReading(records: ReadingDay[], throughDay?: string) {
  const byDay = new Map<string, { milliseconds: number; chars: number; records: ReadingDay[] }>()
  const byBook = new Map<string, { milliseconds: number; chars: number; lastRead: number; lastReadDay: string }>()
  const slotTotals: ReadingTimeSlots = [0, 0, 0, 0]
  let milliseconds = 0
  let chars = 0
  let timedChars = 0
  let timeWithChars = 0
  for (const record of records) {
    if (throughDay && record.day > throughDay) continue
    const recordChars = record.chars || 0
    chars += recordChars
    // 字数和计时独立落盘。只有计时记录才产生阅读日和最近翻阅日期。
    if (record.milliseconds <= 0) continue
    milliseconds += record.milliseconds
    if (recordChars > 0) {
      timedChars += recordChars
      timeWithChars += record.milliseconds
    }
    if (record.slots) {
      for (let i = 0; i < slotTotals.length; i++) slotTotals[i] += record.slots[i]
    }
    const day = byDay.get(record.day) ?? { milliseconds: 0, chars: 0, records: [] }
    day.milliseconds += record.milliseconds
    day.chars += recordChars
    day.records.push(record)
    byDay.set(record.day, day)
    const book = byBook.get(record.bookId) ?? { milliseconds: 0, chars: 0, lastRead: 0, lastReadDay: '' }
    book.milliseconds += record.milliseconds
    book.chars += recordChars
    // 跨午夜拆分的两条记录共享 interval.end，以实际计时日期为准。
    if (record.day > book.lastReadDay || (record.day === book.lastReadDay && record.updatedAt > book.lastRead)) {
      book.lastReadDay = record.day
      book.lastRead = record.updatedAt
    }
    byBook.set(record.bookId, book)
  }
  const charsPerMinute = timeWithChars >= 60_000 ? Math.round(timedChars * 60_000 / timeWithChars) : 0
  return { milliseconds, chars, byDay, byBook, slotTotals, charsPerMinute }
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

export function timeSlotIndex(hour: number): 0 | 1 | 2 | 3 {
  if (hour < 6) return 0
  if (hour < 12) return 1
  if (hour < 18) return 2
  return 3
}

/** Split an interval by local calendar day and 6-hour time-of-day buckets. */
export function splitReadingSlots({ start, end }: ReadingInterval) {
  const byDay = new Map<string, { day: string; milliseconds: number; slots: ReadingTimeSlots }>()
  while (start < end) {
    const cursor = new Date(start)
    const slot = timeSlotIndex(cursor.getHours())
    const nextBoundary = new Date(start)
    nextBoundary.setHours((slot + 1) * 6, 0, 0, 0)
    const stop = Math.min(end, nextBoundary.getTime())
    const delta = stop - start
    if (delta <= 0) break
    const day = localDay(start)
    const entry = byDay.get(day) ?? { day, milliseconds: 0, slots: [0, 0, 0, 0] }
    entry.milliseconds += delta
    entry.slots[slot] += delta
    byDay.set(day, entry)
    start = stop
  }
  return [...byDay.values()]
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

const SLOT_META: ReadonlyArray<{ key: string; label: string; range: string }> = [
  { key: 'night', label: '深夜', range: '0–5 点' },
  { key: 'morning', label: '上午', range: '6–11 点' },
  { key: 'afternoon', label: '午后', range: '12–17 点' },
  { key: 'evening', label: '夜晚', range: '18–23 点' },
]
const WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六']

function dayNumber(day: string) {
  const [year, month, date] = day.split('-').map(Number)
  return Math.floor(Date.UTC(year, month - 1, date) / 86_400_000)
}

function dayFromNumber(num: number) {
  const date = new Date(num * 86_400_000)
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}

export function countReadableChars(text: string) {
  if (!text) return 0
  const cjk = text.match(/[\u3400-\u9fff\uf900-\ufaff]/g)?.length ?? 0
  const words = text.replace(/[\u3400-\u9fff\uf900-\ufaff]/g, ' ').match(/[A-Za-z0-9]+/g)?.length ?? 0
  return cjk + words
}

export function formatCharCount(chars: number) {
  if (chars >= 10_000) return `${(chars / 10_000).toFixed(chars >= 100_000 ? 1 : 2).replace(/\.?0+$/, '')} 万字`
  return `${chars.toLocaleString('zh-CN')} 字`
}

export function formatChineseDate(day: string) {
  const [year, month, date] = day.split('-').map(Number)
  if (!year || !month || !date) return day
  return `${year} 年 ${month} 月 ${date} 日`
}

export function computeReadingInsights(records: ReadingDay[], today: string) {
  const summary = summarizeReading(records, today)
  const { byDay, byBook, slotTotals, milliseconds: totalMilliseconds } = summary
  let monthMilliseconds = 0
  let monthActiveDays = 0
  const monthPrefix = today.slice(0, 7)
  let longestStreak = 0
  let run = 0
  let previousNum = Number.NaN
  for (const day of [...byDay.keys()].sort()) {
    if (day.startsWith(monthPrefix)) {
      monthMilliseconds += byDay.get(day)!.milliseconds
      monthActiveDays++
    }
    const num = dayNumber(day)
    run = num === previousNum + 1 ? run + 1 : 1
    if (run > longestStreak) longestStreak = run
    previousNum = num
  }

  const todayNum = dayNumber(today)
  const currentStreak = previousNum >= todayNum - 1 ? run : 0
  const averageDailyMilliseconds = byDay.size ? Math.round(totalMilliseconds / byDay.size) : 0

  const recent7Days = Array.from({ length: 7 }, (_, offset) => {
    const num = todayNum - (6 - offset)
    const day = dayFromNumber(num)
    const weekday = WEEKDAY_LABELS[new Date(num * 86_400_000).getUTCDay()]
    return {
      day,
      weekday,
      milliseconds: byDay.get(day)?.milliseconds ?? 0,
      isToday: day === today,
    }
  })
  const weekMilliseconds = recent7Days.reduce((sum, item) => sum + item.milliseconds, 0)
  const weekMaxMilliseconds = recent7Days.reduce((max, item) => Math.max(max, item.milliseconds), 0)

  const slotSum = slotTotals.reduce((sum, value) => sum + value, 0)
  const hasUntrackedSlots = slotSum > 0 && totalMilliseconds > slotSum
  const timeSlots = SLOT_META.map((meta, index) => ({
    ...meta,
    milliseconds: slotTotals[index],
    ratio: slotSum > 0 ? slotTotals[index] / slotSum : 0,
  }))
  const peakSlot = slotSum > 0
    ? timeSlots.reduce((best, item) => item.milliseconds > best.milliseconds ? item : best, timeSlots[0])
    : null

  const bookShares = [...byBook.entries()]
    .sort(([, a], [, b]) => b.milliseconds - a.milliseconds)
    .slice(0, 5)
    .map(([bookId, entry]) => ({
      bookId,
      milliseconds: entry.milliseconds,
      chars: entry.chars,
      ratio: totalMilliseconds > 0 ? entry.milliseconds / totalMilliseconds : 0,
    }))

  return {
    summary,
    currentStreak,
    longestStreak,
    monthMilliseconds,
    monthActiveDays,
    averageDailyMilliseconds,
    totalChars: summary.chars,
    charsPerMinute: summary.charsPerMinute,
    recent7Days,
    weekMilliseconds,
    weekMaxMilliseconds,
    timeSlots,
    peakSlot,
    hasUntrackedSlots,
    bookShares,
  }
}

export function formatLastReadDay(value: number | string, today: string) {
  if (!value) return ''
  const day = typeof value === 'number' ? localDay(value) : value
  const diff = dayNumber(today) - dayNumber(day)
  if (diff === 0) return '今天'
  if (diff === 1) return '昨天'
  if (day.slice(0, 4) === today.slice(0, 4)) return day.slice(5).replace('-', '/')
  return day.replaceAll('-', '/')
}
