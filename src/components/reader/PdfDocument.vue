<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight, Minus, Plus, Scan, ArrowLeftRight, Palette, LoaderCircle } from '@lucide/vue'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist'
import { adjacentPdfPage, normalizePdfPage } from '../../domain/reader-layout.ts'
import { openPdfDocument } from '../../infrastructure/pdf-runtime.ts'
import { readStorage, saveReadingPosition, storageKeys } from '../../storage/browser-storage.ts'

const props = defineProps<{ file: Blob; bookId: string; night: boolean; spread: boolean; chromeVisible?: boolean }>()
const emit = defineEmits<{ ready: []; rendered: []; toggleChrome: [] }>()
const viewport = ref<HTMLElement>()
const canvas = ref<HTMLCanvasElement>()
const secondCanvas = ref<HTMLCanvasElement>()
const pageNumber = ref(1)
const pages = ref(0)
const zoom = ref(1)
const fit = ref<'width' | 'page'>('page')
const originalColors = ref(false)
const busy = ref(true)
const error = ref('')
const lastPage = computed(() => Math.min(pages.value, pageNumber.value + (props.spread ? 1 : 0)))
const canPrev = computed(() => !busy.value && pageNumber.value > 1)
const canNext = computed(() => !busy.value && lastPage.value < pages.value)

let pdf: PDFDocumentProxy | undefined
let loadingTask: PDFDocumentLoadingTask | undefined
let rendering: RenderTask[] = []
let observer: ResizeObserver | undefined
let frame = 0
let version = 0
let disposed = false

async function renderPage() {
  cancelAnimationFrame(frame)
  frame = 0
  if (!pdf || !canvas.value || !secondCanvas.value || !viewport.value || disposed) return
  const current = ++version
  busy.value = true
  error.value = ''
  let sheets: PDFPageProxy[] = []
  try {
    const previous = rendering
    previous.forEach(task => task.cancel())
    await Promise.all(previous.map(task => task.promise.catch(cause => {
      if ((cause as Error).name !== 'RenderingCancelledException') throw cause
    })))
    if (current !== version || disposed || !pdf || !viewport.value) return
    const numbers = lastPage.value > pageNumber.value ? [pageNumber.value, lastPage.value] : [pageNumber.value]
    if (numbers.length === 1 && secondCanvas.value) {
      secondCanvas.value.width = 0
      secondCanvas.value.height = 0
      secondCanvas.value.style.width = '0px'
      secondCanvas.value.style.height = '0px'
    }
    sheets = await Promise.all(numbers.map(number => pdf!.getPage(number)))
    if (current !== version || disposed || !viewport.value || !canvas.value || !secondCanvas.value) return
    const originals = sheets.map(page => page.getViewport({ scale: 1 }))
    const gap = sheets.length === 2 ? 16 : 0
    const availableWidth = Math.max(120, viewport.value.clientWidth - 32 - gap)
    const availableHeight = Math.max(120, viewport.value.clientHeight - 32)
    const widthScale = availableWidth / originals.reduce((sum, page) => sum + page.width, 0)
    const pageScale = Math.min(widthScale, availableHeight / Math.max(...originals.map(page => page.height)))
    const scale = Math.max(0.1, (fit.value === 'width' ? widthScale : pageScale) * zoom.value)
    const ratio = Math.min(devicePixelRatio, 2)
    const canvases = [canvas.value, secondCanvas.value]
    rendering = sheets.map((page, index) => {
      const target = canvases[index]
      const size = page.getViewport({ scale })
      target.width = Math.ceil(size.width * ratio)
      target.height = Math.ceil(size.height * ratio)
      target.style.width = `${size.width}px`
      target.style.height = `${size.height}px`
      return page.render({ canvas: target, viewport: size, transform: [ratio, 0, 0, ratio, 0, 0] })
    })
    await Promise.all(rendering.map(task => task.promise))
  } catch (cause) {
    if (current === version && !disposed && (cause as Error).name !== 'RenderingCancelledException') {
      error.value = cause instanceof Error ? cause.message : '这一页无法显示'
    }
  } finally {
    sheets.forEach(page => page.cleanup())
    if (current === version && !disposed) {
      busy.value = false
      emit('rendered')
    }
  }
}

function scheduleRender() {
  if (!pdf || disposed) return
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(() => { void renderPage() })
}

function resize(delta: number) {
  zoom.value = Math.max(.5, Math.min(3, zoom.value + delta))
}

function turn(direction: 'next' | 'prev') {
  if (direction === 'next' ? !canNext.value : !canPrev.value) return
  pageNumber.value = adjacentPdfPage(pageNumber.value, pages.value, props.spread, direction)
  viewport.value?.scrollTo(0, 0)
}

function canScrollWheel(event: WheelEvent) {
  const element = viewport.value
  if (!element) return false
  if (Math.abs(event.deltaX) > Math.abs(event.deltaY) && element.scrollWidth > element.clientWidth + 1) return true
  return event.deltaY < 0 ? element.scrollTop > 1 : element.scrollTop + element.clientHeight < element.scrollHeight - 1
}

function jump(event: Event) {
  const input = event.target as HTMLInputElement
  pageNumber.value = normalizePdfPage(input.value, pages.value)
  input.value = String(pageNumber.value)
}

let sheetPointer: { id: number; x: number; y: number; at: number } | null = null
function onSheetPointerDown(event: PointerEvent) {
  if (!event.isPrimary || (event.pointerType !== 'touch' && event.button !== 0)) { sheetPointer = null; return }
  if ((event.target as Element | null)?.closest?.('a, button, input, select, textarea, [role="button"]')) { sheetPointer = null; return }
  sheetPointer = { id: event.pointerId, x: event.clientX, y: event.clientY, at: performance.now() }
}
function onSheetPointerUp(event: PointerEvent) {
  const tap = sheetPointer
  sheetPointer = null
  if (!tap || tap.id !== event.pointerId) return
  if (globalThis.getSelection?.()?.toString()) return
  if (performance.now() - tap.at < 350 && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) <= 10) {
    emit('toggleChrome')
  }
}
function onSheetPointerCancel() {
  sheetPointer = null
}

defineExpose({ turn, canScrollWheel })

watch([pageNumber, zoom, fit, () => props.spread], scheduleRender, { flush: 'post' })
watch(pageNumber, value => {
  if (pages.value > 0) saveReadingPosition(storageKeys.pdfPage(props.bookId), String(value))
})

onMounted(async () => {
  observer = new ResizeObserver(scheduleRender)
  if (viewport.value) observer.observe(viewport.value)
  try {
    if (disposed) return
    loadingTask = openPdfDocument(props.file)
    pdf = await loadingTask.promise
    if (disposed) return
    pages.value = pdf.numPages
    pageNumber.value = normalizePdfPage(readStorage(storageKeys.pdfPage(props.bookId)), pages.value)
    await nextTick()
    await renderPage()
    if (!error.value && !disposed) emit('ready')
  } catch (cause) {
    if (!disposed) {
      error.value = cause instanceof Error ? cause.message : 'PDF 无法打开'
      busy.value = false
    }
  }
})

onBeforeUnmount(() => {
  disposed = true
  version++
  observer?.disconnect()
  cancelAnimationFrame(frame)
  rendering.forEach(task => task.cancel())
  pdf = undefined
  void loadingTask?.destroy().catch(() => {})
})
</script>

<template>
  <div class="pdf-document" :class="{ 'pdf-document--immersive': chromeVisible === false }">
    <div class="pdf-toolbar" :aria-hidden="chromeVisible === false" :inert="chromeVisible === false">
      <button class="icon-button" aria-label="缩小 PDF" title="缩小" :disabled="!pages || zoom <= .5" @click="resize(-.25)"><Minus :size="17" /></button>
      <span>{{ Math.round(zoom * 100) }}%</span>
      <button class="icon-button" aria-label="放大 PDF" title="放大" :disabled="!pages || zoom >= 3" @click="resize(.25)"><Plus :size="17" /></button>
      <button class="icon-button" aria-label="适合宽度" title="适宽" :aria-pressed="fit === 'width'" :disabled="!pages" @click="fit = 'width'; zoom = 1"><ArrowLeftRight :size="18" /></button>
      <button class="icon-button" aria-label="适合页面" title="适页" :aria-pressed="fit === 'page'" :disabled="!pages" @click="fit = 'page'; zoom = 1"><Scan :size="18" /></button>
      <button v-if="night" class="icon-button" aria-label="保留 PDF 原色" title="原色" :aria-pressed="originalColors" @click="originalColors = !originalColors"><Palette :size="18" /></button>
    </div>
    <div ref="viewport" class="pdf-sheet" :class="{ 'pdf-sheet--dim': night && !originalColors }" @pointerdown="onSheetPointerDown" @pointerup="onSheetPointerUp" @pointercancel="onSheetPointerCancel"><div class="pdf-pages"><canvas ref="canvas" role="img" :aria-label="`PDF 第 ${pageNumber} 页，共 ${pages} 页`"></canvas><canvas v-show="lastPage > pageNumber" ref="secondCanvas" role="img" :aria-label="`PDF 第 ${lastPage} 页，共 ${pages} 页`"></canvas></div></div>
    <button class="reader-edge reader-edge--prev" aria-label="左侧上一页" title="上一页 ←" :disabled="!canPrev" @click="turn('prev')"><ChevronLeft :size="24" /></button>
    <button class="reader-edge reader-edge--next" aria-label="右侧下一页" title="下一页 →" :disabled="!canNext" @click="turn('next')"><ChevronRight :size="24" /></button>
    <p v-if="busy" class="reader-message"><LoaderCircle class="spin" :size="18" />正在显示…</p>
    <p v-if="error" class="reader-message form-error" role="alert">{{ error }}</p>
    <footer class="reader-pagination" :aria-hidden="chromeVisible === false" :inert="chromeVisible === false">
      <button class="icon-button" aria-label="PDF 上一页" title="上一页" :disabled="!canPrev" @click="turn('prev')"><ChevronLeft :size="22" /></button>
      <label class="pdf-page-input">
        <input :value="pageNumber" type="number" min="1" :max="pages" aria-label="PDF 页码" :disabled="busy || !pages" @change="jump" @keydown.enter.prevent="jump">
        <span v-if="lastPage > pageNumber">– {{ lastPage }}</span>
      </label>
      <button class="icon-button" aria-label="PDF 下一页" title="下一页" :disabled="!canNext" @click="turn('next')"><ChevronRight :size="22" /></button>
    </footer>
  </div>
</template>
