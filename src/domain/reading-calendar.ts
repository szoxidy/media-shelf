import type { BookEdition } from './book-display.ts'
import { localDay } from './reading.ts'
import type { ReadingSummary } from './reading.ts'

export interface ReadingHeatmapCell {
  day: string
  time: number
  level: 0 | 1 | 2 | 3 | 4
  empty: boolean
  future: boolean
}

export interface ReadingCalendarPeriod {
  month: number
  months: Array<{ label: string; column: number }>
  weeks: number
  cells: ReadingHeatmapCell[]
}

export interface RankedReadingBook extends BookEdition {
  time: number
  lastRead: number
  lastReadDay: string
}

const DAY_MILLISECONDS = 86_400_000

export function readingHeatLevel(milliseconds: number): 0 | 1 | 2 | 3 | 4 {
  if (milliseconds >= 7_200_000) return 4
  if (milliseconds >= 3_600_000) return 3
  if (milliseconds >= 1_800_000) return 2
  return milliseconds > 0 ? 1 : 0
}

export function monthsPerCalendarPeriod(containerWidth: number): 12 | 6 | 4 {
  return containerWidth >= 780 ? 12 : containerWidth >= 540 ? 6 : 4
}

export function defaultSelectedDayForYear(year: number, today: string) {
  return year === Number(today.slice(0, 4)) ? today : `${year}-12-31`
}

export function normalizeSelectedDay(value: string, year: number, today: string) {
  const min = `${year}-01-01`
  const max = year === Number(today.slice(0, 4)) ? today : `${year}-12-31`
  return value >= min && value <= max ? value : defaultSelectedDayForYear(year, today)
}

export function shiftCalendarDay(
  day: string,
  offsetDays: number,
  year: number,
  today: string,
  allowCrossYear = false,
): string | null {
  const date = new Date(`${day}T12:00:00`)
  date.setDate(date.getDate() + offsetDays)
  const next = localDay(date.getTime())
  if (next > today) return null
  if (!allowCrossYear && !next.startsWith(String(year))) return null
  return next
}

function buildCalendarPeriod(
  year: number,
  startMonth: number,
  monthCount: number,
  byDay: ReadonlyMap<string, { milliseconds: number }>,
  today: string,
): ReadingCalendarPeriod {
  const start = new Date(year, startMonth, 1)
  const end = new Date(year, startMonth + monthCount, 1)
  const offset = (start.getDay() + 6) % 7
  const count = Math.round((end.getTime() - start.getTime()) / DAY_MILLISECONDS)
  const weeks = Math.ceil((offset + count) / 7)
  const months = Array.from({ length: monthCount }, (_, index) => {
    const monthStart = new Date(year, startMonth + index, 1)
    const elapsed = Math.round((monthStart.getTime() - start.getTime()) / DAY_MILLISECONDS)
    return { label: `${monthStart.getMonth() + 1}月`, column: Math.floor((offset + elapsed) / 7) + 1 }
  })
  const cells: ReadingHeatmapCell[] = Array.from({ length: weeks * 7 }, (_, index) => {
    const date = new Date(year, startMonth, index - offset + 1)
    const day = localDay(date.getTime())
    const time = byDay.get(day)?.milliseconds ?? 0
    return { day, time, level: readingHeatLevel(time), empty: date < start || date >= end, future: day > today }
  })
  return { month: startMonth, months, weeks, cells }
}

export function buildReadingCalendarPeriods(
  year: number,
  monthsPerPeriod: number,
  byDay: ReadonlyMap<string, { milliseconds: number }>,
  today: string,
): ReadingCalendarPeriod[] {
  return Array.from({ length: 12 / monthsPerPeriod }, (_, index) => index * monthsPerPeriod)
    .map(month => buildCalendarPeriod(year, month, monthsPerPeriod, byDay, today))
}

export function buildRecentReadingCalendarPeriod(
  year: number,
  anchorDay: string,
  byDay: ReadonlyMap<string, { milliseconds: number }>,
  today: string,
  monthCount = 3,
): ReadingCalendarPeriod {
  const effectiveDay = /^\d{4}-\d{2}-\d{2}$/.test(anchorDay) && anchorDay <= today
    ? anchorDay
    : defaultSelectedDayForYear(year, today)
  const anchorYear = Number(effectiveDay.slice(0, 4))
  const anchorMonth = Math.max(0, Math.min(11, Number(effectiveDay.slice(5, 7)) - 1))
  return buildCalendarPeriod(anchorYear, anchorMonth - (monthCount - 1), monthCount, byDay, today)
}

export function rankRecentBooks(
  summary: Pick<ReadingSummary, 'byBook'>,
  editions: ReadonlyMap<string, BookEdition>,
  limit = 6,
): RankedReadingBook[] {
  return [...summary.byBook]
    .flatMap(([id, stats]) => {
      const edition = editions.get(id)
      if (!edition || edition.book.trashed) return []
      return [{ ...edition, time: stats.milliseconds, lastRead: stats.lastRead, lastReadDay: stats.lastReadDay }]
    })
    .sort((first, second) =>
      second.lastReadDay.localeCompare(first.lastReadDay)
      || second.lastRead - first.lastRead
      || first.book.id.localeCompare(second.book.id))
    .slice(0, limit)
}
