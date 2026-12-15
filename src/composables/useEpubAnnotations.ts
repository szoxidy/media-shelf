import { ref } from 'vue'
import type Book from 'epubjs/types/book'
import type Contents from 'epubjs/types/contents'
import type Section from 'epubjs/types/section'
import { resolveEpubSectionHref } from '../domain/epub-source.ts'
import { noteTarget, noteText } from '../domain/reader-notes.ts'
import { sanitizeEpubDocument } from '../infrastructure/epub-dom.ts'

export interface ReaderAnnotation {
  label: string
  text: string
  anchor: { left: number; top: number; bottom: number }
}

export async function loadEpubNoteDocument(book: Book, section: Section) {
  if (!book.archived) throw new Error('EPUB 注释只能从本地归档读取。')
  const document = await book.load(section.url) as Document
  sanitizeEpubDocument(document)
  return document
}

export function useEpubAnnotations(onOpen: () => void) {
  const annotation = ref<ReaderAnnotation | null>(null)
  let annotationLink: HTMLAnchorElement | null = null
  let annotationToken = 0

  function clear() {
    annotation.value = null
    annotationLink = null
  }

  async function show(link: HTMLAnchorElement, contents: Contents, book: Book | undefined) {
    if (annotation.value && annotationLink === link) {
      clear()
      return
    }
    onOpen()
    const frameElement = contents.window.frameElement
    const href = link.getAttribute('href')
    if (!book || !frameElement || !href) return
    const chapter = book.spine.get(contents.sectionIndex)?.href
    if (!chapter) return
    const target = noteTarget(href, chapter)
    if (!target) return
    const frame = frameElement.getBoundingClientRect()
    const rect = link.getBoundingClientRect()
    const token = ++annotationToken
    annotationLink = link
    const anchor = { left: frame.left + rect.left, top: frame.top + rect.top, bottom: frame.top + rect.bottom }
    annotation.value = { label: link.dataset.noteLabel || '', text: '', anchor }
    try {
      const sectionHref = resolveEpubSectionHref(target.path, book.path.resolve('.'), href => Boolean(book.spine.get(href)))
      const section = sectionHref ? book.spine.get(sectionHref) : null
      let note: Element | null = null
      if (section?.index === contents.sectionIndex) note = contents.document.getElementById(target.id)
      else if (section) {
        const document = await loadEpubNoteDocument(book, section)
        note = document.getElementById(target.id)
      }
      if (token !== annotationToken || !annotation.value) return
      annotation.value = { label: annotation.value.label, anchor, text: (note && noteText(note, link.id)) || '原书中未找到这条注释。' }
    } catch {
      if (token !== annotationToken || !annotation.value) return
      annotation.value = { label: annotation.value.label, anchor, text: '这条注释暂时无法读取。' }
    }
  }

  return { annotation, clear, show }
}
