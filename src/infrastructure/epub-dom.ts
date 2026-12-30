import { EPUB_CONTENT_SECURITY_POLICY } from '../domain/epub-source.ts'
import { displayTextOffset, formatReadingText, originalTextOffset } from '../domain/reader-text.ts'
import type { FormattedReadingText } from '../domain/reader-text.ts'

const UNSAFE_ELEMENTS = 'script, iframe, object, embed, form, base, meta[http-equiv="refresh"], meta[http-equiv="Content-Security-Policy"]'
const UNSAFE_URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction'])
const UNSAFE_URL_PATTERN = /^\s*(?:javascript|vbscript):/i
const SKIPPED_TEXT_ANCESTORS = 'pre, code, kbd, samp, math, .math, .formula, .equation, .katex, .MathJax, [role="math"], svg, style, script, a, rt'
const BLOCK_ANCESTORS = 'p, li, dd, dt, td, th, blockquote, h1, h2, h3, h4, h5, h6, div, section, article, body'
const FOCUSABLE_ELEMENTS = 'a[href], area[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]'
const FONT_FACE_STYLE_ID = 'shelf-reader-font-face'
const originalTabIndexes = new WeakMap<Element, string | null>()

export function sanitizeEpubDocument(document: Document) {
  for (const element of document.querySelectorAll(UNSAFE_ELEMENTS)) element.remove()
  for (const element of document.querySelectorAll('*')) {
    for (const attribute of [...element.attributes]) {
      if (/^on/i.test(attribute.name)) {
        element.removeAttribute(attribute.name)
      } else if (UNSAFE_URL_ATTRS.has(attribute.name.toLowerCase()) && UNSAFE_URL_PATTERN.test(attribute.value)) {
        element.removeAttribute(attribute.name)
      }
    }
  }
  const ns = document.documentElement?.namespaceURI
  const createEl = (tag: string) => ns ? document.createElementNS(ns, tag) : document.createElement(tag)
  let head = document.head || document.querySelector('head')
  if (!head && document.documentElement && document.documentElement.localName !== 'svg') {
    head = createEl('head') as HTMLHeadElement
    document.documentElement.prepend(head)
  }
  if (head) {
    const policy = createEl('meta')
    policy.setAttribute('http-equiv', 'Content-Security-Policy')
    policy.setAttribute('content', EPUB_CONTENT_SECURITY_POLICY)
    head.prepend(policy)
  }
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

export function syncEpubVisibleFocusables(
  host: HTMLElement | undefined,
  docs: readonly Document[],
  paginated: boolean,
) {
  const viewport = paginated ? host?.getBoundingClientRect() : undefined
  for (const doc of docs) {
    const frame = paginated ? doc.defaultView?.frameElement?.getBoundingClientRect() : undefined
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

export function enhanceEpubTypographyDom(document: Document, prePaginated: boolean) {
  const view = document.defaultView
  for (const image of document.querySelectorAll('img')) {
    image.setAttribute('draggable', 'false')
  }
  if (!prePaginated) {
    for (const svg of document.querySelectorAll('svg[preserveAspectRatio="none"]')) {
      if (svg.querySelector('image')) svg.setAttribute('preserveAspectRatio', 'xMidYMid meet')
    }
    for (const heading of document.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
      if (view?.getComputedStyle(heading).position === 'absolute') {
        heading.classList.add('reader-flow-heading')
      }
    }
  }
  for (const paragraph of document.querySelectorAll('p')) {
    const initial = paragraph.firstElementChild
    if (initial?.matches('span, b, strong, em') && (initial.textContent?.trim().length ?? 0) <= 3) {
      const style = view?.getComputedStyle(initial)
      const paragraphSize = view ? parseFloat(view.getComputedStyle(paragraph).fontSize) : 16
      if (/drop.?caps?|initial/i.test(initial.className) || (style && style.float !== 'none' && parseFloat(style.fontSize) > paragraphSize * 1.4)) {
        initial.classList.add('reader-initial')
      }
    }
    const align = view?.getComputedStyle(paragraph).textAlign || ''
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

  format(document: Document, options: { punctuation: boolean; spacing: boolean }) {
    if (!document.body) return
    const mode = `${options.punctuation}:${options.spacing}`
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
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
