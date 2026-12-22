import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { Ref } from 'vue'
import type Book from 'epubjs/types/book'
import type Contents from 'epubjs/types/contents'
import type { NavItem } from 'epubjs/types/navigation'
import type Rendition from 'epubjs/types/rendition'
import type { RenditionOptions } from 'epubjs/types/rendition'
import type { PrivateBook } from '../domain/ebook-file.ts'
import {
  buildEpubTypographyStyles,
  flattenEpubToc,
  normalizeEpubNavigation,
  openLocalEpub,
  resolveActiveChapterHref,
  resolveEpubLinkTarget,
  serializeEpubCssRules,
} from '../domain/epub-source.ts'
import { buildEpubThemeStyles, readerThemes } from '../domain/reader-appearance.ts'
import type { ReaderTheme } from '../domain/reader-appearance.ts'
import { isSystemReaderFont, readerFontFamily, readerTypographyWeight } from '../domain/reader-fonts.ts'
import type { ReaderFontKey } from '../domain/reader-fonts.ts'
import { effectiveReaderMargin, epubColumnGap, formatEpubPageRange, safeChapterProgress } from '../domain/reader-layout.ts'
import { prepareNoteReferences } from '../domain/reader-notes.ts'
import type { ReaderPreferences } from '../domain/reader-preferences.ts'
import { useEpubAnnotations } from './useEpubAnnotations.ts'
import {
  alignEpubPaginatedScrollOffset,
  enhanceEpubTypographyDom,
  EpubTextFormatter,
  findVisibleAnchor,
  findVisibleCfi,
  isHeadingReachedInContents,
  measureCfiOffsetInContents,
  measureFragmentOffsetInContents,
  sanitizeEpubDocument,
  createEpubContainerBinding,
  canSnapEpubOffset,
  resolveEpubHorizontalScrollOffset,
  syncEpubFontFace,
  syncEpubTypographyStyle,
  syncEpubVisibleFocusables,
} from '../infrastructure/epub-dom.ts'
import type { VisibleReadingAnchor } from '../infrastructure/epub-dom.ts'
import { loadedReaderFont, loadReaderFont } from '../infrastructure/reader-font-loader.ts'
import { readStorage, storageKeys, writeStorage } from '../storage/browser-storage.ts'

export type { ReaderAnnotation } from './useEpubAnnotations.ts'

interface ReaderLocation {
  start: { cfi: string; index: number; displayed: { page: number; total: number } }
  end: { cfi: string; index: number; displayed: { page: number; total: number } }
  atStart: boolean
  atEnd: boolean
}

interface EpubInternalView {
  contents?: Contents
  expand: () => void
}

interface EpubInternalManager {
  container?: HTMLElement
  settings: { gap?: number; direction?: string; axis?: string }
  writingMode?: string
  layout?: { delta: number; name?: string }
  views?: { forEach: (callback: (view: EpubInternalView) => void) => void }
  updateLayout: () => void
  scrollTo: (x: number, y: number, silent?: boolean) => void
}

interface EpubRenditionInternal extends Omit<Rendition, 'currentLocation'> {
  manager?: EpubInternalManager
  // epub.js 0.3.93 的默认 manager 同步返回包含 start / end 的位置。
  currentLocation: () => ReaderLocation | undefined
  reportLocation: () => Promise<void>
  resize: (width?: number, height?: number, epubcfi?: string) => void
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
  const annotations = useEpubAnnotations(onAnnotationOpen)
  const { annotation } = annotations

  let book: Book | undefined
  let rendition: EpubRenditionInternal | undefined
  let formatter = new EpubTextFormatter()
  let pageTouch: { x: number; y: number } | null = null
  let typographyFrame = 0
  let structuralTimer: ReturnType<typeof setTimeout> | undefined
  let anchorSettleTimer: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let positionVersion = 0
  let anchor = ''
  let lockedAnchor: VisibleReadingAnchor | null = null
  let lastRenderedWidth = 0
  let lastRenderedHeight = 0
  let lastLocation: ReaderLocation | undefined

  function beginPositionOperation() {
    const version = ++positionVersion
    const currentFile = file.value
    return () => positionVersion === version && file.value === currentFile
  }

  function activeContents() {
    return (rendition?.getContents() || []) as unknown as Contents[]
  }

  function currentViewportWidth() {
    return host.value?.clientWidth || lastRenderedWidth || 800
  }

  function currentEffectiveMargin() {
    return effectiveReaderMargin(preferences.value.margin, currentViewportWidth(), doublePage.value)
  }

  function currentColumnGap() {
    return epubColumnGap(preferences.value.margin, currentViewportWidth(), doublePage.value)
  }

  function isScrolledFlow() {
    return preferences.value.flow === 'scrolled-doc'
  }

  function expandActiveViews() {
    rendition?.manager?.views?.forEach(view => {
      if (view.contents) view.expand()
    })
  }

  function captureVisibleAnchor(): VisibleReadingAnchor | null {
    if (canSnapEpubOffset(rendition?.manager)) {
      const found = findVisibleAnchor(host.value, activeContents(), formatter, isScrolledFlow())
      if (found) return found
    }
    const fallbackCfi = anchor || lastLocation?.start.cfi || ''
    return fallbackCfi ? { cfi: fallbackCfi, viewportOffsetY: 0 } : null
  }

  function clearLockedAnchor() {
    clearTimeout(anchorSettleTimer)
    anchorSettleTimer = undefined
    lockedAnchor = null
  }

  function scheduleAnchorSettle(isCurrent: () => boolean) {
    clearTimeout(anchorSettleTimer)
    anchorSettleTimer = setTimeout(() => {
      if (!isCurrent()) return
      anchorSettleTimer = undefined
      const settled = lockedAnchor
      lockedAnchor = null
      if (settled && file.value?.format === 'epub') {
        anchor = settled.cfi
        writeStorage(storageKeys.epubPosition(file.value.id), anchor)
      } else if (lastLocation && !reflowing.value) {
        saveLocation(lastLocation)
      }
    }, 350)
  }

  function snapManagerToOffset(offset: { left: number; top: number }, viewportOffsetY = 0) {
    const manager = rendition?.manager
    const container = manager?.container
    if (!manager || !container) return false
    if (!canSnapEpubOffset(manager)) return false
    if (manager.settings.axis === 'vertical') {
      const maxTop = Math.max(0, container.scrollHeight - container.clientHeight)
      manager.scrollTo(0, Math.max(0, Math.min(maxTop, Math.round(offset.top - viewportOffsetY))), true)
      return true
    }
    const delta = manager.layout?.delta || container.clientWidth
    const nextLeft = resolveEpubHorizontalScrollOffset(offset.left, delta, container, !isScrolledFlow())
    if (nextLeft === null) return false
    manager.scrollTo(nextLeft, 0, true)
    return true
  }

  function snapManagerToAnchor(target: VisibleReadingAnchor) {
    for (const contents of activeContents()) {
      const offset = measureCfiOffsetInContents(contents, target.cfi, formatter)
      if (offset) return snapManagerToOffset(offset, target.viewportOffsetY)
    }
    return false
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

  async function ensureReaderFont(fontKey: ReaderFontKey, isCurrent: () => boolean) {
    if (isSystemReaderFont(fontKey)) return null
    const cached = loadedReaderFont(fontKey)
    if (cached) return cached
    try {
      const loaded = await loadReaderFont(fontKey)
      if (loaded) return loaded
    } catch { /* Fall back to system serif when optional font cannot be loaded. */ }
    if (isCurrent() && preferences.value.font === fontKey) preferences.value.font = 'systemSerif'
    return null
  }

  function currentTypographyCss() {
    const { fontSize, lineHeight, font, fontWeight, indent, flow } = preferences.value
    return serializeEpubCssRules(buildEpubTypographyStyles({
      font,
      fontSize,
      lineHeight,
      fontWeight,
      indent,
      flow,
      margin: currentEffectiveMargin(),
    }))
  }

  function applyTypography() {
    if (!rendition) return
    const { fontSize, font, fontWeight } = preferences.value
    const family = readerFontFamily(font)
    const { weight } = readerTypographyWeight(font, fontWeight)
    const css = currentTypographyCss()
    rendition.themes.override('font-family', family, true)
    rendition.themes.override('font-size', `${fontSize}px`, true)
    rendition.themes.override('font-weight', `${weight}`, true)
    for (const contents of activeContents()) {
      syncEpubTypographyStyle(contents.document, css)
      formatter.format(contents, preferences.value)
    }
  }

  function syncActiveFontFaces(fontKey: ReaderFontKey, face?: { family: string; source: string; weight: string }) {
    for (const contents of activeContents()) {
      syncEpubFontFace(contents.document, fontKey, face)
    }
  }

  function saveLocation(location: ReaderLocation) {
    if (!file.value || file.value.format !== 'epub') return
    anchor = canSnapEpubOffset(rendition?.manager)
      ? findVisibleCfi(host.value, activeContents(), formatter, isScrolledFlow(), location.start.cfi)
      : location.start.cfi
    writeStorage(storageKeys.epubPosition(file.value.id), anchor)
  }

  function syncVisibleFocusables(contentsList = activeContents()) {
    syncEpubVisibleFocusables(host.value, contentsList, !isScrolledFlow())
  }

  function guardPaginatedContainerScroll() {
    if (reflowing.value || isScrolledFlow()) return
    const manager = rendition?.manager
    const container = manager?.container
    if (!manager || !container || !canSnapEpubOffset(manager) || manager.settings.axis === 'vertical') return
    const delta = manager.layout?.delta || container.clientWidth
    const aligned = alignEpubPaginatedScrollOffset(container.scrollLeft, delta, container)
    if (aligned === null) return
    manager.scrollTo(aligned, 0, true)
    syncVisibleFocusables()
  }

  function updateLocation(location: ReaderLocation) {
    lastLocation = location
    const { start, end } = location
    visibleCfi.value = start.cfi
    currentSection.value = book?.spine.get(start.index)?.href || ''
    chapterProgress.value = safeChapterProgress(end.displayed.page, start.displayed.total)
    position.value = formatEpubPageRange(start.displayed.page, end.displayed.page, end.index === start.index, doublePage.value)
    atStart.value = location.atStart
    atEnd.value = location.atEnd
    syncVisibleFocusables()
  }

  function applyInPlaceTypography(isCurrent: () => boolean) {
    if (!isCurrent() || !rendition) return
    typographyFrame = 0
    applyTypography()
    const manager = rendition.manager
    if (manager) {
      const gap = currentColumnGap()
      if (!isScrolledFlow() && manager.settings.gap !== gap) {
        manager.settings.gap = gap
        manager.updateLayout()
      } else {
        expandActiveViews()
      }
      if (lockedAnchor) snapManagerToAnchor(lockedAnchor)
    }
    void rendition.reportLocation()
    scheduleAnchorSettle(isCurrent)
  }

  function scheduleTypographyUpdate() {
    if (!rendition || !ready.value) return
    if (turning.value || reflowing.value) {
      scheduleLayout()
      return
    }
    lockedAnchor ??= captureVisibleAnchor()
    cancelAnimationFrame(typographyFrame)
    const isCurrent = beginPositionOperation()
    typographyFrame = requestAnimationFrame(() => applyInPlaceTypography(isCurrent))
  }

  const containerBinding = createEpubContainerBinding(clearLockedAnchor, guardPaginatedContainerScroll)

  function scheduleLayout() {
    if (!rendition || !ready.value) {
      onLayoutSettled()
      return
    }
    reflowing.value = true
    // 导航完成后再从落点取锚点，期间只合并最新的排版设置。
    if (turning.value) return
    lockedAnchor ??= captureVisibleAnchor()
    cancelAnimationFrame(typographyFrame)
    typographyFrame = 0
    clearTimeout(anchorSettleTimer)
    clearTimeout(structuralTimer)
    const isCurrent = beginPositionOperation()
    structuralTimer = setTimeout(() => { void updateLayout(isCurrent) }, 60)
  }

  async function updateLayout(isCurrent: () => boolean) {
    if (!isCurrent() || !rendition) return
    const active = rendition
    const savedAnchor = lockedAnchor
    const target = savedAnchor?.cfi || anchor
    try {
      const face = await ensureReaderFont(preferences.value.font, isCurrent)
      if (!isCurrent()) return
      syncActiveFontFaces(preferences.value.font, face ?? undefined)
      applyTypography()
      await Promise.all(activeContents().map(async contents => {
        if (face) await contents.document.fonts.load(`${preferences.value.fontSize}px "${face.family}"`).catch(() => {})
        await contents.document.fonts.ready
      }))
      if (!isCurrent()) return
      await active.q.enqueue(() => {})
      if (!isCurrent() || !host.value) return
      const hostWidth = host.value.clientWidth
      const hostHeight = host.value.clientHeight
      const flowChanged = active.settings.flow !== preferences.value.flow
      const spread = doublePage.value ? 'auto' : 'none'
      const spreadChanged = active.settings.spread !== spread
      const sizeChanged = hostWidth !== lastRenderedWidth || hostHeight !== lastRenderedHeight
      const manager = active.manager
      if (manager) manager.settings.gap = currentColumnGap()

      if (flowChanged) {
        active.flow(preferences.value.flow)
        containerBinding.bind(active.manager?.container)
        if (preferences.value.flow === 'paginated') active.spread(spread, 1)
        if (sizeChanged && hostWidth > 0 && hostHeight > 0) {
          active.resize(hostWidth, hostHeight, target || undefined)
        }
        await active.q.enqueue(() => {})
      } else if (sizeChanged && hostWidth > 0 && hostHeight > 0) {
        if (spreadChanged) active.spread(spread, 1)
        active.resize(hostWidth, hostHeight, target || undefined)
        await active.q.enqueue(() => {})
      } else if (spreadChanged) {
        active.spread(spread, 1)
        expandActiveViews()
      } else {
        if (manager && !isScrolledFlow()) manager.updateLayout()
        else expandActiveViews()
      }

      if (!isCurrent()) return
      lastRenderedWidth = hostWidth
      lastRenderedHeight = hostHeight

      const snapTarget: VisibleReadingAnchor | null = target
        ? { cfi: target, viewportOffsetY: flowChanged ? 0 : (savedAnchor?.viewportOffsetY || 0) }
        : null
      if (snapTarget) {
        expandActiveViews()
        if (!snapManagerToAnchor(snapTarget)) {
          await active.display(snapTarget.cfi)
          if (!isCurrent()) return
          expandActiveViews()
          snapManagerToAnchor(snapTarget)
        }
      }
      await active.reportLocation()
      if (!isCurrent()) return
      if (savedAnchor && file.value?.format === 'epub') {
        anchor = savedAnchor.cfi
        writeStorage(storageKeys.epubPosition(file.value.id), anchor)
      } else if (lastLocation) {
        saveLocation(lastLocation)
      }
    } catch {
      if (isCurrent()) error.value = '排版未能完成，请重新打开这本书。'
    } finally {
      if (isCurrent()) {
        reflowing.value = false
        clearLockedAnchor()
        onLayoutSettled()
      }
    }
  }

  async function prepareContents(contents: Contents) {
    const face = loadedReaderFont(preferences.value.font)
    syncEpubFontFace(contents.document, preferences.value.font, face ?? undefined)
    syncEpubTypographyStyle(contents.document, currentTypographyCss())
    contents.document.addEventListener('pointerdown', event => {
      clearLockedAnchor()
      if (!(event.target as Element | null)?.closest?.('a.reader-noteref')) onDismissPanels()
    })
    contents.document.addEventListener('dragstart', event => {
      if ((event.target as Element | null)?.closest?.('img, svg, image, a')) {
        event.preventDefault()
      }
    })
    const sectionHref = book?.spine.get(contents.sectionIndex)?.href || ''
    const packageDir = book?.path.resolve('.') || ''
    const hasSection = (href: string) => Boolean(book?.spine.get(href))
    if (book && sectionHref) prepareNoteReferences(contents.document, sectionHref)
    for (const anchorElement of contents.document.querySelectorAll<HTMLAnchorElement>('a[href]:not(.reader-noteref)')) {
      const resolved = resolveEpubLinkTarget(anchorElement.getAttribute('href') || '', sectionHref, packageDir, hasSection)
      if (resolved.kind === 'invalid') anchorElement.classList.add('reader-dead-link')
    }
    contents.document.addEventListener('click', event => {
      const noteLink = (event.target as Element | null)?.closest?.<HTMLAnchorElement>('a.reader-noteref')
      if (noteLink) {
        event.preventDefault()
        event.stopImmediatePropagation()
        void annotations.show(noteLink, contents, book)
        return
      }
      const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>('a[href]')
      if (!link) return
      const resolved = resolveEpubLinkTarget(link.getAttribute('href') || '', sectionHref, packageDir, hasSection)
      event.preventDefault()
      event.stopImmediatePropagation()
      if (resolved.kind === 'internal') {
        onDismissPanels()
        void navigate(resolved.target)
      } else if (resolved.kind === 'external') {
        window.open(resolved.href, '_blank', 'noopener,noreferrer')
      }
    }, true)
    enhanceEpubTypographyDom(contents, book?.packaging.metadata.layout === 'pre-paginated')
    contents.document.addEventListener('keydown', onKeydown)
    contents.document.addEventListener('wheel', event => {
      clearLockedAnchor()
      onWheel(event)
    }, { passive: false })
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
    syncVisibleFocusables([contents])
    if (face) await contents.document.fonts.load(`${preferences.value.fontSize}px "${face.family}"`).catch(() => {})
  }

  function dispose() {
    annotation.value = null
    generation++
    positionVersion++
    onLayoutSettled()
    cancelAnimationFrame(typographyFrame)
    typographyFrame = 0
    clearTimeout(structuralTimer)
    clearLockedAnchor()
    containerBinding.unbind()
    rendition?.destroy()
    book?.destroy()
    rendition = undefined
    book = undefined
    formatter = new EpubTextFormatter()
    anchor = ''
    lastRenderedWidth = 0
    lastRenderedHeight = 0
    lastLocation = undefined
    reflowing.value = false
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
      preferences.value.fontWeight,
      preferences.value.indent,
      preferences.value.margin,
      preferences.value.punctuation,
      preferences.value.spacing,
    ],
    scheduleTypographyUpdate,
  )

  watch(
    () => [
      preferences.value.font,
      preferences.value.flow,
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
    const isCurrentBook = () => current === generation && currentFile === file.value
    loading.value = true
    error.value = ''
    try {
      await nextTick()
      const [{ default: ePub }] = await Promise.all([
        import('epubjs'),
        ensureReaderFont(preferences.value.font, isCurrentBook),
      ])
      if (!isCurrentBook() || !host.value) return
      book = ePub({ replacements: 'blobUrl' })
      book.spine.hooks.content.register(sanitizeEpubDocument)
      await openLocalEpub(book, currentFile.blob)
      if (!isCurrentBook() || !host.value) return
      lastRenderedWidth = host.value.clientWidth
      lastRenderedHeight = host.value.clientHeight
      rendition = book.renderTo(host.value, {
        width: '100%',
        height: '100%',
        gap: currentColumnGap(),
        spread: doublePage.value ? 'auto' : 'none',
        minSpreadWidth: 1,
        flow: preferences.value.flow,
        allowScriptedContent: false,
      } as RenditionOptions) as unknown as EpubRenditionInternal
      rendition.hooks.content.register(prepareContents)
      for (const name of Object.keys(readerThemes) as ReaderTheme[]) {
        rendition.themes.register(name, buildEpubThemeStyles(name))
      }
      rendition.themes.select(readerTheme.value)
      applyTypography()
      rendition.on('relocated', (location: ReaderLocation) => {
        if (!isCurrentBook() || turning.value) return
        updateLocation(location)
        if (ready.value && !reflowing.value && !lockedAnchor) saveLocation(location)
      })
      const saved = readStorage(storageKeys.epubPosition(currentFile.id))
      try {
        await rendition.display(saved || undefined)
        if (!isCurrentBook()) return
        if (saved) {
          expandActiveViews()
          snapManagerToAnchor({ cfi: saved, viewportOffsetY: 0 })
          await rendition.reportLocation()
        }
      } catch {
        if (!isCurrentBook()) return
        await rendition.display()
      }
      if (!isCurrentBook()) return
      containerBinding.bind(rendition.manager?.container)
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      if (!isCurrentBook()) return
      const navigation = await book.loaded.navigation
      if (!isCurrentBook()) return
      toc.value = normalizeEpubNavigation(
        navigation.toc,
        book.path.resolve('.'),
        href => Boolean(book?.spine.get(href)),
      )
      ready.value = true
      if (lastLocation) saveLocation(lastLocation)
    } catch (cause) {
      if (isCurrentBook()) {
        error.value = `无法打开：${cause instanceof Error ? cause.message : '格式解析失败'}。可返回书架下载原文件。`
      }
    } finally {
      if (isCurrentBook()) loading.value = false
    }
  }, { immediate: true })

  function snapFragment(href: string) {
    const hash = href.indexOf('#')
    if (hash === -1 || !canSnapEpubOffset(rendition?.manager)) return false
    for (const contents of activeContents()) {
      const offset = measureFragmentOffsetInContents(contents, href.slice(hash + 1))
      if (offset) return snapManagerToOffset(offset)
    }
    return false
  }

  async function move(target: { href: string } | { direction: 'next' | 'prev' }) {
    if (!rendition || !ready.value) return false
    const active = rendition
    const isCurrent = beginPositionOperation()
    if (typographyFrame) reflowing.value = true
    cancelAnimationFrame(typographyFrame)
    typographyFrame = 0
    clearTimeout(structuralTimer)
    clearLockedAnchor()
    turning.value = true
    error.value = ''
    try {
      // display() 会提前 resolve 正在显示的章节。等已提交的渲染结束再发新目标。
      await active.q.enqueue(() => {})
      if (!isCurrent()) return false
      if ('href' in target) {
        await active.display(target.href)
        if (!isCurrent()) return false
        if (snapFragment(target.href)) await active.reportLocation()
      } else {
        await active[target.direction]()
      }
      if (!isCurrent()) return false
      // reportLocation 会到下一帧才发 relocated，此处直接从目标页取排版锚点。
      const location = active.currentLocation()
      if (location?.start) {
        updateLocation(location)
        saveLocation(location)
      } else {
        anchor = ''
        lastLocation = undefined
      }
      if ('direction' in target && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        host.value?.animate([
          { opacity: .65, transform: `translateX(${target.direction === 'next' ? 6 : -6}px)` },
          { opacity: 1, transform: 'translateX(0)' },
        ], { duration: 190, easing: 'cubic-bezier(.2,.8,.2,1)' })
      }
      return true
    } catch {
      if (isCurrent()) error.value = 'href' in target ? '这一章无法打开，请尝试其他章节。' : '无法翻页，请通过目录选择章节。'
      return false
    } finally {
      if (isCurrent()) {
        turning.value = false
        if (reflowing.value) scheduleLayout()
      }
    }
  }

  function navigate(href: string) {
    return move({ href })
  }

  async function turn(direction: 'next' | 'prev') {
    annotations.clear()
    if (turning.value || reflowing.value || (direction === 'next' ? atEnd.value : atStart.value)) return
    await move({ direction })
  }

  function clearAnnotation() {
    annotations.clear()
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
