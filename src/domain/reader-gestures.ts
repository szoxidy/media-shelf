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
