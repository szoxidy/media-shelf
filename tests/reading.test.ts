import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ReadingClock,
  computeReadingInsights,
  countReadableChars,
  formatCharCount,
  formatChineseDate,
  formatLastReadDay,
  localDay,
  splitReadingInterval,
  splitReadingSlots,
  readingDuration,
  summarizeReading,
} from '../src/domain/reading.ts'
import { ReadingSessionBuffer } from '../src/domain/reading-session.ts'
import type { BookEdition } from '../src/domain/book-display.ts'
import {
  adjacentPdfPage,
  comfortableTypography,
  effectiveReaderMargin,
  epubColumnGap,
  formatEpubPageRange,
  normalizePdfPage,
  safeChapterProgress,
  usesDoublePage,
} from '../src/domain/reader-layout.ts'
import { classifyReaderTouch, WheelPagination } from '../src/domain/reader-gestures.ts'
import {
  buildReadingCalendarPeriods,
  buildRecentReadingCalendarPeriod,
  defaultSelectedDayForYear,
  monthsPerCalendarPeriod,
  normalizeSelectedDay,
  rankRecentBooks,
  readingHeatLevel,
  shiftCalendarDay,
} from '../src/domain/reading-calendar.ts'

test('阅读统计按原文件和日期累计，文件移出后历史仍计入总时长', () => {
  const records = [
    { id: '1', day: '2026-11-16', bookId: 'old-file', milliseconds: 23_000, updatedAt: 42 },
    { id: '2', day: '2026-11-17', bookId: 'new-file', milliseconds: 5_000, updatedAt: 53 },
    { id: '3', day: '2026-11-17', bookId: 'old-file', milliseconds: 12_000, updatedAt: 45 },
  ]
  const summary = summarizeReading(records)
  assert.equal(summary.milliseconds, 40_000)
  assert.equal(summary.chars, 0)
  assert.deepEqual(summary.byDay.get('2026-11-17'), { milliseconds: 17_000, chars: 0, records: records.slice(1) })
  assert.deepEqual(summary.byBook.get('old-file'), { milliseconds: 35_000, chars: 0, lastRead: 45, lastReadDay: '2026-11-17' })
  assert.equal(summary.byBook.size, 2)
})

test('reading time retains seconds and carries minutes, hours and days exactly', () => {
  assert.equal(readingDuration(1000), '0 分 1 秒')
  assert.equal(readingDuration(68_000), '1 分 08 秒')
  assert.equal(readingDuration(7_196_000), '1 小时 59 分 56 秒')
  assert.equal(readingDuration(86_400_000), '1 天 00 小时 00 分 00 秒')
  assert.equal(readingDuration(176_461_000), '2 天 01 小时 01 分 01 秒')
})

test('trackpad movement turns once and its momentum does not run through pages', () => {
  const wheel = new WheelPagination()
  assert.equal(wheel.push(10, 0), null)
  assert.equal(wheel.push(20, 30), null)
  assert.equal(wheel.push(24, 60), 'next')
  for (let now = 80; now <= 600; now += 20) assert.equal(wheel.push(6, now), null)
  assert.equal(wheel.push(100, 1000), 'next')
  assert.equal(wheel.push(-100, 1400), 'prev')
})

test('spreads respect available reading width, explicit preference and scrolling', () => {
  assert.equal(usesDoublePage('auto', 1440, 'paginated'), true)
  assert.equal(usesDoublePage('auto', 820, 'paginated'), true)
  assert.equal(usesDoublePage('auto', 759, 'paginated'), false)
  assert.equal(usesDoublePage('auto', 667, 'paginated'), false)
  assert.equal(usesDoublePage('double', 820, 'paginated'), true)
  assert.equal(usesDoublePage('double', 667, 'paginated'), true)
  assert.equal(usesDoublePage('double', 390, 'paginated'), false)
  assert.equal(usesDoublePage('single', 1600, 'paginated'), false)
  assert.equal(usesDoublePage('double', 1440, 'scrolled-doc'), false)
})

test('PDF spread turns preserve page order and the final unpaired page', () => {
  assert.equal(adjacentPdfPage(1, 5, true, 'next'), 3)
  assert.equal(adjacentPdfPage(3, 5, true, 'next'), 5)
  assert.equal(adjacentPdfPage(5, 5, true, 'next'), 5)
  assert.equal(adjacentPdfPage(3, 5, true, 'prev'), 1)
  assert.equal(adjacentPdfPage(1, 5, true, 'prev'), 1)
  assert.equal(adjacentPdfPage(2, 5, false, 'next'), 3)
})

test('PDF 续读与手动跳转共用有效整数页码，保留边界内的页数', () => {
  for (const value of [null, '', 'invalid', 'Infinity', '-2.9', '1.5']) assert.equal(normalizePdfPage(value, 3), 1)
  assert.equal(normalizePdfPage('2.5', 3), 2)
  assert.equal(normalizePdfPage('20', 222), 20)
  assert.equal(normalizePdfPage('500', 222), 222)
})

test('阅读计时缓冲在写入失败后保留并合并未保存区间', () => {
  const buffer = new ReadingSessionBuffer()
  buffer.enqueue('book', { start: 0, end: 10 })
  buffer.enqueue('book', { start: 10, end: 20 })
  const first = buffer.take()
  assert.deepEqual(first, { bookId: 'book', interval: { start: 0, end: 20 } })
  buffer.enqueue('book', { start: 20, end: 30 })
  buffer.restore(first!)
  assert.deepEqual(buffer.take(), { bookId: 'book', interval: { start: 0, end: 30 } })
})

test('the clock counts foreground reading and excludes paused time', () => {
  const clock = new ReadingClock(0)
  assert.equal(clock.take(1000), null)
  assert.equal(clock.transition(true, 1000), null)
  assert.deepEqual(clock.take(11_000), { start: 1000, end: 11_000 })
  assert.deepEqual(clock.transition(false, 13_000), { start: 11_000, end: 13_000 })
  assert.equal(clock.take(90_000), null)
  assert.equal(clock.transition(true, 100_000), null)
  assert.deepEqual(clock.take(110_000), { start: 100_000, end: 110_000 })
})

test('idle time is capped and renewed activity does not count the idle gap', () => {
  const clock = new ReadingClock(0)
  clock.transition(true, 0)
  assert.deepEqual(clock.take(400_000), { start: 0, end: 300_000 })
  assert.equal(clock.activity(600_000), null)
  assert.deepEqual(clock.take(610_000), { start: 600_000, end: 610_000 })
})

test('cross-midnight reading is assigned to the correct local calendar days', () => {
  const start = new Date(2026, 10, 15, 23, 59, 50).getTime()
  const end = new Date(2026, 10, 16, 0, 0, 20).getTime()
  assert.deepEqual(splitReadingInterval({ start, end }), [
    { day: '2026-11-15', milliseconds: 10_000 },
    { day: '2026-11-16', milliseconds: 20_000 },
  ])
  assert.equal(localDay(new Date(2026, 0, 1, 0, 1).getTime()), '2026-01-01')
})

test('阅读热力图按年份与阈值分段，日期移动不越过当年或今天', () => {
  assert.deepEqual(
    [0, 1, 1_800_000, 3_600_000, 7_200_000].map(readingHeatLevel),
    [0, 1, 2, 3, 4],
  )
  assert.deepEqual([900, 600, 390].map(monthsPerCalendarPeriod), [12, 6, 4])
  assert.equal(defaultSelectedDayForYear(2026, '2026-11-21'), '2026-11-21')
  assert.equal(defaultSelectedDayForYear(2025, '2026-11-21'), '2025-12-31')
  assert.equal(normalizeSelectedDay('', 2026, '2026-11-21'), '2026-11-21')
  assert.equal(normalizeSelectedDay('2026-12-01', 2026, '2026-11-21'), '2026-11-21')
  assert.equal(shiftCalendarDay('2026-11-21', 1, 2026, '2026-11-21'), null)
  assert.equal(shiftCalendarDay('2026-01-01', -1, 2026, '2026-11-21'), null)
  assert.equal(shiftCalendarDay('2026-11-21', -7, 2026, '2026-11-21'), '2026-11-14')

  const periods = buildReadingCalendarPeriods(
    2026,
    12,
    new Map([['2026-11-20', { milliseconds: 3_600_000 }]]),
    '2026-11-21',
  )
  assert.equal(periods.length, 1)
  const realDays = periods[0].cells.filter(cell => !cell.empty)
  assert.equal(realDays.length, 365)
  const nov20 = realDays.find(cell => cell.day === '2026-11-20')
  const nov22 = realDays.find(cell => cell.day === '2026-11-22')
  assert.equal(nov20?.level, 3)
  assert.equal(nov20?.future, false)
  assert.equal(nov22?.future, true)
})

test('EPUB 页码范围与章节进度在单双页和零总页边界下保持稳定', () => {
  assert.equal(formatEpubPageRange(3, 4, true, true), '3 – 4')
  assert.equal(formatEpubPageRange(3, 4, false, true), '3')
  assert.equal(formatEpubPageRange(3, 3, true, true), '3')
  assert.equal(formatEpubPageRange(3, 4, true, false), '3')
  assert.equal(safeChapterProgress(5, 10), 0.5)
  assert.equal(safeChapterProgress(12, 10), 1)
  assert.equal(safeChapterProgress(1, 0), 0)
  assert.equal(safeChapterProgress(Number.NaN, 10), 0)
})

test('阅读边距默认舒适居中，并在窄屏与双栏下自动保证最小版心宽度', () => {
  assert.equal(comfortableTypography(1440).margin, 48)
  assert.equal(comfortableTypography(390).margin, 20)
  assert.equal(comfortableTypography(320).margin, 16)
  assert.equal(effectiveReaderMargin(48, 800, false), 48)
  assert.equal(epubColumnGap(48, 1480, true), 96)
  assert.equal(effectiveReaderMargin(84, 374, false), 32)
  assert.equal(effectiveReaderMargin(84, 304, false), 18)
  assert.equal(effectiveReaderMargin(4, 800, false), 12)
})

test('移动端触摸手势区分左右滑动翻页、边区点按翻页与中央沉浸切换', () => {
  assert.equal(classifyReaderTouch({ startX: 300, startY: 400, endX: 200, endY: 410, durationMs: 180, viewportWidth: 390, tapX: 200, flow: 'paginated' }), 'next')
  assert.equal(classifyReaderTouch({ startX: 120, startY: 400, endX: 240, endY: 395, durationMs: 210, viewportWidth: 390, tapX: 240, flow: 'paginated' }), 'prev')
  assert.equal(classifyReaderTouch({ startX: 200, startY: 400, endX: 215, endY: 220, durationMs: 200, viewportWidth: 390, tapX: 215, flow: 'paginated' }), null)
  assert.equal(classifyReaderTouch({ startX: 50, startY: 400, endX: 52, endY: 401, durationMs: 110, viewportWidth: 390, tapX: 52, flow: 'paginated' }), 'prev')
  assert.equal(classifyReaderTouch({ startX: 340, startY: 400, endX: 338, endY: 402, durationMs: 110, viewportWidth: 390, tapX: 338, flow: 'paginated' }), 'next')
  assert.equal(classifyReaderTouch({ startX: 195, startY: 400, endX: 196, endY: 401, durationMs: 110, viewportWidth: 390, tapX: 196, flow: 'paginated' }), 'toggle-chrome')
  assert.equal(classifyReaderTouch({ startX: 300, startY: 400, endX: 180, endY: 405, durationMs: 180, viewportWidth: 390, tapX: 180, flow: 'scrolled-doc' }), null)
  assert.equal(classifyReaderTouch({ startX: 50, startY: 400, endX: 50, endY: 400, durationMs: 90, viewportWidth: 390, tapX: 50, flow: 'scrolled-doc' }), 'toggle-chrome')
})

test('移动端默认阅读热力图仅展示锚定日期所在的最近三个月（支持跨年回望与跨年点选）', () => {
  const dec = buildRecentReadingCalendarPeriod(2026, '2026-12-25', new Map(), '2026-12-25')
  assert.deepEqual(dec.months.map(item => item.label), ['10月', '11月', '12月'])
  const feb = buildRecentReadingCalendarPeriod(2026, '2026-02-10', new Map(), '2026-02-10')
  assert.deepEqual(feb.months.map(item => item.label), ['12月', '1月', '2月'])
  const jan = buildRecentReadingCalendarPeriod(2027, '2027-01-15', new Map(), '2027-01-15')
  assert.deepEqual(jan.months.map(item => item.label), ['11月', '12月', '1月'])
  // 今天是 2027-01-15 时点击跨年格子 2026-12-30，绝不能跳到未来的 2027-10~12
  const crossYearClick = buildRecentReadingCalendarPeriod(2027, '2026-12-30', new Map(), '2027-01-15')
  assert.deepEqual(crossYearClick.months.map(item => item.label), ['10月', '11月', '12月'])
  const realCells = crossYearClick.cells.filter(cell => !cell.empty)
  assert.ok(realCells.every(cell => cell.day.startsWith('2026-') && !cell.future))
  assert.ok(realCells.some(cell => cell.day === '2026-12-30'))
  assert.equal(shiftCalendarDay('2027-01-03', -7, 2027, '2027-01-15', true), '2026-12-27')
  assert.equal(shiftCalendarDay('2026-12-27', 7, 2027, '2027-01-15', true), '2027-01-03')
  assert.equal(shiftCalendarDay('2027-01-15', 1, 2027, '2027-01-15', true), null)
  const may = buildRecentReadingCalendarPeriod(2026, '2026-05-15', new Map(), '2026-05-15')
  assert.deepEqual(may.months.map(item => item.label), ['3月', '4月', '5月'])
})

test('阅读档案真实统计准确计算连续天数、本月时长、日均时长与最近日期', () => {
  const records = [
    { id: '1', day: '2026-11-28', bookId: 'a', milliseconds: 1_200_000, updatedAt: new Date(2026, 10, 28, 21, 0).getTime() },
    { id: '2', day: '2026-11-29', bookId: 'a', milliseconds: 1_800_000, updatedAt: new Date(2026, 10, 29, 21, 0).getTime() },
    { id: '3', day: '2026-11-30', bookId: 'a', milliseconds: 600_000, updatedAt: new Date(2026, 10, 30, 21, 0).getTime() },
    { id: '4', day: '2026-12-26', bookId: 'b', milliseconds: 900_000, updatedAt: new Date(2026, 11, 26, 22, 0).getTime() },
    { id: '5', day: '2026-12-27', bookId: 'b', milliseconds: 1_500_000, updatedAt: new Date(2026, 11, 27, 20, 0).getTime() },
  ]
  const insights = computeReadingInsights(records, '2026-12-27')
  assert.equal(insights.currentStreak, 2)
  assert.equal(insights.longestStreak, 3)
  assert.equal(insights.monthMilliseconds, 2_400_000)
  assert.equal(insights.averageDailyMilliseconds, 1_200_000)
  assert.equal(formatLastReadDay(records[4].updatedAt, '2026-12-27'), '今天')
  assert.equal(formatLastReadDay(records[3].updatedAt, '2026-12-27'), '昨天')
  assert.equal(formatLastReadDay(records[0].updatedAt, '2026-12-27'), '11/28')
})

test('跨年连续阅读按有时长的本地日期去重，保留昨天的连续天数，排除未来记录', () => {
  const records = [
    { id: '1', day: '2027-01-01', bookId: 'a', milliseconds: 60_000, updatedAt: 2 },
    { id: '2', day: '2026-12-31', bookId: 'a', milliseconds: 30_000, updatedAt: 1 },
    { id: '3', day: '2027-01-01', bookId: 'b', milliseconds: 90_000, updatedAt: 3 },
    { id: '4', day: '2027-01-02', bookId: 'c', milliseconds: 0, chars: 10, updatedAt: 4 },
    { id: '5', day: '2027-01-04', bookId: 'a', milliseconds: 60_000, updatedAt: 5 },
  ]
  const insights = computeReadingInsights(records, '2027-01-02')
  assert.equal(insights.currentStreak, 2)
  assert.equal(insights.longestStreak, 2)
  assert.equal(insights.monthActiveDays, 1)
  assert.equal(insights.monthMilliseconds, 150_000)
  assert.equal(insights.averageDailyMilliseconds, 90_000)
  assert.equal(insights.summary.byDay.size, 2)
  assert.equal(insights.summary.byBook.size, 2)
  assert.equal(insights.totalChars, 10)
  assert.equal(insights.peakSlot, null)
  assert.equal(computeReadingInsights(records, '2027-01-03').currentStreak, 0)
  assert.equal(computeReadingInsights([], '2027-01-01').averageDailyMilliseconds, 0)
})

test('最近翻阅按文件累计，跨午夜采用阅读日期，移除的文件保留历史但不占续读名额', () => {
  const midnight = new Date(2027, 0, 1).getTime()
  const summary = summarizeReading([
    { id: '1', day: '2026-12-31', bookId: 'a', milliseconds: 40_000, updatedAt: midnight },
    { id: '2', day: '2026-12-30', bookId: 'a', milliseconds: 20_000, updatedAt: midnight - 86_400_000 },
    { id: '3', day: '2027-01-01', bookId: 'b', milliseconds: 10_000, updatedAt: midnight + 10_000 },
    { id: '4', day: '2027-01-01', bookId: 'trash', milliseconds: 30_000, updatedAt: midnight + 40_000 },
    { id: '5', day: '2027-01-01', bookId: 'removed', milliseconds: 30_000, updatedAt: midnight + 70_000 },
    { id: '6', day: '2027-01-01', bookId: 'a', milliseconds: 0, chars: 3, updatedAt: midnight + 80_000 },
  ])
  const editions = new Map<string, BookEdition>()
  for (const id of ['a', 'b', 'trash']) {
    editions.set(id, {
      title: id,
      book: { id, filename: id, format: 'epub', size: 0, blob: new Blob(), addedAt: '', entryId: null, trashed: id === 'trash' },
    })
  }
  const recent = rankRecentBooks(summary, editions, 2)
  assert.equal(summary.milliseconds, 130_000)
  assert.deepEqual(recent.map(entry => [entry.book.id, entry.time, entry.lastReadDay]), [
    ['b', 10_000, '2027-01-01'],
    ['a', 60_000, '2026-12-31'],
  ])
  assert.equal(formatLastReadDay(recent[1].lastReadDay, '2027-01-01'), '昨天')
})

test('字数统计、时段切分、近 7 天趋势与单书占比计算准确', () => {
  assert.equal(countReadableChars('思考，快与慢 — Thinking, Fast and Slow 2026'), 10)
  assert.equal(formatCharCount(850), '850 字')
  assert.equal(formatCharCount(12_340), '1.23 万字')
  assert.equal(formatCharCount(152_000), '15.2 万字')
  assert.equal(formatChineseDate('2026-12-27'), '2026 年 12 月 27 日')

  const start = new Date(2026, 11, 26, 23, 50, 0).getTime()
  const end = new Date(2026, 11, 27, 0, 20, 0).getTime()
  const split = splitReadingSlots({ start, end })
  assert.deepEqual(split, [
    { day: '2026-12-26', milliseconds: 600_000, slots: [0, 0, 0, 600_000] },
    { day: '2026-12-27', milliseconds: 1_200_000, slots: [1_200_000, 0, 0, 0] },
  ])

  const insights = computeReadingInsights([
    { id: '1', day: '2026-12-26', bookId: 'a', milliseconds: 1_800_000, chars: 9_000, slots: [0, 0, 600_000, 1_200_000], updatedAt: start },
    { id: '2', day: '2026-12-27', bookId: 'b', milliseconds: 600_000, chars: 3_000, slots: [600_000, 0, 0, 0], updatedAt: end },
  ], '2026-12-27')
  assert.equal(insights.totalChars, 12_000)
  assert.equal(insights.charsPerMinute, 300)
  assert.equal(insights.monthActiveDays, 2)
  assert.equal(insights.recent7Days.length, 7)
  assert.equal(insights.recent7Days[6].isToday, true)
  assert.equal(insights.recent7Days[6].milliseconds, 600_000)
  assert.equal(insights.peakSlot?.key, 'evening')
  assert.equal(insights.bookShares[0].bookId, 'a')
  assert.equal(insights.bookShares[0].ratio, 0.75)
})
