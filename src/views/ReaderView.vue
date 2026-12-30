<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { ArrowLeft, ChevronLeft, ChevronRight, Clock3, Columns2, List, LoaderCircle, Maximize2, Minimize2, Moon, Palette, PanelLeft, Pause, Sun, Type } from '@lucide/vue'
import { publicItems } from '../catalog.ts'
import ReaderAnnotationPopover from '../components/reader/ReaderAnnotationPopover.vue'
import ReaderSettingsPanel from '../components/reader/ReaderSettingsPanel.vue'
import ReaderTocPanel from '../components/reader/ReaderTocPanel.vue'
import { useEpubReader } from '../composables/useEpubReader.ts'
import { useReaderMotion } from '../composables/useReaderMotion.ts'
import { useReaderPreferences } from '../composables/useReaderPreferences.ts'
import { useReadingSession } from '../composables/useReadingSession.ts'
import { restoreSiteThemeColor, syncBrowserThemeColor } from '../composables/useTheme.ts'
import { formatPageTitle } from '../config/site.ts'
import { createBookCatalog } from '../domain/book-display.ts'
import { isFoliateFormat } from '../domain/ebook-file.ts'
import type { PrivateBook } from '../domain/ebook-file.ts'
import type { MediaItem } from '../domain/library.ts'
import { WheelPagination } from '../domain/reader-gestures.ts'
import { usesDoublePage } from '../domain/reader-layout.ts'
import type { PageLayout } from '../domain/reader-layout.ts'
import { formatReadingText } from '../domain/reader-text.ts'
import { localDay, readingDuration, readingDurationParts } from '../domain/reading.ts'
import { getPrivateBook } from '../storage/private-books.ts'
import { recordReadingChars } from '../storage/reading-log.ts'
import { listUserEntries } from '../storage/user-entries.ts'

const PdfDocument = defineAsyncComponent(() => import('../components/reader/PdfDocument.vue'))

const route = useRoute()
const router = useRouter()
const file = ref<PrivateBook | null>(null)
const userEntries = ref<MediaItem[]>([])
const bookLoading = ref(true)
const bookError = ref('')
const pdfReady = ref(false)
const host = ref<HTMLElement>()
const stage = ref<HTMLElement>()
const pdfReader = ref<InstanceType<typeof PdfDocument>>()
const stageWidth = ref(0)
const compactQuery = window.matchMedia('(max-width: 600px), (max-height: 500px) and (any-pointer: coarse)')
const touchImmersiveQuery = window.matchMedia('(hover: none) and (pointer: coarse)')
const compactViewport = ref(compactQuery.matches)
const immersiveCapable = ref(compactQuery.matches || touchImmersiveQuery.matches)
const tocOpen = ref(false)
const settingsOpen = ref(false)
const settingsTab = ref<'type' | 'theme'>('type')
const chromeHidden = ref(immersiveCapable.value)
const isFullscreen = ref(false)
let enteredFullscreenByReader = false
const docAny = document as Document & { webkitFullscreenEnabled?: boolean; webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => Promise<void> | void }
const fullscreenSupported = Boolean(document.fullscreenEnabled || docAny.webkitFullscreenEnabled)
function syncFullscreenState() {
  isFullscreen.value = Boolean(document.fullscreenElement || docAny.webkitFullscreenElement)
  if (!isFullscreen.value) enteredFullscreenByReader = false
}
async function exitReaderFullscreen(onlyOwn = false) {
  const active = document.fullscreenElement || docAny.webkitFullscreenElement
  if (!active || (onlyOwn && active !== document.documentElement)) return
  try {
    await (document.fullscreenElement ? document.exitFullscreen() : docAny.webkitExitFullscreen?.())
  } catch { /* ignore */ }
  enteredFullscreenByReader = false
}
async function toggleFullscreen() {
  if (document.fullscreenElement || docAny.webkitFullscreenElement) return exitReaderFullscreen()
  const root = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void }
  try {
    await (root.requestFullscreen ? root.requestFullscreen() : root.webkitRequestFullscreen?.())
    enteredFullscreenByReader = true
  } catch { /* Browser rejected fullscreen request; keep normal reading view. */ }
}
const {
  preferences,
  lineHeightPercent,
  weightChoices,
  readerTheme,
  palette,
  appearance,
  updatePreferences,
  toggleTheme,
  followSystem,
  resetPreferences,
  useComfortableTypography,
} = useReaderPreferences()

const catalog = computed(() => createBookCatalog(publicItems, userEntries.value))
const title = computed(() => file.value ? catalog.value.describe(file.value).title : '阅读')
const headingTitle = computed(() => formatReadingText(title.value, preferences.value).text)
const doublePage = computed(() => usesDoublePage(
  preferences.value.pages,
  stageWidth.value,
  file.value?.format === 'pdf' ? 'paginated' : preferences.value.flow,
))

watch(title, value => { document.title = formatPageTitle(value) }, { immediate: true })
watch(() => file.value?.format, format => {
  if (format === 'pdf') settingsTab.value = 'theme'
})
watch([palette, compactViewport], ([currentPalette, compact]) => {
  syncBrowserThemeColor(compact ? currentPalette.paper : currentPalette.canvas)
}, { immediate: true })

const previousLabel = computed(() => preferences.value.flow === 'paginated' ? '上一页' : '上一章')
const nextLabel = computed(() => preferences.value.flow === 'paginated' ? '下一页' : '下一章')
const wheel = new WheelPagination()
const { changeLayout } = useReaderMotion(() => stage.value)
const layoutWaiters = new Set<() => void>()
function finishLayout() {
  layoutWaiters.forEach(resolve => resolve())
  layoutWaiters.clear()
}
function waitForLayoutSettled(timeout = 1500) {
  return new Promise<void>(resolve => {
    let timer: ReturnType<typeof setTimeout>
    const settle = () => {
      clearTimeout(timer)
      layoutWaiters.delete(settle)
      resolve()
    }
    timer = setTimeout(settle, timeout)
    layoutWaiters.add(settle)
  })
}

let lastPanelDismissedByPointer = 0

function closePanels(fromPointer = false) {
  if (fromPointer && (settingsOpen.value || tocOpen.value || Boolean(epub.annotation.value))) {
    lastPanelDismissedByPointer = performance.now()
  }
  settingsOpen.value = false
  tocOpen.value = false
  epub.clearAnnotation()
}

function dismissPanels(event: PointerEvent) {
  if (!(event.target as Element | null)?.closest?.('.reader-settings, .reader-toc, .reader-annotation, [data-reader-trigger]')) {
    closePanels(true)
  }
}

let pendingChars = 0
let charFlushTimer: ReturnType<typeof setTimeout> | undefined
function flushPendingChars() {
  clearTimeout(charFlushTimer)
  charFlushTimer = undefined
  if (!pendingChars || !file.value?.id) return
  const bookId = file.value.id
  const batch = pendingChars
  pendingChars = 0
  void recordReadingChars(bookId, localDay(Date.now()), batch).catch(cause => {
    pendingChars += batch
    timerError.value = cause instanceof Error ? cause.message : '阅读字数未能保存'
  })
}

const isScrolledDoc = computed(() => isFoliateFormat(file.value?.format) && preferences.value.flow === 'scrolled-doc')

function toggleReaderChrome(fromKeyboard = false) {
  if (!fromKeyboard && performance.now() - lastPanelDismissedByPointer < 250) return
  if (immersiveCapable.value && readerReady.value) {
    chromeHidden.value = !chromeHidden.value
  }
}

function enterImmersiveFromReading() {
  if (immersiveCapable.value && readerReady.value && !tocOpen.value && !settingsOpen.value) {
    chromeHidden.value = true
  }
}

const epub = useEpubReader({
  file,
  host,
  preferences,
  readerTheme,
  doublePage,
  onActivity: () => readingActivity(),
  onKeydown: readKey,
  onWheel: readWheel,
  onDismissPanels: () => closePanels(true),
  onAnnotationOpen: () => { settingsOpen.value = false; tocOpen.value = false },
  onLayoutSettled: finishLayout,
  onToggleChrome: () => toggleReaderChrome(false),
  onEnterImmersive: enterImmersiveFromReading,
  canCountChars: () => !timerPaused.value && document.visibilityState === 'visible',
  onReadChars: chars => {
    if (!file.value?.id || chars <= 0) return
    pendingChars += chars
    if (!charFlushTimer) charFlushTimer = setTimeout(flushPendingChars, 10_000)
  },
  hasOpenPanel: () => settingsOpen.value || tocOpen.value || Boolean(epub.annotation.value),
  getTopInset: () => immersiveCapable.value ? 12 : 52,
})

const readerReady = computed(() => file.value?.format === 'pdf' ? pdfReady.value : epub.ready.value)
const isLoading = computed(() => bookLoading.value || (isFoliateFormat(file.value?.format) && epub.loading.value))
const activeError = computed(() => bookError.value || epub.error.value)
const showChrome = computed(() =>
  !immersiveCapable.value
  || !chromeHidden.value
  || tocOpen.value
  || settingsOpen.value
  || isLoading.value
  || Boolean(activeError.value),
)
watch(immersiveCapable, capable => { if (!capable) chromeHidden.value = false })
const { elapsed: sessionTime, paused: timerPaused, error: timerError, activity: readingActivity } =
  useReadingSession(computed(() => file.value?.id || null), readerReady)
const timerParts = computed(() => readingDurationParts(sessionTime.value))

let loadToken = 0
async function loadBook(bookId: string) {
  const current = ++loadToken
  file.value = null
  pdfReady.value = false
  bookError.value = ''
  tocOpen.value = false
  settingsOpen.value = false
  chromeHidden.value = immersiveCapable.value
  finishLayout()
  bookLoading.value = true
  try {
    const [stored, entries] = await Promise.all([getPrivateBook(bookId), listUserEntries().catch(() => [])])
    if (current !== loadToken) return
    userEntries.value = entries
    if (!stored) bookError.value = '当前设备还没有这本书，请先导入。'
    else if (stored.trashed) bookError.value = '这本书已移出，请先在电子书架恢复。'
    else file.value = stored
  } catch (cause) {
    if (current === loadToken) bookError.value = cause instanceof Error ? cause.message : '电子书无法读取'
  } finally {
    if (current === loadToken) bookLoading.value = false
  }
}

watch(() => String(route.params.bookId || ''), bookId => { void loadBook(bookId) }, { immediate: true })

function leaveReader() {
  if (router.options.history.state.back) router.back()
  else void router.replace({ name: 'library' })
}

function setPages(pages: PageLayout) {
  if (preferences.value.pages === pages) return
  updatePreferences({ pages })
}

function handleUpdatePreferences(patch: Partial<typeof preferences.value>) {
  const changesFlow = patch.flow !== undefined && patch.flow !== preferences.value.flow
  if (!changesFlow || !isFoliateFormat(file.value?.format) || !readerReady.value) {
    updatePreferences(patch)
    return
  }
  epub.pinCurrentAnchor()
  void changeLayout(async () => {
    const settled = waitForLayoutSettled()
    updatePreferences(patch)
    await settled
  })
}

function handleResetPreferences() {
  const changesFlow = preferences.value.flow !== 'paginated'
  if (!changesFlow || !isFoliateFormat(file.value?.format) || !readerReady.value) {
    resetPreferences(stageWidth.value)
    return
  }
  epub.pinCurrentAnchor()
  void changeLayout(async () => {
    const settled = waitForLayoutSettled()
    resetPreferences(stageWidth.value)
    await settled
  })
}

function togglePages() {
  setPages(doublePage.value ? 'single' : 'double')
}

function toggleToc() {
  tocOpen.value = !tocOpen.value
  settingsOpen.value = false
  epub.clearAnnotation()
}

function toggleSettings() {
  settingsOpen.value = !settingsOpen.value
  tocOpen.value = false
  epub.clearAnnotation()
  if (!isFoliateFormat(file.value?.format)) settingsTab.value = 'theme'
}

async function selectChapter(href: string) {
  if (await epub.navigate(href)) tocOpen.value = false
}

async function turn(direction: 'next' | 'prev', fromReading = false) {
  epub.clearAnnotation()
  if (fromReading) enterImmersiveFromReading()
  if (file.value?.format === 'pdf') {
    pdfReader.value?.turn(direction)
    return
  }
  await epub.turn(direction)
}

function readKey(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    if (tocOpen.value || settingsOpen.value || epub.annotation.value) {
      closePanels()
    } else if (immersiveCapable.value && readerReady.value) {
      toggleReaderChrome(true)
    }
    return
  }
  if (tocOpen.value || settingsOpen.value || epub.annotation.value || (event.target as Element | null)?.closest?.('input, select, textarea, [contenteditable="true"]')) return
  if (['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown'].includes(event.key)) {
    event.preventDefault()
    void turn(['ArrowLeft', 'PageUp'].includes(event.key) ? 'prev' : 'next', true)
  }
}

function readWheel(event: WheelEvent) {
  if (!readerReady.value || event.ctrlKey || event.metaKey || tocOpen.value || settingsOpen.value) return
  if (isFoliateFormat(file.value?.format) && preferences.value.flow !== 'paginated') return
  if (file.value?.format === 'pdf' && pdfReader.value?.canScrollWheel(event)) return
  event.preventDefault()
  readingActivity()
  const dominant = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX
  const delta = dominant * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? (stage.value?.clientHeight || 0) : 1)
  const direction = wheel.push(delta, performance.now())
  if (direction) void turn(direction, true)
}

let stageObserver: ResizeObserver | undefined
function handleViewportChange() {
  compactViewport.value = compactQuery.matches
  immersiveCapable.value = compactQuery.matches || touchImmersiveQuery.matches
  if (!stage.value) return
  stageWidth.value = stage.value.clientWidth
  epub.clearAnnotation()
  if (isFoliateFormat(file.value?.format)) epub.scheduleViewportLayout()
}

function handlePageHideOrBlur() {
  epub.flushPosition()
  flushPendingChars()
}
function handleVisibilityChange() {
  if (document.visibilityState === 'hidden') handlePageHideOrBlur()
}

onMounted(() => {
  window.scrollTo(0, 0)
  syncFullscreenState()
  document.addEventListener('fullscreenchange', syncFullscreenState)
  document.addEventListener('webkitfullscreenchange', syncFullscreenState)
  document.addEventListener('visibilitychange', handleVisibilityChange)
  window.addEventListener('pagehide', handlePageHideOrBlur)
  window.addEventListener('keydown', readKey)
  window.addEventListener('orientationchange', handleViewportChange)
  window.visualViewport?.addEventListener('resize', handleViewportChange)
  compactQuery.addEventListener('change', handleViewportChange)
  touchImmersiveQuery.addEventListener('change', handleViewportChange)
  handleViewportChange()
  stageObserver = new ResizeObserver(handleViewportChange)
  if (stage.value) stageObserver.observe(stage.value)
  if (host.value) stageObserver.observe(host.value)
})

onBeforeUnmount(() => {
  loadToken++
  handlePageHideOrBlur()
  compactQuery.removeEventListener('change', handleViewportChange)
  touchImmersiveQuery.removeEventListener('change', handleViewportChange)
  document.removeEventListener('fullscreenchange', syncFullscreenState)
  document.removeEventListener('webkitfullscreenchange', syncFullscreenState)
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  window.removeEventListener('pagehide', handlePageHideOrBlur)
  window.removeEventListener('keydown', readKey)
  window.removeEventListener('orientationchange', handleViewportChange)
  window.visualViewport?.removeEventListener('resize', handleViewportChange)
  stageObserver?.disconnect()
  finishLayout()
  if (enteredFullscreenByReader) void exitReaderFullscreen(true)
  restoreSiteThemeColor()
})
</script>

<template>
  <main class="reader-view" :class="{ 'reader-view--immersive': !showChrome, 'reader-view--scrolled': isScrolledDoc, 'reader-view--overlay-chrome': immersiveCapable }" :data-reader-theme="readerTheme" :data-reader-font="preferences.font" :style="appearance" aria-labelledby="reader-title" @pointerdown.capture="dismissPanels">
    <div class="reader-shell" @pointerdown.passive="readingActivity" @scroll.capture.passive="readingActivity">
      <div v-if="isFoliateFormat(file?.format) && preferences.flow === 'paginated'" class="reader-progress" aria-hidden="true">
        <div :style="{ width: (epub.chapterProgress.value * 100) + '%' }"></div>
      </div>
      <header class="reader-heading" :class="{ 'is-hidden': !showChrome }" :aria-hidden="!showChrome" :inert="!showChrome">
        <button class="icon-button reader-back" aria-label="返回" title="返回" @click="leaveReader"><ArrowLeft :size="18" :stroke-width="1.5" /></button>
        <h1 id="reader-title">{{ headingTitle }}</h1>
        <button v-if="file" class="reader-timer" :aria-label="timerPaused ? '开始阅读计时' : '暂停阅读计时'" :data-tooltip="timerError || `本次 ${readingDuration(sessionTime)}，${timerPaused ? '点击继续' : '点击暂停'}`" :aria-pressed="!timerPaused" @click="timerPaused = !timerPaused">
          <Pause v-if="timerPaused" :size="14" /><Clock3 v-else :size="14" /><span v-for="part in timerParts" :key="part.unit" class="reader-time-part"><b>{{ part.value }}</b><small>{{ part.unit }}</small></span>
        </button>
        <button v-if="file && stageWidth >= 640" class="icon-button reader-layout-button" :aria-label="doublePage ? '切换为单页' : '切换为双页'" :title="doublePage ? '单页' : '双页'" :disabled="isFoliateFormat(file.format) && preferences.flow !== 'paginated'" @click="togglePages"><PanelLeft v-if="doublePage" :size="19" /><Columns2 v-else :size="19" /></button>
        <button v-if="file && fullscreenSupported" class="icon-button" :aria-label="isFullscreen ? '退出全屏' : '全屏阅读'" :title="isFullscreen ? '退出全屏' : '全屏阅读'" @click="toggleFullscreen"><Minimize2 v-if="isFullscreen" :size="17" /><Maximize2 v-else :size="17" /></button>
      </header>

      <p v-if="isLoading" class="reader-message"><LoaderCircle class="spin" :size="18" />正在打开…</p>
      <div v-if="activeError" class="reader-message form-error" role="alert">
        <span>{{ activeError }}</span>
        <RouterLink v-if="!file" class="text-button" to="/library">前往电子书架</RouterLink>
      </div>

      <div v-if="tocOpen || settingsOpen" class="reader-panel-backdrop" aria-hidden="true" @pointerdown.prevent="closePanels(true)"></div>
      <ReaderTocPanel :open="tocOpen" :items="epub.flatToc.value" :current-chapter="epub.currentChapter.value" :chapter-progress="epub.chapterProgress.value" @close="tocOpen = false" @select="selectChapter" />

      <div ref="stage" class="reader-stage" :class="{ 'reader-stage--double': doublePage, 'reader-stage--scrolled': isScrolledDoc, 'reader-stage--opening': !readerReady }" :aria-busy="!readerReady || epub.reflowing.value" @wheel="readWheel">
        <button v-if="isFoliateFormat(file?.format) && preferences.flow === 'paginated'" class="reader-edge reader-edge--prev" aria-label="左侧上一页" title="上一页 ←" :disabled="!readerReady || epub.turning.value || epub.reflowing.value || epub.atStart.value" @click="turn('prev', true)"><ChevronLeft :size="24" /></button>
        <PdfDocument v-if="file?.format === 'pdf'" ref="pdfReader" :key="file.id" :file="file.blob" :book-id="file.id" :night="palette.dark" :spread="doublePage" :chrome-visible="showChrome" @ready="pdfReady = true" @rendered="finishLayout" @toggle-chrome="toggleReaderChrome" />
        <div v-show="isFoliateFormat(file?.format)" class="reader-page" @pointerdown="settingsOpen = false; tocOpen = false">
          <div ref="host" class="epub-viewer"></div>
          <div v-if="isScrolledDoc && readerReady" class="reader-chapter-end">
            <span class="reader-chapter-end__hint">{{ epub.atEnd.value ? '已读完最后一章' : '本章完' }}</span>
            <button v-if="!epub.atEnd.value" class="reader-chapter-next" :disabled="epub.turning.value" @click="turn('next')">
              <span>{{ epub.nextChapterLabel.value }}</span><ChevronRight :size="15" />
            </button>
          </div>
        </div>
        <button v-if="isFoliateFormat(file?.format) && preferences.flow === 'paginated'" class="reader-edge reader-edge--next" aria-label="右侧下一页" title="下一页 →" :disabled="!readerReady || epub.turning.value || epub.reflowing.value || epub.atEnd.value" @click="turn('next', true)"><ChevronRight :size="24" /></button>
      </div>

      <ReaderAnnotationPopover :annotation="epub.annotation.value" @close="epub.clearAnnotation()" />

      <ReaderSettingsPanel
        v-model:tab="settingsTab"
        :open="settingsOpen"
        :format="file?.format"
        :stage-width="stageWidth"
        :preferences="preferences"
        :line-height-percent="lineHeightPercent"
        :weight-choices="weightChoices"
        @close="settingsOpen = false"
        @reset="handleResetPreferences"
        @comfortable="useComfortableTypography(stageWidth)"
        @update-preferences="handleUpdatePreferences"
        @follow-system="followSystem"
        @set-pages="setPages"
      />

      <footer v-if="file" class="reader-bottom-bar" :class="{ 'is-hidden': !showChrome }" :aria-hidden="!showChrome" :inert="!showChrome">
        <button v-if="isFoliateFormat(file.format)" class="icon-button" data-reader-trigger aria-label="目录" title="目录" :aria-expanded="tocOpen" @click="toggleToc"><List :size="21" /></button>
        <div v-if="isFoliateFormat(file.format)" class="reader-pagination">
          <button class="icon-button" :aria-label="previousLabel" :title="previousLabel" :disabled="!readerReady || epub.turning.value || epub.reflowing.value || epub.atStart.value" @click="turn('prev')"><ChevronLeft :size="18" :stroke-width="1.5" /></button>
          <span aria-label="章节页码">{{ preferences.flow === 'scrolled-doc' ? `${epub.position.value} · ${Math.round(epub.chapterProgress.value * 100)}%` : epub.position.value }}</span>
          <button class="icon-button" :aria-label="nextLabel" :title="nextLabel" :disabled="!readerReady || epub.turning.value || epub.reflowing.value || epub.atEnd.value" @click="turn('next')"><ChevronRight :size="18" :stroke-width="1.5" /></button>
        </div>
        <div class="reader-end-actions">
          <button class="icon-button" :aria-label="palette.dark ? '日间阅读' : '夜间阅读'" :title="palette.dark ? '日间' : '夜间'" @click="toggleTheme"><Sun v-if="palette.dark" :size="19" /><Moon v-else :size="19" /></button>
          <button class="icon-button" data-reader-trigger aria-label="阅读设置" title="阅读设置" :aria-expanded="settingsOpen" @click="toggleSettings"><Type v-if="isFoliateFormat(file.format)" :size="22" /><Palette v-else :size="21" /></button>
        </div>
      </footer>
    </div>
  </main>
</template>
