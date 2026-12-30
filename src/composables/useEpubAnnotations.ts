import { ref } from 'vue'
import type { FoliateBook } from '../vendor/foliate-js/foliate-js.d.ts'
import { noteText } from '../domain/reader-notes.ts'
import { sanitizeEpubDocument } from '../infrastructure/epub-dom.ts'

export interface ReaderAnnotation {
  label: string
  text: string
  anchor: { left: number; top: number; bottom: number }
}

function findFragmentTarget(doc: Document, id: string): Element | null {
  if (!id) return null
  const byId = doc.getElementById(id)
  if (byId) return byId
  for (const el of doc.querySelectorAll('[name]')) {
    if (el.getAttribute('name') === id) return el
  }
  return null
}

export function useEpubAnnotations(onOpen: () => void) {
  const annotation = ref<ReaderAnnotation | null>(null)
  let annotationLink: HTMLAnchorElement | null = null
  let annotationToken = 0

  function clear() {
    annotation.value = null
    annotationLink = null
  }

  async function show(
    link: HTMLAnchorElement,
    doc: Document,
    sectionIndex: number,
    resolvedHref: string,
    book: FoliateBook | undefined,
  ) {
    if (annotation.value && annotationLink === link) {
      clear()
      return
    }
    onOpen()
    const frameElement = doc.defaultView?.frameElement
    if (!book || !frameElement || !resolvedHref) return
    const frame = frameElement.getBoundingClientRect()
    const rect = link.getBoundingClientRect()
    const token = ++annotationToken
    annotationLink = link
    const anchor = { left: frame.left + rect.left, top: frame.top + rect.top, bottom: frame.top + rect.bottom }
    annotation.value = { label: link.dataset.noteLabel || '', text: '', anchor }
    try {
      let note: Element | null = null
      if (resolvedHref.startsWith('#')) {
        const hash = resolvedHref.slice(1)
        let id = hash
        try { id = decodeURIComponent(hash) } catch { /* keep raw fragment */ }
        note = findFragmentTarget(doc, id)
      } else {
        const target = await book.resolveHref(resolvedHref)
        if (target && target.index >= 0) {
          const targetDoc = target.index === sectionIndex
            ? doc
            : await book.sections[target.index]?.createDocument?.()
          if (targetDoc) {
            if (targetDoc !== doc) sanitizeEpubDocument(targetDoc)
            const resolved = target.anchor?.(targetDoc)
            if (resolved && typeof resolved === 'object' && 'nodeType' in resolved) {
              note = resolved as Element
            } else if (resolvedHref.includes('#')) {
              const hash = resolvedHref.slice(resolvedHref.indexOf('#') + 1)
              let id = hash
              try { id = decodeURIComponent(hash) } catch { /* keep raw fragment */ }
              note = findFragmentTarget(targetDoc, id)
            }
          }
        }
      }
      if (token !== annotationToken || !annotation.value) return
      annotation.value = {
        label: annotation.value.label,
        anchor,
        text: (note && noteText(note, link.id)) || '原书中未找到这条注释。',
      }
    } catch {
      if (token !== annotationToken || !annotation.value) return
      annotation.value = { label: annotation.value.label, anchor, text: '这条注释暂时无法读取。' }
    }
  }

  return { annotation, clear, show }
}
