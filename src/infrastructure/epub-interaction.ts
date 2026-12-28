import type Book from 'epubjs/types/book'
import type Contents from 'epubjs/types/contents'
import { resolveEpubLinkTarget } from '../domain/epub-source.ts'
import { classifyReaderTouch, viewportTouchPoint } from '../domain/reader-gestures.ts'
import type { ReaderPreferences } from '../domain/reader-preferences.ts'

const INTERACTIVE_TOUCH_TARGET = 'a, button, input, select, textarea, summary, details, video, audio, [role="button"], [contenteditable="true"]'

export interface EpubLinkHandlers {
  onAnnotation: (noteLink: HTMLAnchorElement, contents: Contents) => void
  onNavigate: (href: string) => void
  onDismissPanels: () => void
}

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

function supportsDocumentEventListeners(doc: Document): boolean {
  if (typeof doc.addEventListener !== 'function' || typeof doc.dispatchEvent !== 'function') return true
  let fired = false
  const probe = () => { fired = true }
  doc.addEventListener('shelf-event-probe', probe, { once: true })
  doc.dispatchEvent(new Event('shelf-event-probe'))
  doc.removeEventListener('shelf-event-probe', probe)
  return fired
}

// WebKit 会阻止父文档给无 allow-scripts 的沙箱 iframe 绑定事件监听，
// 且触摸命中仍落入 iframe；探测到后在同级挂透明父级遮罩收归事件，不放宽沙箱。
export function syncIframeGestureShield(contents: Contents): boolean {
  const interactive = supportsDocumentEventListeners(contents.document)
  const frame = contents.window?.frameElement as HTMLIFrameElement | null | undefined
  if (!frame) return !interactive
  frame.style.pointerEvents = interactive ? '' : 'none'
  const viewContainer = frame.parentElement
  const existing = viewContainer?.querySelector<HTMLElement>(':scope > .epub-gesture-shield')
  if (!interactive) {
    frame.tabIndex = -1
    if (viewContainer && !existing) {
      if (getComputedStyle(viewContainer).position === 'static') viewContainer.style.position = 'relative'
      const shield = document.createElement('div')
      shield.className = 'epub-gesture-shield'
      shield.setAttribute('aria-hidden', 'true')
      viewContainer.appendChild(shield)
    }
  } else {
    existing?.remove()
  }
  return !interactive
}

export function hitTestContentsElement(
  contentsList: readonly Contents[],
  clientX: number,
  clientY: number,
): { contents: Contents; element: Element } | null {
  for (const contents of contentsList) {
    const frame = contents.window?.frameElement as HTMLIFrameElement | null | undefined
    if (!frame || typeof contents.document?.elementFromPoint !== 'function') continue
    const rect = frame.getBoundingClientRect()
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) continue
    const element = contents.document.elementFromPoint(clientX - rect.left, clientY - rect.top)
    if (element) return { contents, element }
  }
  return null
}

export function handleEpubContentClick(
  target: Element | null,
  contents: Contents,
  book: Book | undefined,
  event: Event,
  handlers: EpubLinkHandlers,
): boolean {
  const noteLink = target?.closest?.<HTMLAnchorElement>('a.reader-noteref')
  if (noteLink) {
    event.preventDefault()
    event.stopImmediatePropagation()
    handlers.onAnnotation(noteLink, contents)
    return true
  }
  const link = target?.closest?.<HTMLAnchorElement>('a[href]')
  if (!link) return false
  const sectionHref = book?.spine.get(contents.sectionIndex)?.href || ''
  const resolved = resolveEpubLinkTarget(
    link.getAttribute('href') || '',
    sectionHref,
    book?.path.resolve('.') || '',
    href => Boolean(book?.spine.get(href)),
  )
  event.preventDefault()
  event.stopImmediatePropagation()
  if (resolved.kind === 'internal') {
    handlers.onDismissPanels()
    handlers.onNavigate(resolved.target)
  } else if (resolved.kind === 'external') {
    window.open(resolved.href, '_blank', 'noopener,noreferrer')
  }
  return true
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

export function bindHostFallbackSurface(
  host: HTMLElement,
  opts: Pick<ReaderTouchOptions, 'getFlow' | 'hasOpenPanel' | 'onTurn' | 'onToggleChrome'> & {
    isIframeBlocked: () => boolean
    getContents: () => Contents[]
    getBook: () => Book | undefined
    linkHandlers: EpubLinkHandlers
  },
): () => void {
  const unbindTouch = bindReaderTouchSurface({
    ...opts,
    target: host,
    resolvePoint: touch => viewportTouchPoint(touch),
    hasSelection: () => Boolean(globalThis.getSelection?.()?.toString()),
    resolveInteractiveAtPoint: (x, y) => (opts.isIframeBlocked() ? (hitTestContentsElement(opts.getContents(), x, y)?.element ?? null) : null),
  })
  const onHostClick = (event: MouseEvent) => {
    if (!opts.isIframeBlocked()) return
    const hit = hitTestContentsElement(opts.getContents(), event.clientX, event.clientY)
    if (hit && handleEpubContentClick(hit.element, hit.contents, opts.getBook(), event, opts.linkHandlers)) return
    opts.linkHandlers.onDismissPanels()
  }
  host.addEventListener('click', onHostClick)
  return () => { unbindTouch(); host.removeEventListener('click', onHostClick) }
}
