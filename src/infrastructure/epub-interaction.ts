import { classifyReaderTouch } from '../domain/reader-gestures.ts'
import type { ReaderPreferences } from '../domain/reader-preferences.ts'

const INTERACTIVE_TOUCH_TARGET = 'a, button, input, select, textarea, summary, details, video, audio, [role="button"], [contenteditable="true"]'

export interface ReaderTouchOptions {
  target: Document | HTMLElement
  resolvePoint: (touch: Pick<Touch, 'clientX' | 'clientY'>) => { x: number; y: number }
  hasSelection: () => boolean
  getFlow: () => ReaderPreferences['flow']
  hasOpenPanel: () => boolean
  onTurn: (direction: 'next' | 'prev') => void
  onToggleChrome?: () => void
  resolveInteractiveAtPoint?: (x: number, y: number) => Element | null
}

export function bindReaderTouchSurface(options: ReaderTouchOptions): () => void {
  const { target, resolvePoint, hasSelection, getFlow, hasOpenPanel, onTurn, onToggleChrome, resolveInteractiveAtPoint } = options
  let gesture: { startX: number; startY: number; startedAt: number; blocked: boolean } | null = null
  let mouseTap: { id: number; startX: number; startY: number; startedAt: number; blocked: boolean } | null = null

  const onTouchStart = (event: Event) => {
    const touchEvent = event as TouchEvent
    if (touchEvent.touches.length !== 1) { gesture = null; return }
    const point = resolvePoint(touchEvent.touches[0])
    const hitElement = (touchEvent.target as Element | null)?.closest?.(INTERACTIVE_TOUCH_TARGET)
      || resolveInteractiveAtPoint?.(point.x, point.y)?.closest?.(INTERACTIVE_TOUCH_TARGET)
    gesture = { startX: point.x, startY: point.y, startedAt: performance.now(), blocked: hasOpenPanel() || hasSelection() || Boolean(hitElement) }
  }

  const onTouchMove = (event: Event) => {
    const touchEvent = event as TouchEvent
    if (!gesture || gesture.blocked || touchEvent.touches.length !== 1) {
      if (touchEvent.touches.length > 1) gesture = null
      return
    }
    if (getFlow() !== 'paginated' || hasSelection()) return
    const point = resolvePoint(touchEvent.touches[0])
    const dx = Math.abs(point.x - gesture.startX)
    if (touchEvent.cancelable && dx > 8 && dx > Math.abs(point.y - gesture.startY) * 1.15) touchEvent.preventDefault()
  }

  const onTouchCancel = () => { gesture = null }

  const onTouchEnd = (event: Event) => {
    const touchEvent = event as TouchEvent
    const current = gesture
    gesture = null
    if (!current || current.blocked || touchEvent.touches.length > 0 || hasSelection()) return
    const touch = touchEvent.changedTouches[0]
    if (!touch) return
    const point = resolvePoint(touch)
    const action = classifyReaderTouch({
      startX: current.startX, startY: current.startY, endX: point.x, endY: point.y,
      durationMs: performance.now() - current.startedAt, viewportWidth: window.innerWidth, tapX: point.x, flow: getFlow(),
    })
    if (action === 'next' || action === 'prev') { touchEvent.preventDefault(); onTurn(action) }
    else if (action === 'toggle-chrome') onToggleChrome?.()
  }

  // 非触控指针（鼠标/笔）轻点正文可恢复/收起控件；跳过 pointerType==='touch' 避免与 touchend 重复切换。
  const onPointerDown = (event: Event) => {
    const pointerEvent = event as PointerEvent
    if (pointerEvent.pointerType === 'touch' || !pointerEvent.isPrimary || pointerEvent.button !== 0) {
      mouseTap = null
      return
    }
    const point = resolvePoint(pointerEvent)
    const hitElement = (pointerEvent.target as Element | null)?.closest?.(INTERACTIVE_TOUCH_TARGET)
      || resolveInteractiveAtPoint?.(point.x, point.y)?.closest?.(INTERACTIVE_TOUCH_TARGET)
    mouseTap = {
      id: pointerEvent.pointerId,
      startX: point.x,
      startY: point.y,
      startedAt: performance.now(),
      blocked: hasOpenPanel() || hasSelection() || Boolean(hitElement),
    }
  }

  const onPointerCancel = () => { mouseTap = null }

  const onPointerUp = (event: Event) => {
    const pointerEvent = event as PointerEvent
    const current = mouseTap
    mouseTap = null
    if (!current || current.blocked || pointerEvent.pointerType === 'touch' || pointerEvent.pointerId !== current.id) return
    if (hasSelection()) return
    const point = resolvePoint(pointerEvent)
    if (performance.now() - current.startedAt < 400 && Math.hypot(point.x - current.startX, point.y - current.startY) <= 6) {
      onToggleChrome?.()
    }
  }

  target.addEventListener('touchstart', onTouchStart, { passive: true })
  target.addEventListener('touchmove', onTouchMove, { passive: false })
  target.addEventListener('touchend', onTouchEnd, { passive: false })
  target.addEventListener('touchcancel', onTouchCancel, { passive: true })
  target.addEventListener('pointerdown', onPointerDown, { passive: true })
  target.addEventListener('pointerup', onPointerUp, { passive: true })
  target.addEventListener('pointercancel', onPointerCancel, { passive: true })
  return () => {
    target.removeEventListener('touchstart', onTouchStart)
    target.removeEventListener('touchmove', onTouchMove)
    target.removeEventListener('touchend', onTouchEnd)
    target.removeEventListener('touchcancel', onTouchCancel)
    target.removeEventListener('pointerdown', onPointerDown)
    target.removeEventListener('pointerup', onPointerUp)
    target.removeEventListener('pointercancel', onPointerCancel)
  }
}
