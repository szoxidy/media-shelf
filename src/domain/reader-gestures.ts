/** Accumulate trackpad movement once per gesture and suppress its momentum tail. */
export class WheelPagination {
  private amount = 0
  private direction = 0
  private sampledAt = -Infinity
  private turnedAt = -Infinity
  private consumed = false

  push(delta: number, now: number): 'next' | 'prev' | null {
    if (!delta) return null
    const direction = Math.sign(delta)
    if (now - this.sampledAt > 180 || direction !== this.direction) {
      this.amount = 0
      this.consumed = false
    }
    this.sampledAt = now
    this.direction = direction
    if (this.consumed && (Math.abs(delta) < 80 || now - this.turnedAt < 360)) return null
    this.amount += delta
    if (Math.abs(this.amount) < 48 || now - this.turnedAt < 220) return null
    this.amount = 0
    this.consumed = true
    this.turnedAt = now
    return direction > 0 ? 'next' : 'prev'
  }
}

export interface ReaderTouchSample {
  startX: number
  startY: number
  endX: number
  endY: number
  durationMs: number
  viewportWidth: number
  tapX: number
  flow: 'paginated' | 'scrolled-doc'
}

export type ReaderTouchAction = 'next' | 'prev' | 'toggle-chrome' | null

export function viewportTouchPoint(touch: Pick<Touch, 'clientX' | 'clientY'>, frame?: Pick<DOMRect, 'left' | 'top'>) {
  return { x: touch.clientX + (frame?.left ?? 0), y: touch.clientY + (frame?.top ?? 0) }
}

export function classifyReaderTouch(sample: ReaderTouchSample): ReaderTouchAction {
  const dx = sample.endX - sample.startX
  const dy = sample.endY - sample.startY
  const absX = Math.abs(dx)
  const absY = Math.abs(dy)

  if (sample.flow === 'paginated' && sample.durationMs < 800 && absX >= 36 && absX > absY * 1.25) {
    return dx < 0 ? 'next' : 'prev'
  }
  if (sample.durationMs < 350 && absX <= 12 && absY <= 12) {
    if (sample.flow === 'paginated' && sample.viewportWidth > 0) {
      const ratio = sample.tapX / sample.viewportWidth
      if (ratio < 0.24) return 'prev'
      if (ratio > 0.76) return 'next'
    }
    return 'toggle-chrome'
  }
  return null
}
