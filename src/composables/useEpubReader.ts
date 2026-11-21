import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { Ref } from 'vue'
import type Book from 'epubjs/types/book'
import type Contents from 'epubjs/types/contents'
import type { NavItem } from 'epubjs/types/navigation'
import type Rendition from 'epubjs/types/rendition'
import type { PrivateBook } from '../domain/ebook-file.ts'
import {
  buildEpubTypographyStyles,
  flattenEpubToc,
  normalizeEpubNavigation,
  openLocalEpub,
  resolveActiveChapterHref,
} from '../domain/epub-source.ts'
import { buildEpubThemeStyles, readerThemes } from '../domain/reader-appearance.ts'
import type { ReaderTheme } from '../domain/reader-appearance.ts'
import { isSystemReaderFont, readerFontFamily, readerTypographyWeight } from '../domain/reader-fonts.ts'
import type { ReaderFontKey } from '../domain/reader-fonts.ts'
import { formatEpubPageRange, safeChapterProgress } from '../domain/reader-layout.ts'
import { noteTarget, noteText, prepareNoteReferences } from '../domain/reader-notes.ts'
import type { ReaderPreferences } from '../domain/reader-preferences.ts'
import {
  enhanceEpubTypographyDom,
  EpubTextFormatter,
  findVisibleCfi,
  isHeadingReachedInContents,
  resolveFormattedDisplayTarget,
  sanitizeEpubDocument,
} from '../infrastructure/epub-dom.ts'
import { loadedReaderFont, loadReaderFont } from '../infrastructure/reader-font-loader.ts'
import { readStorage, storageKeys, writeStorage } from '../storage/browser-storage.ts'

export interface ReaderAnnotation {
  label: string
  text: string
  anchor: { left: number; top: number; bottom: number }
}

interface ReaderLocation {
  start: { cfi: string; index: number; displayed: { page: number; total: number } }
  end: { cfi: string; index: number; displayed: { page: number; total: number } }
  atStart: boolean
  atEnd: boolean
}

interface UseEpubReaderOptions {
  file: Ref<PrivateBook | null>
  host: Ref<HTMLElement | undefined>
  preferences: Ref<ReaderPreferences>
  readerTheme: Ref<ReaderTheme>
  doublePage: Ref<boolean>
  onActivity: () => void
  onKeydown: (event: KeyboardEvent) => void
  onWheel: (event: WheelEvent) => void
  onDismissPanels: () => void
  onAnnotationOpen: () => void
  onLayoutSettled: () => void
}

export function useEpubReader({
  file,
  host,
  preferences,
  readerTheme,
  doublePage,
  onActivity,
  onKeydown,
  onWheel,
  onDismissPanels,
  onAnnotationOpen,
  onLayoutSettled,
}: UseEpubReaderOptions) {
  const loading = ref(false)
  const ready = ref(false)
  const error = ref('')
  const reflowing = ref(false)
  const turning = ref(false)
  const atStart = ref(true)
  const atEnd = ref(false)
  const toc = ref<NavItem[]>([])
  const currentSection = ref('')
  const visibleCfi = ref('')
  const position = ref('')
  const chapterProgress = ref(0)
  const annotation = ref<ReaderAnnotation | null>(null)

  let book: Book | undefined
  let rendition: Rendition | undefined
  let formatter = new EpubTextFormatter()
  let annotationLink: HTMLAnchorElement | null = null
  let annotationToken = 0
  let pageTouch: { x: number; y: number } | null = null
  let layoutTimer: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let updatingLayout = false
  let pendingLayout = false
  let anchor = ''
  let lastLocation: ReaderLocation | undefined

  function activeContents() {
    return (rendition?.getContents() || []) as unknown as Contents[]
  }

  const flatToc = computed(() => flattenEpubToc(toc.value))
  const currentChapter = computed(() => {
    const contents = activeContents().find(item => visibleCfi.value.startsWith(`epubcfi(${item.cfiBase}!`))
    return resolveActiveChapterHref(
      flatToc.value,
      currentSection.value,
      href => book?.spine.get(href)?.index,
      contents && visibleCfi.value
        ? fragment => isHeadingReachedInContents(contents, visibleCfi.value, fragment)
        : undefined,
    )
  })

  watch(annotation, (value, previous) => {
    if (!value && previous) {
      annotationLink = null
      annotationToken++
    }
  })

  async function ensureReaderFont(fontKey: ReaderFontKey) {
    if (isSystemReaderFont(fontKey)) return null
    const cached = loadedReaderFont(fontKey)
    if (cached) return cached
    try {
      const loaded = await loadReaderFont(fontKey)
      if (loaded) return loaded
    } catch { /* Fall back to system serif when optional font cannot be loaded. */ }
    if (preferences.value.font === fontKey) preferences.value.font = 'systemSerif'
    return null
  }

  function applyTypography() {
    if (!rendition) return
    const { fontSize, lineHeight, font, fontWeight, indent } = preferences.value
    const face = loadedReaderFont(font)
    const family = readerFontFamily(font)
    const { weight } = readerTypographyWeight(font, fontWeight)
    rendition.themes.default(buildEpubTypographyStyles({
      font,
      fontSize,
      lineHeight,
      fontWeight,
      indent,
      face,
    }))
    rendition.themes.override('font-family', family, true)
    rendition.themes.override('font-size', `${fontSize}px`, true)
    rendition.themes.override('font-weight', `${weight}`, true)
    for (const contents of activeContents()) formatter.format(contents, preferences.value)
  }

  async function displayAt(target?: string) {
    await rendition?.display(target)
    if (!target) return
    const adjusted = resolveFormattedDisplayTarget(target, activeContents(), formatter)
    if (adjusted) await rendition?.display(adjusted)
  }

  function saveLocation(location: ReaderLocation) {
    if (!file.value || file.value.format !== 'epub') return
    const lineHeightPx = preferences.value.fontSize * preferences.value.lineHeight
    anchor = findVisibleCfi(host.value, activeContents(), lineHeightPx, formatter, location.start.cfi)
    writeStorage(storageKeys.epubPosition(file.value.id), anchor)
  }

  function scheduleLayout() {
    if (!rendition || !ready.value) return
    reflowing.value = true
    pendingLayout = true
    clearTimeout(layoutTimer)
    layoutTimer = setTimeout(() => { void updateLayout() }, 100)
  }

  async function updateLayout() {
    if (updatingLayout) return
    updatingLayout = true
    pendingLayout = false
    const current = generation
    const target = anchor
    try {
      await nextTick()
      if (current !== generation || !rendition || !host.value) return
      const face = await ensureReaderFont(preferences.value.font)
      if (current !== generation || !rendition || !host.value) return
      applyTypography()
      await Promise.all(activeContents().map(async contents => {
        if (face) await contents.document.fonts.load(`${preferences.value.fontSize}px "${face.family}"`).catch(() => {})
        await contents.document.fonts.ready
      }))
      if (current !== generation || !rendition || !host.value) return
      if (rendition.settings.flow !== preferences.value.flow) rendition.flow(preferences.value.flow)
      const spread = doublePage.value ? 'auto' : 'none'
      if (rendition.settings.spread !== spread) rendition.spread(spread, 1)
      rendition.resize(host.value.clientWidth, host.value.clientHeight)
      await displayAt(target || undefined)
    } catch {
      if (current === generation) error.value = '排版未能完成，请重新打开这本书。'
    } finally {
      updatingLayout = false
      if (current === generation) {
        if (pendingLayout) scheduleLayout()
        else {
          reflowing.value = false
          if (lastLocation) saveLocation(lastLocation)
          onLayoutSettled()
        }
      }
    }
  }

  async function showAnnotation(link: HTMLAnchorElement, contents: Contents) {
    if (annotation.value && annotationLink === link) {
      annotation.value = null
      return
    }
    onAnnotationOpen()
    const currentBook = book
    const frameElement = contents.window.frameElement
    const href = link.getAttribute('href')
    if (!currentBook || !frameElement || !href) return
    const target = noteTarget(href, currentBook.spine.get(contents.sectionIndex).href)
    if (!target) return
    const frame = frameElement.getBoundingClientRect()
    const rect = link.getBoundingClientRect()
    const token = ++annotationToken
    annotationLink = link
    const anchor = { left: frame.left + rect.left, top: frame.top + rect.top, bottom: frame.top + rect.bottom }
    annotation.value = {
      label: link.dataset.noteLabel || '',
      text: '',
      anchor,
    }
    try {
      const section = currentBook.spine.get(target.path)
      let note: Element | null = null
      if (section?.index === contents.sectionIndex) {
        note = contents.document.getElementById(target.id)
      } else if (section) {
        await section.load(currentBook.load.bind(currentBook))
        note = section.document.getElementById(target.id)
      }
      if (token !== annotationToken || !annotation.value) return
      annotation.value = {
        label: annotation.value.label,
        anchor,
        text: (note && noteText(note, link.id)) || '原书中未找到这条注释。',
      }
    } catch {
      if (token !== annotationToken || !annotation.value) return
      annotation.value = {
        label: annotation.value.label,
        anchor,
        text: '这条注释暂时无法读取。',
      }
    }
  }

  async function prepareContents(contents: Contents) {
    contents.document.addEventListener('pointerdown', event => {
      if (!(event.target as Element | null)?.closest?.('a.reader-noteref')) onDismissPanels()
    })
    if (book) prepareNoteReferences(contents.document, book.spine.get(contents.sectionIndex).href)
    contents.document.addEventListener('click', event => {
      const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>('a.reader-noteref')
      if (!link) return
      event.preventDefault()
      event.stopImmediatePropagation()
      void showAnnotation(link, contents)
    }, true)
    enhanceEpubTypographyDom(contents, book?.packaging.metadata.layout === 'pre-paginated')
    contents.document.addEventListener('keydown', onKeydown)
    contents.document.addEventListener('wheel', onWheel, { passive: false })
    contents.document.addEventListener('scroll', () => { annotation.value = null }, { passive: true, capture: true })
    for (const eventName of ['pointerdown', 'keydown', 'scroll']) {
      contents.document.addEventListener(eventName, onActivity, { passive: true, capture: true })
    }
    contents.document.addEventListener('touchstart', event => {
      const touch = event.touches[0]
      pageTouch = event.touches.length === 1 ? { x: touch.clientX, y: touch.clientY } : null
    }, { passive: true })
    contents.document.addEventListener('touchend', event => {
      const start = pageTouch
      pageTouch = null
      if (!start || preferences.value.flow !== 'paginated' || contents.window.getSelection()?.toString()) return
      const touch = event.changedTouches[0]
      const dx = touch.clientX - start.x
      const dy = touch.clientY - start.y
      if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.3) {
        event.preventDefault()
        void turn(dx < 0 ? 'next' : 'prev')
      }
    }, { passive: false })
    formatter.format(contents, preferences.value)
    const face = loadedReaderFont(preferences.value.font)
    if (face) await contents.document.fonts.load(`${preferences.value.fontSize}px "${face.family}"`).catch(() => {})
  }

  function dispose() {
    annotation.value = null
    generation++
    onLayoutSettled()
    clearTimeout(layoutTimer)
    rendition?.destroy()
    book?.destroy()
    rendition = undefined
    book = undefined
    formatter = new EpubTextFormatter()
    anchor = ''
    lastLocation = undefined
    reflowing.value = false
    pendingLayout = false
    turning.value = false
    ready.value = false
    loading.value = false
    error.value = ''
    toc.value = []
    currentSection.value = ''
    visibleCfi.value = ''
    position.value = ''
    chapterProgress.value = 0
    atStart.value = true
    atEnd.value = false
  }

  watch(
    () => [
      preferences.value.fontSize,
      preferences.value.lineHeight,
      preferences.value.font,
      preferences.value.fontWeight,
      preferences.value.indent,
      preferences.value.margin,
      preferences.value.flow,
      preferences.value.punctuation,
      preferences.value.spacing,
      doublePage.value,
    ],
    scheduleLayout,
  )

  watch(readerTheme, value => {
    rendition?.themes.select(value)
  })

  watch(file, async currentFile => {
    dispose()
    if (!currentFile || currentFile.format !== 'epub') return
    const current = generation
    loading.value = true
    error.value = ''
    try {
      await nextTick()
      const [{ default: ePub }] = await Promise.all([
        import('epubjs'),
        ensureReaderFont(preferences.value.font),
      ])
      if (current !== generation || !host.value) return
      book = ePub({ replacements: 'blobUrl' })
      book.spine.hooks.content.register(sanitizeEpubDocument)
      await openLocalEpub(book, currentFile.blob)
      if (current !== generation || !host.value) return
      rendition = book.renderTo(host.value, {
        width: '100%',
        height: '100%',
        spread: doublePage.value ? 'auto' : 'none',
        minSpreadWidth: 1,
        flow: preferences.value.flow,
        allowScriptedContent: false,
      })
      rendition.hooks.content.register(prepareContents)
      for (const name of Object.keys(readerThemes) as ReaderTheme[]) {
        rendition.themes.register(name, buildEpubThemeStyles(name))
      }
      rendition.themes.select(readerTheme.value)
      applyTypography()
      rendition.on('relocated', (location: ReaderLocation) => {
        lastLocation = location
        const { start, end } = location
        visibleCfi.value = start.cfi
        currentSection.value = book?.spine.get(start.index)?.href || ''
        chapterProgress.value = safeChapterProgress(end.displayed.page, start.displayed.total)
        position.value = formatEpubPageRange(start.displayed.page, end.displayed.page, end.index === start.index, doublePage.value)
        atStart.value = location.atStart
        atEnd.value = location.atEnd
        if (ready.value && !reflowing.value) saveLocation(location)
      })
      const saved = readStorage(storageKeys.epubPosition(currentFile.id))
      try { await displayAt(saved || undefined) }
      catch { await rendition.display() }
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      if (current !== generation) return
      toc.value = normalizeEpubNavigation(
        (await book.loaded.navigation).toc,
        book.path.resolve('.'),
        href => Boolean(book?.spine.get(href)),
      )
      ready.value = true
      if (lastLocation) saveLocation(lastLocation)
    } catch (cause) {
      if (current === generation) {
        error.value = `无法打开：${cause instanceof Error ? cause.message : '格式解析失败'}。可返回书架下载原文件。`
      }
    } finally {
      if (current === generation) loading.value = false
    }
  }, { immediate: true })

  async function navigate(href: string) {
    error.value = ''
    try {
      await rendition?.display(href)
      return true
    } catch {
      error.value = '这一章无法打开，请尝试其他章节。'
      return false
    }
  }

  async function turn(direction: 'next' | 'prev') {
    annotation.value = null
    if (!ready.value || turning.value || reflowing.value || (direction === 'next' ? atEnd.value : atStart.value)) return
    error.value = ''
    turning.value = true
    try {
      await rendition?.[direction]()
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        host.value?.animate([
          { opacity: .65, transform: `translateX(${direction === 'next' ? 6 : -6}px)` },
          { opacity: 1, transform: 'translateX(0)' },
        ], { duration: 190, easing: 'cubic-bezier(.2,.8,.2,1)' })
      }
    } catch {
      error.value = '无法翻页，请通过目录选择章节。'
    } finally {
      turning.value = false
    }
  }

  function clearAnnotation() {
    annotation.value = null
  }

  onBeforeUnmount(dispose)

  return {
    loading,
    ready,
    error,
    reflowing,
    turning,
    atStart,
    atEnd,
    position,
    chapterProgress,
    flatToc,
    currentChapter,
    annotation,
    navigate,
    turn,
    scheduleLayout,
    clearAnnotation,
    dispose,
  }
}
