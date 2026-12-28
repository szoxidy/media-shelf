import type Contents from 'epubjs/types/contents'
import { EPUB_CONTENT_SECURITY_POLICY } from '../domain/epub-source.ts'
import { displayTextOffset, formatReadingText, originalTextOffset } from '../domain/reader-text.ts'
import type { FormattedReadingText } from '../domain/reader-text.ts'

const UNSAFE_ELEMENTS = 'script, iframe, object, embed, form, base, meta[http-equiv="refresh"]'
const SKIPPED_TEXT_ANCESTORS = 'pre, code, kbd, samp, math, .math, .formula, .equation, .katex, .MathJax, [role="math"], svg, style, script, a, rt'
const BLOCK_ANCESTORS = 'p, li, dd, dt, td, th, blockquote, h1, h2, h3, h4, h5, h6, div, section, article, body'
const FOCUSABLE_ELEMENTS = 'a[href], area[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]'
const FONT_FACE_STYLE_ID = 'shelf-reader-font-face'
const TYPOGRAPHY_STYLE_ID = 'shelf-reader-typography'
const originalTabIndexes = new WeakMap<Element, string | null>()

export interface VisibleReadingAnchor {
  cfi: string
  viewportOffsetY: number
}

export interface EpubPaginatedSpread {
  spreadIndex: number
  totalSpreads: number
  startPage: number
  endPage: number
  totalPages: number
  delta: number
  maxLeft: number
}

export function resolveEpubPaginatedSpread(
  container: { scrollLeft: number; scrollWidth: number; clientWidth: number },
  layout?: { delta?: number; divisor?: number },
): EpubPaginatedSpread | null {
  const delta = layout?.delta || container.clientWidth
  if (!Number.isFinite(delta) || delta <= 0) return null
  if (!Number.isFinite(container.scrollWidth) || container.scrollWidth <= 0) return null
  const viewportWidth = container.clientWidth || delta
  const divisor = layout?.divisor && layout.divisor > 1 ? Math.round(layout.divisor) : 1
  const totalSpreads = Math.max(1, Math.ceil((container.scrollWidth - 2) / delta))
  const maxLeft = Math.max(0, container.scrollWidth - viewportWidth)
  const spreadIndex = Math.max(0, Math.min(totalSpreads - 1, Math.round(container.scrollLeft / delta)))
  const totalPages = totalSpreads * divisor
  const startPage = spreadIndex * divisor + 1
  const endPage = Math.min(totalPages, startPage + divisor - 1)
  return { spreadIndex, totalSpreads, startPage, endPage, totalPages, delta, maxLeft }
}

// 0.3.93 的 RTL moveTo 还依赖 view.width()，竖排则按 flow 切换轴和 delta。
// iframe 内的物理坐标只用于普通横排；其余布局保留 manager.display 的原生目标。
export function canSnapEpubOffset(manager?: { settings: { direction?: string }; writingMode?: string; layout?: { name?: string } }) {
  return manager?.settings.direction === 'ltr' && manager.writingMode === 'horizontal-tb'
    && manager.layout?.name !== 'pre-paginated'
}

export function createEpubContainerBinding(onScroll: () => void) {
  let boundTarget: EventTarget | undefined

  function unbind() {
    if (!boundTarget) return
    boundTarget.removeEventListener('scroll', onScroll)
    boundTarget = undefined
  }

  function bind(target: EventTarget | undefined) {
    if (target === boundTarget) return
    unbind()
    if (!target) return
    boundTarget = target
    target.addEventListener('scroll', onScroll, { passive: true })
  }

  return { bind, unbind }
}

export function alignEpubPaginatedScrollOffset(
  scrollLeft: number,
  delta: number,
  container: { scrollWidth: number; clientWidth: number },
) {
  if (!Number.isFinite(scrollLeft) || !Number.isFinite(delta) || delta <= 0) return null
  const viewportWidth = container.clientWidth || delta
  const extent = Math.max(0, container.scrollWidth - viewportWidth)
  if (Math.abs(scrollLeft - extent) <= 1) return null
  const aligned = Math.max(0, Math.min(extent, Math.round(scrollLeft / delta) * delta))
  return Math.abs(scrollLeft - aligned) > 1 ? aligned : null
}

// 分页模式下 iframe 内跨栏隐藏的脚注/链接仍处于同一文档中，Tab 聚焦会触发浏览器强行横向滚动容器并切裂双栏。
export function syncEpubVisibleFocusables(
  host: HTMLElement | undefined,
  contentsList: Contents[],
  paginated: boolean,
) {
  const viewport = paginated ? host?.getBoundingClientRect() : undefined
  for (const contents of contentsList) {
    const doc = contents.document
    if (!doc) continue
    const frame = paginated ? contents.window.frameElement?.getBoundingClientRect() : undefined
    const visLeft = viewport && frame ? Math.max(viewport.left - frame.left, 0) : 0
    const visRight = viewport && frame ? Math.min(viewport.right - frame.left, frame.width) : 0
    const visTop = viewport && frame ? Math.max(viewport.top - frame.top, 0) : 0
    const visBottom = viewport && frame ? Math.min(viewport.bottom - frame.top, frame.height) : 0
    const hasViewport = Boolean(viewport && frame && visRight > visLeft && visBottom > visTop)

    for (const element of doc.querySelectorAll(FOCUSABLE_ELEMENTS)) {
      if (!originalTabIndexes.has(element)) {
        originalTabIndexes.set(element, element.getAttribute('tabindex'))
      }
      const original = originalTabIndexes.get(element) ?? null
      if (!paginated) {
        if (original === null) element.removeAttribute('tabindex')
        else element.setAttribute('tabindex', original)
        continue
      }
      if (original === '-1') continue
      const clientRects = element.getClientRects()
      const rects = clientRects.length > 0 ? [...clientRects] : [element.getBoundingClientRect()]
      const visible = hasViewport && rects.some(rect =>
        (rect.width > 0 || rect.height > 0)
        && rect.right > visLeft + 1
        && rect.left < visRight - 1
        && rect.bottom > visTop + 1
        && rect.top < visBottom - 1,
      )
      if (visible) {
        if (original === null) element.removeAttribute('tabindex')
        else element.setAttribute('tabindex', original)
      } else if (element.getAttribute('tabindex') !== '-1') {
        element.setAttribute('tabindex', '-1')
      }
    }
  }
}

export function resolveEpubHorizontalScrollOffset(
  offset: number,
  delta: number,
  container: { scrollWidth: number; clientWidth: number },
  paginated: boolean,
) {
  if (!Number.isFinite(offset) || !Number.isFinite(delta) || delta <= 0) return null
  const viewportWidth = container.clientWidth || delta
  const extent = Math.max(0, container.scrollWidth - viewportWidth)
  const raw = paginated ? Math.floor(offset / delta) * delta : offset
  return Math.max(0, Math.min(extent, Math.round(raw)))
}

export function syncEpubFontFace(
  document: Document,
  fontKey: string,
  face?: { family: string; source: string; weight: string },
) {
  const existing = document.getElementById(FONT_FACE_STYLE_ID)
  if (!face) {
    existing?.remove()
    return
  }
  if (existing?.dataset.fontKey === fontKey && existing.textContent) return
  const styleElement = existing || document.createElement('style')
  styleElement.id = FONT_FACE_STYLE_ID
  styleElement.dataset.fontKey = fontKey
  styleElement.textContent = `@font-face{font-family:"${face.family}";src:${face.source};font-weight:${face.weight};font-style:normal;font-display:block}`
  if (!styleElement.isConnected) document.head?.appendChild(styleElement)
}

export function syncEpubTypographyStyle(document: Document, css: string) {
  const existing = document.getElementById(TYPOGRAPHY_STYLE_ID)
  if (existing && existing.textContent === css) return
  const styleElement = existing || document.createElement('style')
  styleElement.id = TYPOGRAPHY_STYLE_ID
  styleElement.textContent = css
  if (!styleElement.isConnected) document.head?.appendChild(styleElement)
}

export function sanitizeEpubDocument(document: Document) {
  for (const element of document.querySelectorAll(UNSAFE_ELEMENTS)) element.remove()
  for (const element of document.querySelectorAll('*')) {
    for (const attribute of [...element.attributes]) {
      if (/^on/i.test(attribute.name)) element.removeAttribute(attribute.name)
    }
  }
  const policy = document.createElement('meta')
  policy.setAttribute('http-equiv', 'Content-Security-Policy')
  policy.setAttribute('content', EPUB_CONTENT_SECURITY_POLICY)
  document.head?.prepend(policy)
}

export function enhanceEpubTypographyDom(contents: Contents, prePaginated: boolean) {
  for (const image of contents.document.querySelectorAll('img')) {
    image.setAttribute('draggable', 'false')
  }
  if (!prePaginated) {
    for (const svg of contents.document.querySelectorAll('svg[preserveAspectRatio="none"]')) {
      if (svg.querySelector('image')) svg.setAttribute('preserveAspectRatio', 'xMidYMid meet')
    }
    for (const heading of contents.document.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
      if (contents.window.getComputedStyle(heading).position === 'absolute') {
        heading.classList.add('reader-flow-heading')
      }
    }
  }
  for (const paragraph of contents.document.querySelectorAll('p')) {
    const initial = paragraph.firstElementChild
    if (initial?.matches('span, b, strong, em') && (initial.textContent?.trim().length ?? 0) <= 3) {
      const style = contents.window.getComputedStyle(initial)
      const paragraphSize = parseFloat(contents.window.getComputedStyle(paragraph).fontSize)
      if (/drop.?caps?|initial/i.test(initial.className) || (style.float !== 'none' && parseFloat(style.fontSize) > paragraphSize * 1.4)) {
        initial.classList.add('reader-initial')
      }
    }
    const align = contents.window.getComputedStyle(paragraph).textAlign
    const text = paragraph.textContent?.trim() ?? ''
    const isShortBoldLabel =
      text.length <= 28 &&
      !/[。！？!?…」”]$/.test(text) &&
      (paragraph.children.length === 1 &&
        paragraph.firstElementChild?.matches('b, strong') &&
        paragraph.firstElementChild.textContent?.trim() === text)
    if (
      text.length > 0 &&
      !isShortBoldLabel &&
      !paragraph.closest('blockquote, figure, figcaption, table') &&
      !paragraph.querySelector('img, svg')
    ) {
      if (['center', 'right', 'end'].includes(align)) {
        paragraph.classList.add('reader-aligned-paragraph')
      } else {
        paragraph.classList.add('reader-paragraph')
      }
    }
  }
}

export class EpubTextFormatter {
  private readonly formattedNodes = new WeakMap<Text, { source: string; mode: string; formatted: FormattedReadingText }>()

  format(contents: Contents, options: { punctuation: boolean; spacing: boolean }) {
    const mode = `${options.punctuation}:${options.spacing}`
    const walker = contents.document.createTreeWalker(contents.document.body, NodeFilter.SHOW_TEXT)
    const nodes: Text[] = []
    for (let current = walker.nextNode(); current; current = walker.nextNode()) {
      const node = current as Text
      if (!node.parentElement?.closest(SKIPPED_TEXT_ANCESTORS)) nodes.push(node)
    }
    const block = (node?: Text) => node?.parentElement?.closest(BLOCK_ANCESTORS)
    const sourceText = (node: Text) => this.formattedNodes.get(node)?.source ?? node.data
    for (const [index, node] of nodes.entries()) {
      const previous = this.formattedNodes.get(node)
      if (previous?.mode === mode) continue
      const source = previous?.source ?? node.data
      const before = index > 0 && block(nodes[index - 1]) === block(node) ? sourceText(nodes[index - 1]).slice(-1) : ''
      const after = index + 1 < nodes.length && block(nodes[index + 1]) === block(node) ? sourceText(nodes[index + 1]).slice(0, 1) : ''
      const formatted = formatReadingText(source, options, { before, after })
      this.formattedNodes.set(node, { source, mode, formatted })
      if (node.data !== formatted.text) node.data = formatted.text
    }
  }

  toOriginalOffset(node: Text, displayOffset: number) {
    const formatted = this.formattedNodes.get(node)?.formatted
    return formatted ? originalTextOffset(formatted, displayOffset) : displayOffset
  }

  toDisplayOffset(node: Text, originalOffset: number) {
    const formatted = this.formattedNodes.get(node)?.formatted
    return formatted?.offsets ? displayTextOffset(formatted, originalOffset) : null
  }
}

function measureTextCharRect(range: Range, node: Text, index: number) {
  range.setStart(node, index)
  range.setEnd(node, Math.min(node.length, index + 1))
  return range.getClientRects()[0] || range.getBoundingClientRect()
}

function nearestVisibleCharIndex(text: string, index: number, low: number, high: number) {
  if (index >= low && index <= high && !/\s/.test(text[index])) return index
  for (let offset = 1; index + offset <= high || index - offset >= low; offset++) {
    if (index + offset <= high && !/\s/.test(text[index + offset])) return index + offset
    if (index - offset >= low && !/\s/.test(text[index - offset])) return index - offset
  }
  return -1
}

function findVisibleCharacterAnchor(
  pageContents: Contents,
  viewport: DOMRect,
  formatter: EpubTextFormatter,
  scrolled: boolean,
): VisibleReadingAnchor | null {
  const frameElement = pageContents.window.frameElement
  if (!frameElement) return null
  const frame = frameElement.getBoundingClientRect()
  const doc = pageContents.document
  if (!doc.body) return null
  const visLeft = Math.max(viewport.left - frame.left, 0)
  const visRight = Math.min(viewport.right - frame.left, frame.width)
  const visTop = Math.max(viewport.top - frame.top, 0)
  const visBottom = Math.min(viewport.bottom - frame.top, frame.height)
  if (visRight <= visLeft || visBottom <= visTop) return null

  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
  const range = doc.createRange()

  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    const node = current as Text
    const text = node.data
    if (!/\S/.test(text)) continue
    const parent = node.parentElement
    if (!parent) continue
    const parentRect = parent.getBoundingClientRect()
    if (parentRect.width === 0 && parentRect.height === 0) continue
    if (parentRect.right <= visLeft + 1 || parentRect.left >= visRight - 1 || parentRect.bottom <= visTop + 1 || parentRect.top >= visBottom - 1) {
      continue
    }

    range.selectNodeContents(node)
    const nodeRect = range.getBoundingClientRect()
    if (nodeRect.right <= visLeft + 1 || nodeRect.left >= visRight - 1 || nodeRect.bottom <= visTop + 1 || nodeRect.top >= visBottom - 1) {
      continue
    }

    let low = 0
    let high = text.length - 1
    let found = -1
    let foundRect: DOMRect | null = null

    while (low <= high) {
      const mid = (low + high) >> 1
      const probe = nearestVisibleCharIndex(text, mid, low, high)
      if (probe === -1) break
      const rect = measureTextCharRect(range, node, probe)
      const isAfterStart = scrolled
        ? (rect.top + rect.bottom) / 2 >= visTop
        : rect.right > visLeft + 1
      if (isAfterStart) {
        found = probe
        foundRect = rect
        high = probe - 1
      } else {
        low = probe + 1
      }
    }

    if (found === -1 || !foundRect) continue
    if (foundRect.width === 0 && foundRect.height === 0) continue
    if (foundRect.left >= visRight - 1 || foundRect.top >= visBottom - 1 || foundRect.bottom <= visTop + 1 || foundRect.right <= visLeft + 1) {
      continue
    }

    range.setStart(node, found)
    range.collapse(true)
    const cfi = pageContents.cfiFromRange(range)
    const originalOffset = formatter.toOriginalOffset(node, found)
    const normalizedCfi = originalOffset !== found ? cfi.replace(/:\d+(?=\)$)/, `:${originalOffset}`) : cfi
    const viewportOffsetY = scrolled
      ? Math.max(0, Math.min(visBottom - visTop, foundRect.top - visTop))
      : 0
    return { cfi: normalizedCfi, viewportOffsetY }
  }
  return null
}

export function findVisibleAnchor(
  host: HTMLElement | undefined,
  contentsList: Contents[],
  formatter: EpubTextFormatter,
  scrolled: boolean,
  topInset = 0,
): VisibleReadingAnchor | null {
  if (!host) return null
  const hostRect = host.getBoundingClientRect()
  const hasWindow = typeof window !== 'undefined'
    && Number.isFinite(window.innerWidth) && window.innerWidth > 0
    && Number.isFinite(window.innerHeight) && window.innerHeight > 0
  const left = hasWindow ? Math.max(hostRect.left, 0) : hostRect.left
  const right = hasWindow ? Math.min(hostRect.right, window.innerWidth) : hostRect.right
  const top = hasWindow ? Math.max(hostRect.top, topInset) : hostRect.top
  const bottom = hasWindow ? Math.min(hostRect.bottom, window.innerHeight) : hostRect.bottom
  const viewport = {
    left,
    right,
    top,
    bottom,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  } as DOMRect
  const visible = contentsList.filter(contents => {
    const element = contents.window.frameElement
    if (!element?.isConnected) return false
    const rect = element.getBoundingClientRect()
    return rect.right > viewport.left && rect.left < viewport.right
  }).sort((first, second) => first.window.frameElement!.getBoundingClientRect().left - second.window.frameElement!.getBoundingClientRect().left)
  for (const contents of visible) {
    const found = findVisibleCharacterAnchor(contents, viewport, formatter, scrolled)
    if (found) return found
  }
  return null
}

export function findVisibleCfi(
  host: HTMLElement | undefined,
  contentsList: Contents[],
  formatter: EpubTextFormatter,
  scrolled: boolean,
  fallback: string,
  topInset = 0,
) {
  return findVisibleAnchor(host, contentsList, formatter, scrolled, topInset)?.cfi || fallback
}

export function measureCfiOffsetInContents(
  contents: Contents,
  cfi: string,
  formatter: EpubTextFormatter,
): { left: number; top: number } | null {
  if (!cfi.startsWith(`epubcfi(${contents.cfiBase}!`)) return null
  try {
    const displayCfi = resolveFormattedDisplayTarget(cfi, [contents], formatter) ?? cfi
    const range = contents.range(displayCfi)
    if (!range) return null
    let rect: DOMRect | undefined
    if (range.startContainer.nodeType === Node.TEXT_NODE) {
      const text = range.startContainer as Text
      if (text.length > 0) {
        const start = Math.max(0, Math.min(range.startOffset, text.length - 1))
        range.setStart(text, start)
        range.setEnd(text, start + 1)
        rect = range.getClientRects()[0] || range.getBoundingClientRect()
      }
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        rect = text.parentElement?.getBoundingClientRect()
      }
    } else if (range.startContainer.nodeType === Node.ELEMENT_NODE) {
      const element = range.startContainer as Element
      rect = element.getClientRects()[0] || element.getBoundingClientRect()
    }
    if (!rect || (rect.width === 0 && rect.height === 0)) return null
    return {
      left: rect.left + contents.window.scrollX,
      top: rect.top + contents.window.scrollY,
    }
  } catch {
    return null
  }
}

export function measureFragmentOffsetInContents(contents: Contents, fragment: string): { left: number; top: number } | null {
  let target = contents.document.getElementById(fragment)
  if (!target) {
    try { target = contents.document.getElementById(decodeURIComponent(fragment)) }
    catch { /* Keep lookup failure as null. */ }
  }
  if (!target) return null
  const rect = target.getClientRects()[0] || target.getBoundingClientRect()
  return {
    left: rect.left + contents.window.scrollX,
    top: rect.top + contents.window.scrollY,
  }
}

export function resolveFormattedDisplayTarget(target: string, contentsList: Contents[], formatter: EpubTextFormatter) {
  const terminal = target.match(/:(\d+)(?=\)$)/)
  if (!terminal) return null
  const contents = contentsList.find(item => target.startsWith(`epubcfi(${item.cfiBase}!`))
  if (!contents) return null
  const node = contents.range(target.replace(/:\d+(?=\)$)/, ':0')).startContainer
  if (node.nodeType !== Node.TEXT_NODE) return null
  const originalOffset = Number(terminal[1])
  const displayOffset = formatter.toDisplayOffset(node as Text, originalOffset)
  if (displayOffset === null || displayOffset === originalOffset) return null
  return target.replace(/:\d+(?=\)$)/, `:${displayOffset}`)
}

export function isHeadingReachedInContents(contents: Contents, visibleCfi: string, fragment: string) {
  try {
    const range = contents.range(visibleCfi)
    let decoded = fragment
    try { decoded = decodeURIComponent(fragment) }
    catch { /* Keep raw fragment when URI decoding fails. */ }
    const heading = contents.document.getElementById(decoded)
    return Boolean(heading && range.comparePoint(heading, 0) <= 0)
  } catch {
    return false
  }
}
