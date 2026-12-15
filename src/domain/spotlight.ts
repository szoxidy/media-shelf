import type { MediaItem } from './library.ts'

const dayMilliseconds = 86_400_000
const siteOffset = 8 * 60 * 60 * 1000

/** The public shelf changes at midnight in UTC+8, on every device. */
export function spotlightDate(now = new Date()) {
  return new Date(now.getTime() + siteOffset).toISOString().slice(0, 10)
}

export function nextSpotlightDelay(now = new Date()) {
  return Date.parse(`${spotlightDate(now)}T00:00:00+08:00`) + dayMilliseconds - now.getTime()
}

export function dailySpotlight(items: MediaItem[], day: string, count = 5) {
  const books = items.filter(item => item.kind === 'book' && (item.cover || item.readingUrl || item.id.startsWith('public-'))).sort((a, b) => a.id.localeCompare(b.id, 'en'))
  let seed = 2166136261
  for (const character of `shelf:${day}`) seed = Math.imul(seed ^ character.charCodeAt(0), 16777619)
  const random = () => {
    let value = seed += 0x6d2b79f5
    value = Math.imul(value ^ value >>> 15, value | 1)
    value ^= value + Math.imul(value ^ value >>> 7, value | 61)
    return ((value ^ value >>> 14) >>> 0) / 4294967296
  }
  for (let index = books.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1))
    const current = books[index]
    books[index] = books[other]
    books[other] = current
  }
  return books.slice(0, count)
}

export function resolveSpotlightBookClick(activeIndex: number, targetIndex: number): 'open' | number {
  return targetIndex === activeIndex ? 'open' : targetIndex
}
