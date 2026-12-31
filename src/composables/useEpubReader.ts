import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { Ref } from 'vue'
import type { FoliateBook, FoliateRelocateDetail, FoliateTocItem, FoliateViewElement } from '../vendor/foliate-js/foliate-js.d.ts'
import { isFoliateFormat } from '../domain/ebook-file.ts'
import type { PrivateBook } from '../domain/ebook-file.ts'
import {
  buildEpubTypographyStyles,
  ensureUsableEpubToc,
  flattenEpubToc,
  resolveActiveChapterHref,
  serializeEpubCssRules,
} from '../domain/epub-source.ts'
import type { NavItem } from '../domain/epub-source.ts'
import { viewportTouchPoint } from '../domain/reader-gestures.ts'
import { buildEpubThemeStyles, readerThemes } from '../domain/reader-appearance.ts'
import type { ReaderTheme } from '../domain/reader-appearance.ts'
import { isSystemReaderFont } from '../domain/reader-fonts.ts'
import type { ReaderFontKey } from '../domain/reader-fonts.ts'
import { effectiveReaderMargin, formatEpubPageRange, safeChapterProgress, scrollChapter, scrollProgress } from '../domain/reader-layout.ts'
import { countReadableChars } from '../domain/reading.ts'
import { prepareNoteReferences } from '../domain/reader-notes.ts'
import type { ReaderPreferences } from '../domain/reader-preferences.ts'
import { useEpubAnnotations } from './useEpubAnnotations.ts'
import {
  enhanceEpubTypographyDom,
  EpubTextFormatter,
  syncEpubFontFace,
  syncEpubVisibleFocusables,
} from '../infrastructure/epub-dom.ts'
import { bindReaderTouchSurface } from '../infrastructure/epub-interaction.ts'
import { openFoliateBook } from '../infrastructure/foliate-runtime.ts'
import { loadedReaderFont, loadReaderFont } from '../infrastructure/reader-font-loader.ts'
import { readStorage, saveReadingPosition, storageKeys } from '../storage/browser-storage.ts'

export type { ReaderAnnotation } from './useEpubAnnotations.ts'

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
  openBook?: (blob: Blob) => Promise<{ book: FoliateBook; view: FoliateViewElement }>
}

const themeKeys = Object.keys(readerThemes) as ReaderTheme[]

function normalizeFoliateToc(items: FoliateTocItem[] | undefined, prefix = 'toc'): NavItem[] {
  if (!items?.length) return []
  return items.map((item, index) => ({
    id: item.id !== undefined ? String(item.id) : `${prefix}-${index}`,
    href: item.href || '',
    label: (item.label || '').trim() || `章节 ${index + 1}`,
    subitems: item.subitems?.length ? normalizeFoliateToc(item.subitems, `${prefix}-${index}`) : undefined,
  }))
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
  openBook = openFoliateBook,
}: UseEpubReaderOptions) {
  const loading = ref(false)
  const ready = ref(false)
  const error = ref('')
  const reflowing = ref(false)
  const turning = ref(false)
  const atStart = ref(true)
  const atEnd = ref(false)
  const sectionIndex = ref<number>()
  const toc = ref<NavItem[]>([])
  const currentSection = ref('')
  const activeTocHref = ref<string>()
  const visibleCfi = ref('')
  const position = ref('')
  const chapterProgress = ref(0)
  const annotations = useEpubAnnotations(onAnnotationOpen)
  const { annotation } = annotations

  let book: FoliateBook | undefined
  let view: FoliateViewElement | undefined
  let formatter = new EpubTextFormatter()
  let lastScrollTop = 0
  let lastTrackedScrollTop = 0
  let typographyFrame = 0
  let structuralTimer: ReturnType<typeof setTimeout> | undefined
  let anchorSettleTimer: ReturnType<typeof setTimeout> | undefined
  let windowScrollBound = false
  let generation = 0
  let positionVersion = 0
  let anchor = ''
  let pinnedAnchor: string | null = null
  let flowChangedDuringLayout = false
  let layoutRunningVersion = 0
  let layoutDirty = false
  let lastRenderedWidth = 0
  let lastRenderedHeight = 0
  const docCleanups = new WeakMap<Document, () => void>()
  const sectionCharCounts = new Map<string, number>()
  const sectionProgress = new Map<string, { watermark: number; readable: number; emitted: number }>()

  const spineDescriptors = computed(() =>
    (book?.sections || []).map((section, index) => ({
      href: String(section.id ?? index),
      linear: section.linear !== 'no',
    })),
  )

  const chapter = computed(() => {
    const index = sectionIndex.value
    if (index === undefined || !book) return
    return scrollChapter(spineDescriptors.value, index)
  })

  const flatToc = computed(() => flattenEpubToc(toc.value))

  const currentChapter = computed(() => {
    if (activeTocHref.value && flatToc.value.some(entry => entry.href === activeTocHref.value)) {
      return activeTocHref.value
    }
    return resolveActiveChapterHref(
      flatToc.value,
      currentSection.value,
      href => sectionIndexForHref(href),
    )
  })

  const currentChapterLabel = computed(() => {
    const href = currentChapter.value
    return (href ? flatToc.value.find(entry => entry.href === href)?.label : undefined)?.trim() || ''
  })

  const nextChapterLabel = computed(() => {
    const next = chapter.value?.next
    if (!next) return '下一章'
    const label = flatToc.value.find(entry => sectionKeyForHref(entry.href) === next)?.label.trim()
    return label ? `下一章 · ${label}` : '下一章'
  })

  function sectionKeyForIndex(index: number | undefined): string {
    if (index === undefined || !book?.sections[index]) return ''
    return String(book.sections[index].id ?? index)
  }

  function sectionIndexForHref(href: string): number | undefined {
    if (!book) return undefined
    const bare = href.split('#')[0]
    const direct = book.sections.findIndex((section, index) => String(section.id ?? index) === bare)
    if (direct >= 0) return direct
    try {
      const tocTarget = book.splitTOCHref?.(href)
      if (Array.isArray(tocTarget) && typeof tocTarget[0] === 'number' && tocTarget[0] >= 0) {
        return tocTarget[0]
      }
      const resolved = book.resolveHref(href)
      if (resolved && 'then' in resolved) {
        void resolved.catch(() => {})
        return undefined
      }
      if (resolved && typeof resolved.index === 'number' && resolved.index >= 0) {
        return resolved.index
      }
    } catch { /* ignore unresolvable href */ }
    return undefined
  }

  function sectionKeyForHref(href: string): string {
    const idx = sectionIndexForHref(href)
    return idx !== undefined ? sectionKeyForIndex(idx) : href.split('#')[0]
  }

  function trackSectionChars(sectionKey: string, progress: number, allowCount: boolean) {
    if (!sectionKey) return
    const totalChars = sectionCharCounts.get(sectionKey)
    if (!totalChars) return
    const clamped = Math.min(1, Math.max(0, progress))
    const state = sectionProgress.get(sectionKey)
    if (!state) {
      sectionProgress.set(sectionKey, { watermark: clamped, readable: 0, emitted: 0 })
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

  function activeDocs(): Document[] {
    return (view?.renderer?.getContents?.() || [])
      .map(entry => entry.doc)
      .filter((doc): doc is Document => Boolean(doc))
  }

  function currentViewportWidth() {
    return host.value?.clientWidth || lastRenderedWidth || 800
  }

  function currentEffectiveMargin() {
    return effectiveReaderMargin(preferences.value.margin, currentViewportWidth(), doublePage.value)
  }

  function isScrolledFlow() {
    return preferences.value.flow === 'scrolled-doc'
  }

  function buildStyles(): [string, string] {
    const themeCss = serializeEpubCssRules(buildEpubThemeStyles(readerTheme.value))
    const { fontSize, lineHeight, font, fontWeight, indent, flow } = preferences.value
    const typographyCss = serializeEpubCssRules(buildEpubTypographyStyles({
      font,
      fontSize,
      lineHeight,
      fontWeight,
      indent,
      flow,
      margin: currentEffectiveMargin(),
    }))
    return [themeCss, typographyCss]
  }

  function applyThemeClass(doc: Document, theme: ReaderTheme) {
    if (!doc.body) return
    for (const key of themeKeys) doc.body.classList.toggle(key, key === theme)
  }

  function applyStylesToRenderer() {
    const renderer = view?.renderer
    if (!renderer) return
    const styles = buildStyles()
    const face = loadedReaderFont(preferences.value.font)
    for (const doc of activeDocs()) {
      applyThemeClass(doc, readerTheme.value)
      syncEpubFontFace(doc, preferences.value.font, face ?? undefined)
      formatter.format(doc, preferences.value)
    }
    renderer.setStyles?.(styles)
  }

  function syncRendererLayoutAttributes(forceRender = false) {
    const renderer = view?.renderer
    if (!renderer || view?.isFixedLayout) return
    const scrolled = isScrolledFlow()
    const width = currentViewportWidth()
    const attrs: Record<string, string> = scrolled
      ? {
          margin: '0px',
          gap: '0%',
          'max-column-count': '1',
          flow: 'scrolled',
          'max-inline-size': '10000px',
        }
      : (() => {
          const effMargin = currentEffectiveMargin()
          const targetGapPx = doublePage.value ? Math.round(effMargin * 1.25) : effMargin
          const gapPct = Math.min(20, Math.max(2, (targetGapPx / Math.max(280, width)) * 100))
          const containerW = width * (1 - gapPct / 100)
          return {
            margin: '0px',
            gap: `${gapPct.toFixed(2)}%`,
            'max-column-count': doublePage.value ? '2' : '1',
            flow: 'paginated',
            'max-inline-size': doublePage.value
              ? `${Math.max(180, Math.floor(containerW / 2) - 1)}px`
              : '1480px',
          }
        })()
    let changed = false
    for (const [key, value] of Object.entries(attrs)) {
      if (renderer.getAttribute(key) !== value) {
        renderer.setAttribute(key, value)
        changed = true
      }
    }
    if ((changed || forceRender) && typeof renderer.render === 'function') {
      renderer.render()
    }
  }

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

  function saveCfi(cfi: string) {
    if (!file.value || !isFoliateFormat(file.value.format) || !cfi) return
    anchor = cfi
    visibleCfi.value = cfi
    saveReadingPosition(storageKeys.epubPosition(file.value.id), cfi)
  }

  function pinCurrentAnchor() {
    if (!view || !ready.value || turning.value || pinnedAnchor) return
    const rendererIsScrolled = view.renderer?.getAttribute?.('flow') === 'scrolled'
    if (rendererIsScrolled || isScrolledFlow()) {
      view.renderer?.syncLocation?.()
      pinnedAnchor = view.lastLocation?.cfi || anchor || visibleCfi.value || null
      return
    }
    pinnedAnchor = anchor || visibleCfi.value || view.lastLocation?.cfi || null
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
      if (pinnedAnchor) saveCfi(pinnedAnchor)
      else if (view?.lastLocation?.cfi && !reflowing.value) saveCfi(view.lastLocation.cfi)
    }, 350)
  }

  function readWindowScrollMetrics() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return null
    const root = document.scrollingElement || document.documentElement
    if (!root) return null
    const clientHeight = window.innerHeight || root.clientHeight || 0
    return {
      scrollTop: Math.max(0, window.scrollY ?? root.scrollTop ?? 0),
      scrollHeight: root.scrollHeight || 0,
      clientHeight,
    }
  }

  function updateScrollState(detectDirection = false) {
    if (!isScrolledFlow()) return
    const metrics = readWindowScrollMetrics()
    if (!metrics) return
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
        lastScrollTop = top
      }
    } else {
      lastScrollTop = top
      lastTrackedScrollTop = top
      const initialProgress = metrics.scrollHeight <= metrics.clientHeight ? 0 : progress
      trackSectionChars(currentSection.value, initialProgress, false)
    }
  }

  function handleWindowScroll() {
    if (!isScrolledFlow() || !ready.value) return
    onActivity()
    if (annotation.value) annotation.value = null
    if (!reflowing.value && !turning.value) {
      clearPinnedAnchor()
      updateScrollState(true)
    } else {
      updateScrollState(false)
    }
  }

  function bindWindowScroll() {
    if (windowScrollBound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    window.addEventListener('scroll', handleWindowScroll, { passive: true })
    windowScrollBound = true
  }

  function unbindWindowScroll() {
    if (!windowScrollBound || typeof window === 'undefined' || typeof window.removeEventListener !== 'function') return
    window.removeEventListener('scroll', handleWindowScroll)
    windowScrollBound = false
  }

  function paginatedMetrics() {
    const renderer = view?.renderer
    if (!renderer || view?.isFixedLayout || isScrolledFlow()) return null
    const rawPages = renderer.pages
    const rawPage = renderer.page
    if (typeof rawPages !== 'number' || !Number.isFinite(rawPages) || rawPages <= 0) return null
    const totalSpreads = Math.max(1, rawPages - 2)
    const spread = Math.min(totalSpreads, Math.max(1, typeof rawPage === 'number' && Number.isFinite(rawPage) ? rawPage : 1))
    const divisor = doublePage.value ? 2 : 1
    const totalPages = totalSpreads * divisor
    const startPage = (spread - 1) * divisor + 1
    const endPage = Math.min(totalPages, startPage + divisor - 1)
    return { spread, totalSpreads, startPage, endPage, totalPages }
  }

  function applyRelocate(detail: FoliateRelocateDetail, allowCount = false) {
    const idx = detail.section?.current
    if (typeof idx === 'number' && idx >= 0) {
      sectionIndex.value = idx
      currentSection.value = sectionKeyForIndex(idx)
    }
    if (detail.tocItem?.href) activeTocHref.value = detail.tocItem.href
    if (detail.cfi && !pinnedAnchor) {
      visibleCfi.value = detail.cfi
    }

    if (isScrolledFlow() && chapter.value) {
      atStart.value = !chapter.value.prev
      atEnd.value = !chapter.value.next
      position.value = chapter.value.position
      updateScrollState(false)
    } else if (view?.isFixedLayout) {
      const current = (detail.section?.current ?? 0) + 1
      const total = Math.max(1, detail.section?.total ?? book?.sections.length ?? 1)
      position.value = `${current} / ${total}`
      chapterProgress.value = safeChapterProgress(current, total)
      atStart.value = current <= 1
      atEnd.value = current >= total
    } else {
      const metrics = paginatedMetrics()
      const renderer = view?.renderer
      const startPage = metrics?.startPage ?? 1
      const endPage = metrics?.endPage ?? 1
      const totalPages = metrics?.totalPages ?? 1
      chapterProgress.value = safeChapterProgress(metrics?.spread ?? 1, metrics?.totalSpreads ?? 1)
      trackSectionChars(currentSection.value, safeChapterProgress(Math.max(0, startPage - 1), totalPages), allowCount)
      position.value = formatEpubPageRange(startPage, endPage, true, doublePage.value)
      atStart.value = typeof renderer?.atStart === 'boolean'
        ? renderer.atStart
        : (!chapter.value?.prev && startPage <= 1)
      atEnd.value = typeof renderer?.atEnd === 'boolean'
        ? renderer.atEnd
        : (!chapter.value?.next && endPage >= totalPages)
    }
    syncEpubVisibleFocusables(host.value, activeDocs(), !isScrolledFlow())
  }

  function flushPosition() {
    if (!file.value || !isFoliateFormat(file.value.format) || !ready.value || reflowing.value || turning.value) return
    const cfi = pinnedAnchor || view?.lastLocation?.cfi || visibleCfi.value || anchor
    if (cfi) saveCfi(cfi)
  }

  function prepareDocument(doc: Document, index: number) {
    docCleanups.get(doc)?.()
    applyThemeClass(doc, readerTheme.value)
    const face = loadedReaderFont(preferences.value.font)
    syncEpubFontFace(doc, preferences.value.font, face ?? undefined)

    const sectionKey = sectionKeyForIndex(index)
    if (sectionKey && !sectionCharCounts.has(sectionKey)) {
      const chars = countReadableChars(doc.body?.innerText || doc.body?.textContent || '')
      if (chars > 0) sectionCharCounts.set(sectionKey, chars)
    }
    if (book && sectionKey) prepareNoteReferences(doc, sectionKey)

    for (const anchorElement of doc.querySelectorAll<HTMLAnchorElement>('a[href]:not(.reader-noteref)')) {
      const raw = (anchorElement.getAttribute('href') || '').trim()
      if (!raw || raw === '#' || /^(?:javascript|vbscript):/i.test(raw)) {
        anchorElement.classList.add('reader-dead-link')
      }
    }

    enhanceEpubTypographyDom(doc, Boolean(view?.isFixedLayout))
    formatter.format(doc, preferences.value)

    const onDocPointerDown = (event: Event) => {
      if (!(event.target as Element | null)?.closest?.('a.reader-noteref')) onDismissPanels()
      onActivity()
    }
    const onDocDragStart = (event: Event) => {
      if ((event.target as Element | null)?.closest?.('img, svg, image, a')) event.preventDefault()
    }
    const onDocScroll = () => {
      annotation.value = null
      onActivity()
    }
    doc.addEventListener('pointerdown', onDocPointerDown, { passive: true })
    doc.addEventListener('dragstart', onDocDragStart)
    doc.addEventListener('keydown', onKeydown)
    doc.addEventListener('wheel', onWheel, { passive: false })
    doc.addEventListener('scroll', onDocScroll, { passive: true, capture: true })

    const unbindTouch = bindReaderTouchSurface({
      target: doc,
      resolvePoint: touch => viewportTouchPoint(touch, doc.defaultView?.frameElement?.getBoundingClientRect()),
      hasSelection: () => Boolean(doc.defaultView?.getSelection?.()?.toString()),
      getFlow: () => preferences.value.flow,
      hasOpenPanel: () => Boolean(hasOpenPanel?.()),
      onTurn: direction => { onEnterImmersive?.(); void turn(direction) },
      onToggleChrome,
    })

    docCleanups.set(doc, () => {
      doc.removeEventListener('pointerdown', onDocPointerDown)
      doc.removeEventListener('dragstart', onDocDragStart)
      doc.removeEventListener('keydown', onKeydown)
      doc.removeEventListener('wheel', onWheel)
      doc.removeEventListener('scroll', onDocScroll, { capture: true })
      unbindTouch()
    })

    syncEpubVisibleFocusables(host.value, [doc], !isScrolledFlow())
    if (face) void doc.fonts?.load?.(`${preferences.value.fontSize}px "${face.family}"`).catch(() => {})
  }

  function applyInPlaceTypography(isCurrent: () => boolean) {
    if (!isCurrent() || !view) return
    typographyFrame = 0
    applyStylesToRenderer()
    syncRendererLayoutAttributes(true)
    scheduleAnchorSettle(isCurrent)
  }

  function scheduleTypographyUpdate() {
    if (!view || !ready.value) return
    if (turning.value || reflowing.value) {
      scheduleLayout()
      return
    }
    pinCurrentAnchor()
    cancelAnimationFrame(typographyFrame)
    const isCurrent = beginPositionOperation()
    typographyFrame = requestAnimationFrame(() => applyInPlaceTypography(isCurrent))
  }

  function scheduleViewportLayout() {
    if (!ready.value || !host.value) return
    if (isScrolledFlow() && host.value.clientWidth === lastRenderedWidth) {
      updateScrollState(false)
      return
    }
    scheduleLayout()
  }

  function scheduleLayout() {
    if (!view || !ready.value) {
      onLayoutSettled()
      return
    }
    reflowing.value = true
    layoutDirty = true
    if (turning.value) return
    pinCurrentAnchor()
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
      while (layoutDirty && isCurrent() && !turning.value && view) {
        layoutDirty = false
        await updateLayout(isCurrent)
      }
    } finally {
      if (layoutRunningVersion === version) layoutRunningVersion = 0
      if (isCurrent() && !layoutDirty) {
        if (flowChangedDuringLayout) {
          flowChangedDuringLayout = false
          clearPinnedAnchor()
        }
        reflowing.value = false
        onLayoutSettled()
      }
    }
  }

  async function updateLayout(isCurrent: () => boolean) {
    if (!isCurrent() || !view) return
    const activeView = view
    const savedAnchor = pinnedAnchor || anchor || activeView.lastLocation?.cfi || ''
    try {
      const face = await ensureReaderFont(preferences.value.font, isCurrent)
      if (!isCurrent() || layoutDirty) return
      applyStylesToRenderer()
      await Promise.all(activeDocs().map(async doc => {
        if (face) await doc.fonts?.load?.(`${preferences.value.fontSize}px "${face.family}"`).catch(() => {})
        await doc.fonts?.ready
      }))
      if (!isCurrent() || layoutDirty || !host.value) return
      const flowChanged = activeView.renderer?.getAttribute('flow') !== (isScrolledFlow() ? 'scrolled' : 'paginated')
      if (flowChanged) flowChangedDuringLayout = true
      if (!isScrolledFlow() && typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
        window.scrollTo(0, 0)
      }
      syncRendererLayoutAttributes(true)
      lastRenderedWidth = host.value.clientWidth
      lastRenderedHeight = host.value.clientHeight
      if (savedAnchor) {
        await activeView.goTo(savedAnchor)
        if (!isCurrent() || layoutDirty) return
      }
      if (activeView.lastLocation) applyRelocate(activeView.lastLocation, false)
      if (savedAnchor) saveCfi(savedAnchor)
      else if (activeView.lastLocation?.cfi) saveCfi(activeView.lastLocation.cfi)
    } catch {
      if (isCurrent()) error.value = '排版未能完成，请重新打开这本书。'
    }
  }

  function dispose() {
    flushPosition()
    annotation.value = null
    generation++
    positionVersion++
    onLayoutSettled()
    cancelAnimationFrame(typographyFrame)
    typographyFrame = 0
    clearTimeout(structuralTimer)
    clearPinnedAnchor()
    flowChangedDuringLayout = false
    layoutRunningVersion = 0
    layoutDirty = false
    unbindWindowScroll()
    for (const doc of activeDocs()) docCleanups.get(doc)?.()
    try { view?.close() } catch { /* ignore cleanup error */ }
    view?.remove()
    try { book?.destroy?.() } catch { /* ignore cleanup error */ }
    view = undefined
    book = undefined
    formatter = new EpubTextFormatter()
    sectionCharCounts.clear()
    sectionProgress.clear()
    sectionIndex.value = undefined
    activeTocHref.value = undefined
    anchor = ''
    lastScrollTop = 0
    lastTrackedScrollTop = 0
    lastRenderedWidth = 0
    lastRenderedHeight = 0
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
    for (const doc of activeDocs()) applyThemeClass(doc, value)
    view?.renderer?.setStyles?.(buildStyles())
  })

  watch(file, async currentFile => {
    dispose()
    if (!currentFile || !isFoliateFormat(currentFile.format)) return
    const current = generation
    const isCurrentBook = () => current === generation && currentFile === file.value
    loading.value = true
    error.value = ''
    try {
      await nextTick()
      const [{ book: openedBook, view: openedView }] = await Promise.all([
        openBook(currentFile.blob),
        ensureReaderFont(preferences.value.font, isCurrentBook),
      ])
      if (!isCurrentBook() || !host.value) {
        openedBook.destroy?.()
        return
      }
      book = openedBook
      view = openedView
      host.value.replaceChildren(openedView)
      lastRenderedWidth = host.value.clientWidth
      lastRenderedHeight = host.value.clientHeight

      openedView.addEventListener('load', (event: Event) => {
        if (!isCurrentBook()) return
        const { doc, index } = (event as CustomEvent<{ doc: Document; index: number }>).detail
        prepareDocument(doc, index)
      })
      openedView.addEventListener('relocate', (event: Event) => {
        if (!isCurrentBook() || turning.value || reflowing.value) return
        const detail = (event as CustomEvent<FoliateRelocateDetail>).detail
        applyRelocate(detail, false)
        if (ready.value && !pinnedAnchor && detail.cfi) saveCfi(detail.cfi)
      })
      openedView.addEventListener('external-link', (event: Event) => {
        event.preventDefault()
        const { href } = (event as CustomEvent<{ a: HTMLAnchorElement; href: string }>).detail
        if (/^https?:\/\//i.test(href)) window.open(href, '_blank', 'noopener,noreferrer')
      })
      openedView.addEventListener('link', (event: Event) => {
        event.preventDefault()
        const { a, href } = (event as CustomEvent<{ a: HTMLAnchorElement; href: string }>).detail
        if (a?.classList?.contains('reader-noteref')) {
          const doc = a.ownerDocument
          const idx = sectionIndex.value ?? 0
          void annotations.show(a, doc, idx, href, book)
          return
        }
        if (a?.classList?.contains('reader-dead-link') || !href) return
        onDismissPanels()
        void navigate(href)
      })

      await openedView.open(openedBook)
      if (!isCurrentBook()) return

      syncRendererLayoutAttributes(false)
      applyStylesToRenderer()

      const normalizedToc = normalizeFoliateToc(openedBook.toc)
      toc.value = ensureUsableEpubToc(
        normalizedToc,
        openedBook.sections.map((section, index) => String(section.id ?? index)),
      )

      const saved = readStorage(storageKeys.epubPosition(currentFile.id))
      try {
        await openedView.init({ lastLocation: saved || undefined, showTextStart: !saved })
        if (isCurrentBook() && !openedView.lastLocation) {
          await openedView.goTo(0)
        }
      } catch {
        if (!isCurrentBook()) return
        await openedView.goTo(0)
      }
      if (!isCurrentBook()) return

      bindWindowScroll()
      ready.value = true
      if (openedView.lastLocation) {
        applyRelocate(openedView.lastLocation, false)
        if (openedView.lastLocation.cfi) saveCfi(openedView.lastLocation.cfi)
      }
      await nextTick()
      if (!isCurrentBook()) return
      updateScrollState(false)
      if (host.value.clientWidth !== lastRenderedWidth || (!isScrolledFlow() && host.value.clientHeight !== lastRenderedHeight)) {
        scheduleLayout()
      }
    } catch (cause) {
      if (isCurrentBook()) {
        error.value = `无法打开：${cause instanceof Error ? cause.message : '格式解析失败'}。可返回书架下载原文件。`
      }
    } finally {
      if (isCurrentBook()) loading.value = false
    }
  }, { immediate: true })

  async function move(target: { href: string } | { direction: 'next' | 'prev' }) {
    if (!view || !ready.value) return false
    const activeView = view
    const isCurrent = beginPositionOperation()
    if (typographyFrame) reflowing.value = true
    cancelAnimationFrame(typographyFrame)
    typographyFrame = 0
    clearTimeout(structuralTimer)
    clearPinnedAnchor()
    layoutDirty = false
    turning.value = true
    error.value = ''
    const prevSectionKey = currentSection.value
    try {
      if ('href' in target) {
        const directIndex = book?.sections.findIndex((section, index) => String(section.id ?? index) === target.href)
        const navTarget = directIndex !== undefined && directIndex >= 0 && !target.href.includes('#')
          ? directIndex
          : target.href
        await activeView.goTo(navTarget)
        if (!isCurrent()) return false
        if (isScrolledFlow() && !target.href.includes('#')) {
          if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') window.scrollTo(0, 0)
          lastScrollTop = 0
          lastTrackedScrollTop = 0
        }
      } else {
        await (target.direction === 'next' ? activeView.next() : activeView.prev())
      }
      if (!isCurrent()) return false
      const location = activeView.lastLocation
      if (location) {
        const nextSectionKey = sectionKeyForIndex(location.section?.current)
        const forwardTurn = 'direction' in target && target.direction === 'next'
        if (forwardTurn && prevSectionKey && nextSectionKey && nextSectionKey !== prevSectionKey) {
          trackSectionChars(prevSectionKey, 1, true)
        }
        applyRelocate(location, forwardTurn && nextSectionKey === prevSectionKey)
        if (location.cfi) saveCfi(location.cfi)
      }
      if ('direction' in target && typeof matchMedia === 'function' && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        host.value?.animate?.([{ opacity: .72 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' })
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
