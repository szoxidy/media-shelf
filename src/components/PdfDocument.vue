<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight, Minus, Plus, Scan, ArrowLeftRight, Palette, LoaderCircle } from 'lucide-vue-next'
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { adjacentPdfPage, normalizePdfPage } from '../domain/reader-layout.ts'

const props = defineProps<{ file: Blob; bookId: string; night: boolean; spread: boolean }>()
const emit = defineEmits<{ ready: []; rendered: [] }>()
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

// Vite serves the same local font/decoder assets in development and production.
const cmaps = import.meta.glob<string>('/node_modules/pdfjs-dist/cmaps/*.bcmap', { eager: true, query: '?url', import: 'default' })
const fonts = import.meta.glob<string>('/node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}', { eager: true, query: '?url', import: 'default' })
const decoders = import.meta.glob<string>('/node_modules/pdfjs-dist/wasm/*.{wasm,js}', { eager: true, query: '?url', import: 'default' })
const assetDirectory = (files: Record<string, string>) => new URL('.', new URL(Object.values(files)[0], location.href)).href
GlobalWorkerOptions.workerSrc = workerUrl

let pdf: PDFDocumentProxy | undefined
let loadingTask: PDFDocumentLoadingTask | undefined
let rendering: RenderTask[] = []
let observer: ResizeObserver | undefined
let frame = 0
let version = 0
let disposed = false

async function renderPage() {
  if (!pdf || !canvas.value || !secondCanvas.value || !viewport.value) return
  const current = ++version
  busy.value = true
  error.value = ''
  try {
    const previous = rendering
    previous.forEach(task => task.cancel())
    await Promise.all(previous.map(task => task.promise.catch(cause => {
      if ((cause as Error).name !== 'RenderingCancelledException') throw cause
    })))
    const numbers = lastPage.value > pageNumber.value ? [pageNumber.value, lastPage.value] : [pageNumber.value]
    const sheets = await Promise.all(numbers.map(number => pdf!.getPage(number)))
    if (current !== version || disposed) return
    const originals = sheets.map(page => page.getViewport({ scale: 1 }))
    const gap = sheets.length === 2 ? 16 : 0
    const widthScale = (viewport.value.clientWidth - 32 - gap) / originals.reduce((sum, page) => sum + page.width, 0)
    const pageScale = Math.min(widthScale, (viewport.value.clientHeight - 32) / Math.max(...originals.map(page => page.height)))
    const scale = (fit.value === 'width' ? widthScale : pageScale) * zoom.value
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
    sheets.forEach(page => page.cleanup())
  } catch (cause) {
    if (current === version && !disposed && (cause as Error).name !== 'RenderingCancelledException') {
      error.value = cause instanceof Error ? cause.message : '这一页无法显示'
    }
  } finally { if (current === version && !disposed) { busy.value = false; emit('rendered') } }
}
function scheduleRender() {
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(() => { void renderPage() })
}
function resize(delta: number) { zoom.value = Math.max(.5, Math.min(3, zoom.value + delta)) }
function turn(direction: 'next' | 'prev') {
  if (direction === 'next' ? !canNext.value : !canPrev.value) return
  pageNumber.value = adjacentPdfPage(pageNumber.value, pages.value, props.spread, direction)
  viewport.value?.scrollTo(0, 0)
}
function canScrollWheel(event: WheelEvent) {
  const element = viewport.value!
  if (Math.abs(event.deltaX) > Math.abs(event.deltaY) && element.scrollWidth > element.clientWidth + 1) return true
  return event.deltaY < 0 ? element.scrollTop > 1 : element.scrollTop + element.clientHeight < element.scrollHeight - 1
}
defineExpose({ turn, canScrollWheel })
function jump(event: Event) {
  const input = event.target as HTMLInputElement
  pageNumber.value = normalizePdfPage(input.value, pages.value)
  input.value = String(pageNumber.value)
}
watch([pageNumber, zoom, fit, () => props.spread], scheduleRender, { flush: 'post' })
watch(pageNumber, value => {
  try { localStorage.setItem(`shelf-pdf-page-${props.bookId}`, String(value)) }
  catch { /* The current PDF remains readable without saved progress. */ }
})
onMounted(async () => {
  observer = new ResizeObserver(scheduleRender)
  observer.observe(viewport.value!)
  try {
    loadingTask = getDocument({
      data: new Uint8Array(await props.file.arrayBuffer()),
      cMapUrl: assetDirectory(cmaps),
      cMapPacked: true,
      standardFontDataUrl: assetDirectory(fonts),
      wasmUrl: assetDirectory(decoders),
      useSystemFonts: true,
    })
    pdf = await loadingTask.promise
    if (disposed) return
    pages.value = pdf.numPages
    try { pageNumber.value = normalizePdfPage(localStorage.getItem(`shelf-pdf-page-${props.bookId}`), pages.value) }
    catch { /* Start at the first page when storage is unavailable. */ }
    await nextTick()
    await renderPage()
    if (!error.value) emit('ready')
  } catch (cause) {
    if (!disposed) { error.value = cause instanceof Error ? cause.message : 'PDF 无法打开'; busy.value = false }
  }
})
onBeforeUnmount(() => {
  disposed = true; version++
  observer?.disconnect()
  cancelAnimationFrame(frame)
  rendering.forEach(task => task.cancel())
  void loadingTask?.destroy()
})
</script>

<template>
  <div class="pdf-document">
    <div class="pdf-toolbar">
      <button class="icon-button" aria-label="缩小 PDF" title="缩小" :disabled="!pages || zoom <= .5" @click="resize(-.25)"><Minus :size="17" /></button>
      <span>{{ Math.round(zoom * 100) }}%</span>
      <button class="icon-button" aria-label="放大 PDF" title="放大" :disabled="!pages || zoom >= 3" @click="resize(.25)"><Plus :size="17" /></button>
      <button class="icon-button" aria-label="适合宽度" title="适宽" :aria-pressed="fit === 'width'" :disabled="!pages" @click="fit = 'width'; zoom = 1"><ArrowLeftRight :size="18" /></button>
      <button class="icon-button" aria-label="适合页面" title="适页" :aria-pressed="fit === 'page'" :disabled="!pages" @click="fit = 'page'; zoom = 1"><Scan :size="18" /></button>
      <button v-if="night" class="icon-button" aria-label="保留 PDF 原色" title="原色" :aria-pressed="originalColors" @click="originalColors = !originalColors"><Palette :size="18" /></button>
    </div>
    <div ref="viewport" class="pdf-sheet" :class="{ 'pdf-sheet--dim': night && !originalColors }"><div class="pdf-pages"><canvas ref="canvas" role="img" :aria-label="`PDF 第 ${pageNumber} 页，共 ${pages} 页`"></canvas><canvas v-show="lastPage > pageNumber" ref="secondCanvas" role="img" :aria-label="`PDF 第 ${lastPage} 页，共 ${pages} 页`"></canvas></div></div>
    <button class="reader-edge reader-edge--prev" aria-label="左侧上一页" title="上一页 ←" :disabled="!canPrev" @click="turn('prev')"><ChevronLeft :size="24" /></button>
    <button class="reader-edge reader-edge--next" aria-label="右侧下一页" title="下一页 →" :disabled="!canNext" @click="turn('next')"><ChevronRight :size="24" /></button>
    <p v-if="busy" class="reader-message"><LoaderCircle class="spin" :size="18" />正在显示…</p>
    <p v-if="error" class="reader-message form-error" role="alert">{{ error }}</p>
    <footer class="reader-pagination">
      <button class="icon-button" aria-label="PDF 上一页" title="上一页" :disabled="!canPrev" @click="turn('prev')"><ChevronLeft :size="22" /></button>
      <label class="pdf-page-input">
        <input :value="pageNumber" type="number" min="1" :max="pages" aria-label="PDF 页码" :disabled="busy || !pages" @change="jump" @keydown.enter.prevent="jump">
          <span v-if="lastPage > pageNumber">– {{ lastPage }}</span>
      </label>
      <button class="icon-button" aria-label="PDF 下一页" title="下一页" :disabled="!canNext" @click="turn('next')"><ChevronRight :size="22" /></button>
    </footer>
  </div>
</template>
