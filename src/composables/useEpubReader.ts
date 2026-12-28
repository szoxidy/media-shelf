import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import type { Ref } from 'vue'
import type Book from 'epubjs/types/book'
import type Contents from 'epubjs/types/contents'
import type { NavItem } from 'epubjs/types/navigation'
import type Rendition from 'epubjs/types/rendition'
import type { RenditionOptions } from 'epubjs/types/rendition'
import type { PrivateBook } from '../domain/ebook-file.ts'
import {
  buildEpubTypographyStyles,
  ensureUsableEpubToc,
  flattenEpubToc,
  normalizeEpubNavigation,
  openLocalEpub,
  prependEpubPolicy,
  resolveActiveChapterHref,
  resolveEpubLinkTarget,
  serializeEpubCssRules,
} from '../domain/epub-source.ts'
import { viewportTouchPoint } from '../domain/reader-gestures.ts'
import { buildEpubThemeStyles, readerThemes } from '../domain/reader-appearance.ts'
import type { ReaderTheme } from '../domain/reader-appearance.ts'
import { isSystemReaderFont, readerFontFamily, readerTypographyWeight } from '../domain/reader-fonts.ts'
import type { ReaderFontKey } from '../domain/reader-fonts.ts'
import { effectiveReaderMargin, epubColumnGap, formatEpubPageRange, safeChapterProgress, scrollChapter, scrollProgress } from '../domain/reader-layout.ts'
import { countReadableChars } from '../domain/reading.ts'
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
  resolveEpubPaginatedSpread,
  syncEpubFontFace,
  syncEpubTypographyStyle,
  syncEpubVisibleFocusables,
} from '../infrastructure/epub-dom.ts'
import type { VisibleReadingAnchor } from '../infrastructure/epub-dom.ts'
import {
  bindHostFallbackSurface,
  bindReaderTouchSurface,
  handleEpubContentClick,
  syncIframeGestureShield,
} from '../infrastructure/epub-interaction.ts'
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
  layout?: { delta: number; divisor?: number; name?: string }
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
  onToggleChrome?: () => void
  onEnterImmersive?: () => void
  onReadChars?: (chars: number) => void
  canCountChars?: () => boolean
  hasOpenPanel?: () => boolean
  getTopInset?: () => number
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
  onToggleChrome,
  onEnterImmersive,
  onReadChars,
  canCountChars,
  hasOpenPanel,
  getTopInset,
}: UseEpubReaderOptions) {
  const loading = ref(false)
  const ready = ref(false)
  const error = ref('')
  const reflowing = ref(false)
  const turning = ref(false)
  const atStart = ref(true)
  const atEnd = ref(false)
  const sectionIndex = ref<number>()
  const chapter = computed(() => {
    const index = sectionIndex.value ?? book?.spine.get(currentSection.value)?.index
    if (index === undefined || !book) return
    return scrollChapter(spineItems(book), index)
  })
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
  let lastScrollTop = 0
  let lastTrackedScrollTop = 0
  let hostSurfaceCleanup: (() => void) | undefined
  let iframeEventsBlocked = false
  let typographyFrame = 0
  let programmaticScrollFrame = 0
  let structuralTimer: ReturnType<typeof setTimeout> | undefined
  let anchorSettleTimer: ReturnType<typeof setTimeout> | undefined
  let scrollSaveTimer: ReturnType<typeof setTimeout> | undefined
  let programmaticScrollTimer: ReturnType<typeof setTimeout> | undefined
  let programmaticScroll = false
  let generation = 0
  let positionVersion = 0
  let anchor = ''
  let pinnedAnchor: VisibleReadingAnchor | null = null
  let layoutRunningVersion = 0
  let layoutDirty = false
  let lastRenderedWidth = 0
  let lastRenderedHeight = 0
  let lastLocation: ReaderLocation | undefined
  const sectionCharCounts = new Map<string, number>()
  const sectionProgress = new Map<string, { watermark: number; readable: number; emitted: number }>()

  function trackSectionChars(href: string, progress: number, allowCount: boolean) {
    if (!href) return
    const totalChars = sectionCharCounts.get(href)
    if (!totalChars) return
    const clamped = Math.min(1, Math.max(0, progress))
    const state = sectionProgress.get(href)
    if (!state) {
      sectionProgress.set(href, { watermark: clamped, readable: 0, emitted: 0 })
      return
    }
    if (clamped <= state.watermark) return
    const advance = clamped - state.watermark
    // 暂停、后台或主动跳转时仍推进水位但不计有效进度，避免恢复后补算跳过或暂停区间。
    state.watermark = clamped
    const countable = allowCount && ready.value && !reflowing.value && (!canCountChars || canCountChars())
    if (!countable) return
    state.readable = Math.min(1, state.readable + advance)
    const targetChars = Math.round(state.readable * totalChars)
    const delta = targetChars - state.emitted
    if (delta > 0) {
      state.emitted = targetChars
      onReadChars?.(delta)
    }
  }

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

  function isRenderedScrolledFlow() {
    return rendition ? rendition.settings.flow === 'scrolled-doc' : isScrolledFlow()
  }

  function usesWindowScroll(scrolled = isScrolledFlow()) {
    const container = rendition?.manager?.container
    if (!scrolled || !container || typeof window === 'undefined' || typeof document === 'undefined' || !document.scrollingElement) {
      return false
    }
    if (typeof window.getComputedStyle !== 'function') return false
    try {
      const overflowY = window.getComputedStyle(container).overflowY
      return overflowY === 'visible' || overflowY === 'clip'
    } catch {
      return false
    }
  }

  function visibleTopInset(scrolled = isScrolledFlow()) {
    return usesWindowScroll(scrolled) ? Math.max(0, getTopInset?.() ?? 0) : 0
  }

  function markProgrammaticScroll() {
    programmaticScroll = true
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(programmaticScrollFrame)
    clearTimeout(programmaticScrollTimer)
    programmaticScrollFrame = 0
    programmaticScrollTimer = undefined
    if (typeof requestAnimationFrame === 'function') {
      programmaticScrollFrame = requestAnimationFrame(() => {
        programmaticScrollFrame = requestAnimationFrame(() => {
          programmaticScrollFrame = 0
          programmaticScroll = false
        })
      })
    } else {
      programmaticScrollTimer = setTimeout(() => {
        programmaticScrollTimer = undefined
        programmaticScroll = false
      }, 0)
    }
  }

  function readScrollMetrics() {
    if (usesWindowScroll()) {
      const root = document.scrollingElement || document.documentElement
      const clientHeight = window.innerHeight || root.clientHeight || 0
      return {
        scrollTop: Math.max(0, window.scrollY ?? root.scrollTop ?? 0),
        scrollHeight: root.scrollHeight,
        clientHeight,
      }
    }
    const container = rendition?.manager?.container
    if (!container) return null
    return {
      scrollTop: Math.max(0, container.scrollTop),
      scrollHeight: container.scrollHeight,
      clientHeight: container.clientHeight,
    }
  }

  function scrollVerticalTo(y: number) {
    markProgrammaticScroll()
    if (usesWindowScroll()) {
      const root = document.scrollingElement || document.documentElement
      const clientHeight = window.innerHeight || root.clientHeight || 0
      const maxTop = Math.max(0, root.scrollHeight - clientHeight)
      window.scrollTo(0, Math.max(0, Math.min(maxTop, Math.round(y))))
      return
    }
    const manager = rendition?.manager
    const container = manager?.container
    if (!manager || !container) return
    const maxTop = Math.max(0, container.scrollHeight - container.clientHeight)
    const nextTop = Math.max(0, Math.min(maxTop, Math.round(y)))
    if (typeof manager.scrollTo === 'function') manager.scrollTo(0, nextTop, true)
    else container.scrollTop = nextTop
  }

  function expandActiveViews() {
    rendition?.manager?.views?.forEach(view => {
      if (view.contents) view.expand()
    })
  }

  function captureVisibleAnchor(): VisibleReadingAnchor | null {
    if (canSnapEpubOffset(rendition?.manager)) {
      const renderedScrolled = isRenderedScrolledFlow()
      const found = findVisibleAnchor(host.value, activeContents(), formatter, renderedScrolled, visibleTopInset(renderedScrolled))
      if (found) return found
    }
    const fallbackCfi = anchor || lastLocation?.start.cfi || ''
    return fallbackCfi ? { cfi: fallbackCfi, viewportOffsetY: 0 } : null
  }

  function pinCurrentAnchor() {
    if (!rendition || !ready.value || turning.value) return
    pinnedAnchor ??= captureVisibleAnchor()
  }

  function clearPinnedAnchor() {
    clearTimeout(anchorSettleTimer)
    anchorSettleTimer = undefined
    pinnedAnchor = null
  }

  function scheduleAnchorSettle(isCurrent: () => boolean) {
    clearTimeout(anchorSettleTimer)
    anchorSettleTimer = setTimeout(() => {
      if (!isCurrent()) return
      anchorSettleTimer = undefined
      if (pinnedAnchor && file.value?.format === 'epub') {
        anchor = pinnedAnchor.cfi
        writeStorage(storageKeys.epubPosition(file.value.id), anchor)
      } else if (lastLocation && !reflowing.value) {
        saveLocation(lastLocation)
      }
    }, 350)
  }

  function snapManagerToOffset(offset: { left: number; top: number }, viewportOffsetY = 0, frameElement?: Element | null) {
    const manager = rendition?.manager
    const container = manager?.container
    if (!manager || !container) return false
    if (!canSnapEpubOffset(manager)) return false
    if (manager.settings.axis === 'vertical') {
      if (usesWindowScroll()) {
        const frameTop = frameElement
          ? frameElement.getBoundingClientRect().top + (window.scrollY || 0)
          : (host.value ? host.value.getBoundingClientRect().top + (window.scrollY || 0) : 0)
        scrollVerticalTo(frameTop + offset.top - visibleTopInset() - viewportOffsetY)
        return true
      }
      scrollVerticalTo(offset.top - viewportOffsetY)
      return true
    }
    markProgrammaticScroll()
    const delta = manager.layout?.delta || container.clientWidth
    const nextLeft = resolveEpubHorizontalScrollOffset(offset.left, delta, container, !isScrolledFlow())
    if (nextLeft === null) return false
    manager.scrollTo(nextLeft, 0, true)
    return true
  }

  function snapManagerToAnchor(target: VisibleReadingAnchor) {
    for (const contents of activeContents()) {
      const offset = measureCfiOffsetInContents(contents, target.cfi, formatter)
      if (offset) return snapManagerToOffset(offset, target.viewportOffsetY, contents.window.frameElement)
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
  const currentChapterLabel = computed(() => {
    const href = currentChapter.value
    return (href ? flatToc.value.find(entry => entry.href === href)?.label : undefined)?.trim() || ''
  })
  const nextChapterLabel = computed(() => {
    const next = chapter.value?.next
    const label = next && flatToc.value.find(entry => entry.href.split('#')[0] === next)?.label.trim()
    return label ? `下一章 · ${label}` : '下一章'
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
      font, fontSize, lineHeight, fontWeight, indent, flow, margin: currentEffectiveMargin(),
    }))
  }

  function applyTypography() {
    if (!rendition) return
    const { fontSize, font, fontWeight } = preferences.value
    const css = currentTypographyCss()
    rendition.themes.override('font-family', readerFontFamily(font), true)
    rendition.themes.override('font-size', `${fontSize}px`, true)
    rendition.themes.override('font-weight', `${readerTypographyWeight(font, fontWeight).weight}`, true)
    for (const contents of activeContents()) {
      syncEpubTypographyStyle(contents.document, css)
      formatter.format(contents, preferences.value)
    }
  }

  function saveLocation(location: ReaderLocation) {
    if (!file.value || file.value.format !== 'epub') return
    anchor = canSnapEpubOffset(rendition?.manager)
      ? findVisibleCfi(host.value, activeContents(), formatter, isScrolledFlow(), location.start.cfi, visibleTopInset())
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

  function spineItems(current: Book) {
    return (current.spine as unknown as { spineItems: { href: string; linear: boolean }[] }).spineItems
  }

  function updateScrollState(detectDirection = false) {
    const metrics = readScrollMetrics()
    if (!isScrolledFlow() || !metrics) return
    const maxScroll = Math.max(0, metrics.scrollHeight - metrics.clientHeight)
    const top = Math.min(maxScroll, Math.max(0, metrics.scrollTop))
    const progress = scrollProgress({ scrollHeight: metrics.scrollHeight, clientHeight: metrics.clientHeight, scrollTop: top })
    chapterProgress.value = progress
    if (detectDirection && ready.value && !reflowing.value && !turning.value) {
      const scrollAdvance = top - lastTrackedScrollTop
      lastTrackedScrollTop = top
      const isIncremental = scrollAdvance > 0 && scrollAdvance <= Math.max(metrics.clientHeight * 2.5, 1600)
      trackSectionChars(currentSection.value, progress, isIncremental)
      const delta = top - lastScrollTop
      if (top > 48 && delta > 24) {
        onEnterImmersive?.()
        lastScrollTop = top
      } else if (delta < -12 && (top <= 4 || top < maxScroll - 96)) {
        // 上滑或回到顶部只更新基准，保持当前沉浸状态，不自动弹出工具栏。
        lastScrollTop = top
      }
    } else {
      lastScrollTop = top
      lastTrackedScrollTop = top
      const initialProgress = metrics.scrollHeight <= metrics.clientHeight ? 0 : progress
      trackSectionChars(currentSection.value, initialProgress, false)
    }
  }

  function persistVisibleScrollPosition() {
    clearTimeout(scrollSaveTimer)
    scrollSaveTimer = undefined
    if (!file.value || file.value.format !== 'epub' || !ready.value || reflowing.value || turning.value) return
    if (!isScrolledFlow()) return
    if (pinnedAnchor) {
      visibleCfi.value = pinnedAnchor.cfi
      anchor = pinnedAnchor.cfi
      writeStorage(storageKeys.epubPosition(file.value.id), anchor)
      return
    }
    const found = canSnapEpubOffset(rendition?.manager)
      ? findVisibleAnchor(host.value, activeContents(), formatter, true, visibleTopInset())
      : null
    const nextCfi = found?.cfi || lastLocation?.start.cfi || ''
    if (!nextCfi) return
    visibleCfi.value = nextCfi
    anchor = nextCfi
    writeStorage(storageKeys.epubPosition(file.value.id), anchor)
  }

  function scheduleScrollPositionSave() {
    clearTimeout(scrollSaveTimer)
    scrollSaveTimer = setTimeout(persistVisibleScrollPosition, 120)
  }

  function handleContainerScroll() {
    if (isScrolledFlow()) {
      if (programmaticScroll) {
        updateScrollState(false)
        return
      }
      onActivity()
      if (annotation.value) annotation.value = null
      if (ready.value && !reflowing.value && !turning.value) {
        clearPinnedAnchor()
        updateScrollState(true)
        scheduleScrollPositionSave()
      } else {
        updateScrollState(false)
      }
      return
    }
    guardPaginatedContainerScroll()
  }

  function flushPosition() {
    if (isScrolledFlow()) persistVisibleScrollPosition()
    else if (file.value?.format === 'epub' && ready.value && !reflowing.value && !turning.value && lastLocation && !pinnedAnchor) {
      saveLocation(lastLocation)
    }
  }

  function currentPaginatedSpread() {
    const manager = rendition?.manager
    const container = manager?.container
    if (!manager || !container || isScrolledFlow() || !canSnapEpubOffset(manager) || manager.settings.axis !== 'horizontal') {
      return null
    }
    return resolveEpubPaginatedSpread(container, manager.layout)
  }

  function stepPaginatedHorizontal(direction: 'next' | 'prev') {
    const manager = rendition?.manager
    const container = manager?.container
    const spread = currentPaginatedSpread()
    if (!manager || !container || !spread) return false
    if (direction === 'next') {
      if (spread.spreadIndex + 1 >= spread.totalSpreads) return false
      manager.scrollTo(Math.min(spread.maxLeft, (spread.spreadIndex + 1) * spread.delta), 0, true)
      return true
    }
    if (spread.spreadIndex <= 0) {
      if (container.scrollLeft > 0) manager.scrollTo(0, 0, true)
      return false
    }
    manager.scrollTo((spread.spreadIndex - 1) * spread.delta, 0, true)
    return true
  }

  function updateLocation(location: ReaderLocation, allowCount = false) {
    lastLocation = location
    const { start, end } = location
    visibleCfi.value = start.cfi
    currentSection.value = book?.spine.get(start.index)?.href || ''
    sectionIndex.value = start.index
    if (isScrolledFlow() && chapter.value) {
      atStart.value = !chapter.value.prev
      atEnd.value = !chapter.value.next
      position.value = chapter.value.position
    } else {
      const spread = start.index === end.index ? currentPaginatedSpread() : null
      const startPage = spread ? spread.startPage : start.displayed.page
      const endPage = spread ? spread.endPage : end.displayed.page
      const totalPages = spread ? spread.totalPages : start.displayed.total
      chapterProgress.value = safeChapterProgress(endPage, totalPages)
      trackSectionChars(currentSection.value, safeChapterProgress(Math.max(0, startPage - 1), totalPages), allowCount)
      position.value = formatEpubPageRange(startPage, endPage, end.index === start.index, doublePage.value)
      atStart.value = spread && chapter.value ? (!chapter.value.prev && startPage <= 1) : location.atStart
      atEnd.value = spread && chapter.value ? (!chapter.value.next && endPage >= totalPages) : location.atEnd
    }
    syncVisibleFocusables()
    updateScrollState(false)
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
      if (pinnedAnchor) snapManagerToAnchor(pinnedAnchor)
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
    pinnedAnchor ??= captureVisibleAnchor()
    cancelAnimationFrame(typographyFrame)
    const isCurrent = beginPositionOperation()
    typographyFrame = requestAnimationFrame(() => applyInPlaceTypography(isCurrent))
  }

  const containerBinding = createEpubContainerBinding(handleContainerScroll)
  function bindContainer(container?: HTMLElement) {
    containerBinding.bind(usesWindowScroll() ? window : container)
  }

  function scheduleViewportLayout() {
    if (!ready.value || !host.value) return
    // 滚动时收起工具栏只改变可见高度，重建 iframe 会中断惯性滚动。
    if (isScrolledFlow() && host.value.clientWidth === lastRenderedWidth) {
      updateScrollState()
      return
    }
    scheduleLayout()
  }

  function scheduleLayout() {
    if (!rendition || !ready.value) {
      onLayoutSettled()
      return
    }
    reflowing.value = true
    layoutDirty = true
    // 导航完成后再从落点取锚点，期间只合并最新的排版设置。
    if (turning.value) return
    pinnedAnchor ??= captureVisibleAnchor()
    cancelAnimationFrame(typographyFrame)
    typographyFrame = 0
    clearTimeout(anchorSettleTimer)
    clearTimeout(structuralTimer)
    if (layoutRunningVersion && layoutRunningVersion === positionVersion) return
    const isCurrent = beginPositionOperation()
    const version = positionVersion
    structuralTimer = setTimeout(() => { void runLayoutLoop(version, isCurrent) }, 60)
  }

  async function runLayoutLoop(version: number, isCurrent: () => boolean) {
    if (!isCurrent()) return
    layoutRunningVersion = version
    try {
      while (layoutDirty && isCurrent() && !turning.value && rendition) {
        layoutDirty = false
        await updateLayout(isCurrent)
      }
    } finally {
      if (layoutRunningVersion === version) layoutRunningVersion = 0
      if (isCurrent() && !layoutDirty) {
        reflowing.value = false
        onLayoutSettled()
      }
    }
  }

  async function updateLayout(isCurrent: () => boolean) {
    if (!isCurrent() || !rendition) return
    const active = rendition
    const savedAnchor = pinnedAnchor
    const target = savedAnchor?.cfi || anchor || lastLocation?.start.cfi || ''
    try {
      const face = await ensureReaderFont(preferences.value.font, isCurrent)
      if (!isCurrent() || layoutDirty) return
      for (const contents of activeContents()) syncEpubFontFace(contents.document, preferences.value.font, face ?? undefined)
      applyTypography()
      await Promise.all(activeContents().map(async contents => {
        if (face) await contents.document.fonts.load(`${preferences.value.fontSize}px "${face.family}"`).catch(() => {})
        await contents.document.fonts.ready
      }))
      if (!isCurrent() || layoutDirty) return
      await active.q.enqueue(() => {})
      if (!isCurrent() || layoutDirty || !host.value) return
      const hostWidth = host.value.clientWidth
      const hostHeight = isScrolledFlow()
        ? Math.max(host.value.clientHeight, typeof window !== 'undefined' ? (window.innerHeight || 0) : 0)
        : host.value.clientHeight
      const flowChanged = active.settings.flow !== preferences.value.flow
      const spread = doublePage.value ? 'auto' : 'none'
      const spreadChanged = active.settings.spread !== spread
      const sizeChanged = hostWidth !== lastRenderedWidth || (!isScrolledFlow() && hostHeight !== lastRenderedHeight)
      const manager = active.manager
      if (manager) manager.settings.gap = currentColumnGap()

      if (flowChanged) {
        if (!isScrolledFlow() && typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
          markProgrammaticScroll()
          window.scrollTo(0, 0)
        }
        active.flow(preferences.value.flow)
        bindContainer(active.manager?.container)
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

      if (!isCurrent() || layoutDirty) return
      // active.flow / active.resize 会重建 iframe，必须在定位前确保新文档已应用最终字体与排版样式。
      if (flowChanged || sizeChanged) {
        for (const contents of activeContents()) syncEpubFontFace(contents.document, preferences.value.font, face ?? undefined)
        applyTypography()
        await Promise.all(activeContents().map(async contents => {
          if (face) await contents.document.fonts.load(`${preferences.value.fontSize}px "${face.family}"`).catch(() => {})
          await contents.document.fonts.ready
        }))
        if (!isCurrent() || layoutDirty) return
      }
      lastRenderedWidth = hostWidth
      lastRenderedHeight = hostHeight

      const snapTarget: VisibleReadingAnchor | null = target
        ? { cfi: target, viewportOffsetY: isScrolledFlow() ? (savedAnchor?.viewportOffsetY ?? 0) : 0 }
        : null
      let snapSucceeded = false
      let displayedFallback = false
      if (snapTarget) {
        expandActiveViews()
        snapSucceeded = snapManagerToAnchor(snapTarget)
        if (!snapSucceeded) {
          await active.display(snapTarget.cfi)
          displayedFallback = true
          if (!isCurrent() || layoutDirty) return
          for (const contents of activeContents()) syncEpubFontFace(contents.document, preferences.value.font, face ?? undefined)
          applyTypography()
          expandActiveViews()
          snapSucceeded = snapManagerToAnchor(snapTarget)
        }
      }
      await active.reportLocation()
      if (!isCurrent() || layoutDirty) return
      if (snapTarget && isScrolledFlow()) {
        expandActiveViews()
        snapManagerToAnchor(snapTarget)
      }
      const currentLoc = active.currentLocation()
      if (currentLoc?.start) updateLocation(currentLoc)
      const measurementUnavailable = !canSnapEpubOffset(active.manager) || activeContents().length === 0
      if (savedAnchor && (snapSucceeded || (displayedFallback && measurementUnavailable)) && file.value?.format === 'epub') {
        visibleCfi.value = savedAnchor.cfi
        anchor = savedAnchor.cfi
        writeStorage(storageKeys.epubPosition(file.value.id), anchor)
      } else if (lastLocation) {
        saveLocation(lastLocation)
      }
    } catch {
      if (isCurrent()) error.value = '排版未能完成，请重新打开这本书。'
    }
  }

  const linkHandlers = {
    onAnnotation: (noteLink: HTMLAnchorElement, contents: Contents) => { void annotations.show(noteLink, contents, book) },
    onNavigate: (href: string) => { void navigate(href) },
    onDismissPanels,
  }

  async function prepareContents(contents: Contents) {
    const face = loadedReaderFont(preferences.value.font)
    syncEpubFontFace(contents.document, preferences.value.font, face ?? undefined)
    syncEpubTypographyStyle(contents.document, currentTypographyCss())
    contents.document.addEventListener('pointerdown', event => {
      if (!(event.target as Element | null)?.closest?.('a.reader-noteref')) onDismissPanels()
    })
    contents.document.addEventListener('dragstart', event => {
      if ((event.target as Element | null)?.closest?.('img, svg, image, a')) event.preventDefault()
    })
    const sectionHref = book?.spine.get(contents.sectionIndex)?.href || ''
    if (sectionHref && !sectionCharCounts.has(sectionHref)) {
      const chars = countReadableChars(contents.document.body?.innerText || contents.document.body?.textContent || '')
      if (chars > 0) sectionCharCounts.set(sectionHref, chars)
    }
    const packageDir = book?.path.resolve('.') || ''
    const hasSection = (href: string) => Boolean(book?.spine.get(href))
    if (book && sectionHref) prepareNoteReferences(contents.document, sectionHref)
    for (const anchorElement of contents.document.querySelectorAll<HTMLAnchorElement>('a[href]:not(.reader-noteref)')) {
      const resolved = resolveEpubLinkTarget(anchorElement.getAttribute('href') || '', sectionHref, packageDir, hasSection)
      if (resolved.kind === 'invalid') anchorElement.classList.add('reader-dead-link')
    }
    iframeEventsBlocked = syncIframeGestureShield(contents)
    contents.document.addEventListener('click', event => {
      handleEpubContentClick(event.target as Element | null, contents, book, event, linkHandlers)
    }, true)
    enhanceEpubTypographyDom(contents, book?.packaging.metadata.layout === 'pre-paginated')
    contents.document.addEventListener('keydown', onKeydown)
    contents.document.addEventListener('wheel', onWheel, { passive: false })
    contents.document.addEventListener('scroll', () => { annotation.value = null }, { passive: true, capture: true })
    for (const eventName of ['pointerdown', 'keydown', 'scroll']) {
      contents.document.addEventListener(eventName, onActivity, { passive: true, capture: true })
    }
    bindReaderTouchSurface({
      target: contents.document,
      resolvePoint: touch => viewportTouchPoint(touch, contents.window.frameElement?.getBoundingClientRect()),
      hasSelection: () => Boolean(contents.window.getSelection()?.toString()),
      getFlow: () => preferences.value.flow,
      hasOpenPanel: () => Boolean(hasOpenPanel?.()),
      onTurn: direction => { onEnterImmersive?.(); void turn(direction) },
      onToggleChrome,
    })
    formatter.format(contents, preferences.value)
    syncVisibleFocusables([contents])
    if (face) await contents.document.fonts.load(`${preferences.value.fontSize}px "${face.family}"`).catch(() => {})
  }

  function dispose() {
    flushPosition()
    annotation.value = null
    generation++
    positionVersion++
    onLayoutSettled()
    cancelAnimationFrame(typographyFrame)
    typographyFrame = 0
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(programmaticScrollFrame)
    programmaticScrollFrame = 0
    clearTimeout(structuralTimer)
    clearTimeout(scrollSaveTimer)
    scrollSaveTimer = undefined
    clearTimeout(programmaticScrollTimer)
    programmaticScrollTimer = undefined
    programmaticScroll = false
    clearPinnedAnchor()
    layoutRunningVersion = 0
    layoutDirty = false
    containerBinding.unbind()
    sectionIndex.value = undefined
    hostSurfaceCleanup?.()
    hostSurfaceCleanup = undefined
    iframeEventsBlocked = false
    rendition?.destroy()
    book?.destroy()
    rendition = undefined
    book = undefined
    formatter = new EpubTextFormatter()
    sectionCharCounts.clear()
    sectionProgress.clear()
    anchor = ''
    lastScrollTop = 0
    lastTrackedScrollTop = 0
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
      book.spine.hooks.serialize.register(prependEpubPolicy)
      await openLocalEpub(book, currentFile.blob)
      if (!isCurrentBook() || !host.value) return
      lastRenderedWidth = host.value.clientWidth
      lastRenderedHeight = isScrolledFlow()
        ? Math.max(host.value.clientHeight, typeof window !== 'undefined' ? (window.innerHeight || 0) : 0)
        : host.value.clientHeight
      rendition = book.renderTo(host.value, {
        // 由阅读器统一在重排前锁定锚点，避免 epub.js 的窗口监听抢先清空视图。
        width: lastRenderedWidth,
        height: lastRenderedHeight,
        resizeOnOrientationChange: false,
        gap: currentColumnGap(),
        spread: doublePage.value ? 'auto' : 'none',
        minSpreadWidth: 1,
        flow: preferences.value.flow,
        // 严禁对不可信 EPUB 放开 allow-scripts；书内隔离必须保持无脚本沙箱 + 前置 CSP。
        allowScriptedContent: false,
      } as RenditionOptions) as unknown as EpubRenditionInternal
      rendition.hooks.content.register(prepareContents)
      for (const name of Object.keys(readerThemes) as ReaderTheme[]) {
        rendition.themes.register(name, buildEpubThemeStyles(name))
      }
      rendition.themes.select(readerTheme.value)
      applyTypography()
      rendition.on('relocated', (location: ReaderLocation) => {
        if (!isCurrentBook() || turning.value || reflowing.value) return
        updateLocation(location)
        if (ready.value && !pinnedAnchor) saveLocation(location)
      })
      const saved = readStorage(storageKeys.epubPosition(currentFile.id))
      try {
        await rendition.display(saved || undefined)
        if (!isCurrentBook()) return
        if (saved) {
          applyTypography()
          expandActiveViews()
          snapManagerToAnchor({ cfi: saved, viewportOffsetY: 0 })
          await rendition.reportLocation()
        }
      } catch {
        if (!isCurrentBook()) return
        await rendition.display()
      }
      if (!isCurrentBook()) return
      bindContainer(rendition.manager?.container)
      if (host.value && typeof host.value.addEventListener === 'function') {
        hostSurfaceCleanup = bindHostFallbackSurface(host.value, {
          isIframeBlocked: () => iframeEventsBlocked,
          getContents: activeContents,
          getBook: () => book,
          getFlow: () => preferences.value.flow,
          hasOpenPanel: () => Boolean(hasOpenPanel?.()),
          onTurn: direction => { onEnterImmersive?.(); void turn(direction) },
          onToggleChrome,
          linkHandlers,
        })
      }
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      if (!isCurrentBook()) return
      if (saved && isScrolledFlow()) {
        applyTypography()
        expandActiveViews()
        snapManagerToAnchor({ cfi: saved, viewportOffsetY: 0 })
      }
      const navigation = await book.loaded.navigation
      if (!isCurrentBook()) return
      const normalizedToc = normalizeEpubNavigation(
        navigation.toc,
        book.path.resolve('.'),
        href => Boolean(book?.spine.get(href)),
      )
      toc.value = ensureUsableEpubToc(normalizedToc, spineItems(book).map(item => item.href))
      ready.value = true
      const location = rendition.currentLocation()
      if (location?.start) updateLocation(location)
      await nextTick()
      if (!isCurrentBook()) return
      updateScrollState()
      if (lastLocation) saveLocation(lastLocation)
      if (host.value.clientWidth !== lastRenderedWidth || (!isScrolledFlow() && host.value.clientHeight !== lastRenderedHeight)) scheduleLayout()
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
      if (offset) return snapManagerToOffset(offset, 0, contents.window.frameElement)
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
    clearPinnedAnchor()
    layoutDirty = false
    turning.value = true
    error.value = ''
    const prevHref = currentSection.value
    try {
      // display() 会提前 resolve 正在显示的章节。等已提交的渲染结束再发新目标。
      await active.q.enqueue(() => {})
      if (!isCurrent()) return false
      if ('href' in target) {
        await active.display(target.href)
        if (!isCurrent()) return false
        if (isScrolledFlow() && !target.href.includes('#')) {
          scrollVerticalTo(0)
          lastScrollTop = 0
          lastTrackedScrollTop = 0
        }
        if (snapFragment(target.href)) await active.reportLocation()
      } else if (stepPaginatedHorizontal(target.direction)) {
        await active.reportLocation()
      } else {
        await active[target.direction]()
      }
      if (!isCurrent()) return false
      // reportLocation 会到下一帧才发 relocated，此处直接从目标页取排版锚点。
      const location = active.currentLocation()
      if (location?.start) {
        const nextHref = book?.spine.get(location.start.index)?.href || ''
        const forwardTurn = 'direction' in target && target.direction === 'next'
        if (forwardTurn && prevHref && nextHref && nextHref !== prevHref) {
          trackSectionChars(prevHref, 1, true)
        }
        updateLocation(location, forwardTurn && nextHref === prevHref)
        saveLocation(location)
      } else {
        anchor = ''
        lastLocation = undefined
      }
      if ('direction' in target && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        // epub.js 通过实时边界计算栏号，平移动画会使整栏取整到前一页。
        host.value?.animate([{ opacity: .65 }, { opacity: 1 }], { duration: 150, easing: 'ease-out' })
      }
      return true
    } catch {
      if (isCurrent()) error.value = 'href' in target ? '这一章无法打开，请尝试其他章节。' : '无法翻页，请通过目录选择章节。'
      return false
    } finally {
      if (isCurrent()) {
        turning.value = false
        updateScrollState(false)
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
    if (isScrolledFlow()) {
      const href = chapter.value?.[direction]
      if (href) {
        if (direction === 'next' && chapterProgress.value >= 0.99) trackSectionChars(currentSection.value, 1, true)
        await move({ href })
      }
      return
    }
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
    currentChapterLabel,
    nextChapterLabel,
    position,
    chapterProgress,
    flatToc,
    currentChapter,
    annotation,
    navigate,
    turn,
    pinCurrentAnchor,
    scheduleLayout,
    scheduleViewportLayout,
    clearAnnotation,
    flushPosition,
    dispose,
  }
}
