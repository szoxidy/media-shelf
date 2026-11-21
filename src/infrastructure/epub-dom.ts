import type Contents from 'epubjs/types/contents'
import { EPUB_CONTENT_SECURITY_POLICY } from '../domain/epub-source.ts'
import { displayTextOffset, formatReadingText, originalTextOffset } from '../domain/reader-text.ts'
import type { FormattedReadingText } from '../domain/reader-text.ts'

const UNSAFE_ELEMENTS = 'script, iframe, object, embed, form, base, meta[http-equiv="refresh"]'
const SKIPPED_TEXT_ANCESTORS = 'pre, code, kbd, samp, math, .math, .formula, .equation, .katex, .MathJax, [role="math"], svg, style, script, a, rt'
const BLOCK_ANCESTORS = 'p, li, dd, dt, td, th, blockquote, h1, h2, h3, h4, h5, h6, div, section, article, body'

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
  if (!prePaginated) {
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
    if ((paragraph.textContent?.trim().length ?? 0) > 35 && !['center', 'right', 'end'].includes(align) && !paragraph.closest('blockquote, figure, table')) {
      paragraph.classList.add('reader-paragraph')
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
      nodes.push(current as Text)
    }
    const block = (node?: Text) => node?.parentElement?.closest(BLOCK_ANCESTORS)
    const sourceText = (node: Text) => this.formattedNodes.get(node)?.source ?? node.data
    for (const [index, node] of nodes.entries()) {
      if (node.parentElement?.closest(SKIPPED_TEXT_ANCESTORS)) continue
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

function findVisibleCharacterCfi(pageContents: Contents, viewport: DOMRect, lineHeightPx: number, formatter: EpubTextFormatter) {
  const frameElement = pageContents.window.frameElement
  if (!frameElement) return ''
  const frame = frameElement.getBoundingClientRect()
  const doc = pageContents.document
  const left = Math.max(viewport.left - frame.left, 0)
  const top = Math.max(viewport.top - frame.top, 0)
  const x = left + (parseFloat(pageContents.window.getComputedStyle(doc.body).paddingLeft) || 0) + 6
  for (let y = top + lineHeightPx / 2; y < viewport.bottom - frame.top; y += lineHeightPx) {
    const caret = doc.caretPositionFromPoint?.(x, y)
    const range = doc.createRange()
    if (caret) range.setStart(caret.offsetNode, caret.offset)
    else {
      const legacy = doc.caretRangeFromPoint?.(x, y)
      if (!legacy) continue
      range.setStart(legacy.startContainer, legacy.startOffset)
    }
    if (range.startContainer.nodeType !== Node.TEXT_NODE || !range.startContainer.textContent?.trim()) continue
    range.collapse(true)
    const rect = range.getBoundingClientRect()
    if (rect.top + frame.top < viewport.top || rect.bottom + frame.top > viewport.bottom) continue
    const cfi = pageContents.cfiFromRange(range)
    const originalOffset = formatter.toOriginalOffset(range.startContainer as Text, range.startOffset)
    return originalOffset !== range.startOffset ? cfi.replace(/:\d+(?=\)$)/, `:${originalOffset}`) : cfi
  }
  return ''
}

export function findVisibleCfi(
  host: HTMLElement | undefined,
  contentsList: Contents[],
  lineHeightPx: number,
  formatter: EpubTextFormatter,
  fallback: string,
) {
  if (!host) return fallback
  const viewport = host.getBoundingClientRect()
  const visible = contentsList.filter(contents => {
    const element = contents.window.frameElement
    if (!element?.isConnected) return false
    const rect = element.getBoundingClientRect()
    return rect.right > viewport.left && rect.left < viewport.right
  }).sort((first, second) => first.window.frameElement!.getBoundingClientRect().left - second.window.frameElement!.getBoundingClientRect().left)
  for (const contents of visible) {
    const found = findVisibleCharacterCfi(contents, viewport, lineHeightPx, formatter)
    if (found) return found
  }
  return fallback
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
