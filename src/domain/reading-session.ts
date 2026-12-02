import type { ReadingInterval } from './reading.ts'

export interface PendingReadingWrite {
  bookId: string
  interval: ReadingInterval
}

/** Buffers reading intervals so an asynchronous storage failure never drops time. */
export class ReadingSessionBuffer {
  private pending: PendingReadingWrite[] = []

  get size() {
    return this.pending.length
  }

  enqueue(bookId: string, interval: ReadingInterval) {
    const last = this.pending.at(-1)
    if (last?.bookId === bookId && last.interval.end === interval.start) {
      last.interval.end = interval.end
    } else {
      this.pending.push({ bookId, interval: { ...interval } })
    }
  }

  take() {
    return this.pending.shift()
  }

  restore(write: PendingReadingWrite) {
    const next = this.pending[0]
    if (next?.bookId === write.bookId && write.interval.end === next.interval.start) {
      next.interval.start = write.interval.start
    } else {
      this.pending.unshift({ bookId: write.bookId, interval: { ...write.interval } })
    }
  }
}
