<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { ArrowLeft, ChevronLeft, ChevronRight, List, LoaderCircle, Sun, Moon, Type, X, RotateCcw, Clock3, Pause, MoveHorizontal, MoveVertical, Columns2, PanelLeft, ScrollText, Palette, Check, WandSparkles } from 'lucide-vue-next'
import type Book from 'epubjs/types/book'
import type Rendition from 'epubjs/types/rendition'
import type Contents from 'epubjs/types/contents'
import type { NavItem } from 'epubjs/types/navigation'
import type { PrivateBook } from '../domain/private-books.ts'
import { getPrivateBook } from '../domain/private-books.ts'
import { bookCatalog } from '../catalog.ts'
import ReaderSlider from './ReaderSlider.vue'
import ReaderFontPicker from './ReaderFontPicker.vue'
import { normalizeEpubNavigation, openLocalEpub } from '../domain/epub-source.ts'
import { readingDuration, readingDurationParts } from '../domain/reading.ts'
import { useReadingSession } from '../composables/useReadingSession.ts'
import { useReaderMotion } from '../composables/useReaderMotion.ts'
import { WheelPagination } from '../domain/reader-gestures.ts'
import { comfortableTypography, usesDoublePage } from '../domain/reader-layout.ts'
import type { PageLayout } from '../domain/reader-layout.ts'
import { readerThemes } from '../domain/reader-appearance.ts'
import type { ReaderTheme } from '../domain/reader-appearance.ts'
import { loadReaderFont, loadedReaderFont, readerFontFamily, readerFontWeight, readerFontWeights } from '../domain/reader-fonts.ts'
import { defaultReaderPreferences, readerRanges, restoreReaderPreferences } from '../domain/reader-preferences.ts'
import { displayTextOffset, formatReadingText, originalTextOffset } from '../domain/reader-text.ts'
import type { FormattedReadingText } from '../domain/reader-text.ts'
import { notePosition, noteTarget, noteText, prepareNoteReferences } from '../domain/reader-notes.ts'

const PdfDocument = defineAsyncComponent(() => import('./PdfDocument.vue'))

const route = useRoute()
const router = useRouter()
const file = ref<PrivateBook | null>(null)
const title = computed(() => file.value ? bookCatalog.describe(file.value).title : '阅读')
function leaveReader() {
  if (router.options.history.state.back) router.back()
  else void router.replace({ name: 'library' })
}
watch(title, value => { document.title = `${value} · Szoxidy` })
const host = ref<HTMLElement>()
const stage = ref<HTMLElement>()
const tocScroll = ref<HTMLElement>()
const annotationPanel = ref<HTMLElement>()
const annotation = ref<{ label: string; text: string; left: number; top: number } | null>(null)
let annotationLink: HTMLAnchorElement | null = null
const stageWidth = ref(0)
const pdfReader = ref<InstanceType<typeof PdfDocument>>()
const loading = ref(true)
const error = ref('')
const settingsOpen = ref(false)
const settingsTab = ref<'type' | 'theme'>('type')
const preferenceKey = 'shelf-reader-preferences'
const defaults = defaultReaderPreferences(window.innerWidth, document.documentElement.dataset.theme === 'dark')
let savedPreferences: string | null = null
try { savedPreferences = localStorage.getItem(preferenceKey) }
catch { /* Reading works when browser storage is unavailable. */ }
const preferences = ref(restoreReaderPreferences(savedPreferences, defaults))
const lineHeightPercent = computed({
  get: () => Math.round(preferences.value.lineHeight * 100),
  set: (value: number) => { preferences.value.lineHeight = value / 100 },
})
const weightChoices = computed(() => readerFontWeights(preferences.value.font))
watch(() => preferences.value.font, font => {
  preferences.value.fontWeight = readerFontWeight(font, preferences.value.fontWeight)
})

const systemTheme = matchMedia('(prefers-color-scheme: dark)')
const systemDark = ref(systemTheme.matches)
const readerTheme = computed<ReaderTheme>(() => preferences.value.theme === 'system' ? (systemDark.value ? 'night' : 'paper') : preferences.value.theme)
const palette = computed(() => readerThemes[readerTheme.value])
const appearance = computed(() => ({
  '--paper': palette.value.paper, '--reader-canvas': palette.value.canvas,
  '--reader-ink': palette.value.ink, '--reader-muted': palette.value.muted,
  '--reader-control': palette.value.control, '--reader-accent': palette.value.accent,
  '--reader-title-font': readerFontFamily(preferences.value.font),
  'color-scheme': palette.value.dark ? 'dark' : 'light',
}))
const headingTitle = computed(() => formatReadingText(title.value, preferences.value).text)
const doublePage = computed(() => usesDoublePage(preferences.value.pages, stageWidth.value, file.value?.format === 'pdf' ? 'paginated' : preferences.value.flow))
const toc = ref<NavItem[]>([])
const tocOpen = ref(false)
const currentSection = ref('')
const visibleCfi = ref('')
const position = ref('')
const chapterProgress = ref(0)
const readerReady = ref(false)
const atStart = ref(true)
const atEnd = ref(false)
const turning = ref(false)
const reflowing = ref(false)
const { elapsed: sessionTime, paused: timerPaused, error: timerError, activity: readingActivity } = useReadingSession(computed(() => file.value?.id || null), readerReady)
const timerParts = computed(() => readingDurationParts(sessionTime.value))
const wheel = new WheelPagination()
const { changeLayout } = useReaderMotion(() => stage.value)
const layoutWaiters = new Set<() => void>()
let book: Book | undefined
let rendition: Rendition | undefined
const formattedNodes = new WeakMap<Text, { source: string; mode: string; formatted: FormattedReadingText }>()
let generation = 0
let pageTouch: { x: number; y: number } | null = null
let stageObserver: ResizeObserver | undefined
let layoutTimer: ReturnType<typeof setTimeout>
let updatingLayout = false
let pendingLayout = false
let anchor = ''
let lastLocation: ReaderLocation | undefined

interface ReaderLocation {
  start: { cfi: string; index: number; displayed: { page: number; total: number } }
  end: { cfi: string; index: number; displayed: { page: number; total: number } }
  atStart: boolean
  atEnd: boolean
}

const flatToc = computed(() => {
  const flatten = (entries: NavItem[], depth = 0): Array<NavItem & { depth: number }> => entries.flatMap(entry => [{ ...entry, depth }, ...flatten(entry.subitems || [], depth + 1)])
  return flatten(toc.value)
})
const currentChapter = computed(() => {
  const entries = flatToc.value.filter(entry => entry.href.split('#')[0] === currentSection.value)
  const sectionIndex = book?.spine.get(currentSection.value)?.index
  // Some publishers split one chapter into a title, illustration and prose files.
  const preceding = sectionIndex === undefined ? undefined : flatToc.value.filter(entry => {
    const section = book?.spine.get(entry.href)
    return section && section.index <= sectionIndex
  }).at(-1)
  let current = entries[0]?.href || preceding?.href
  const contents = activeContents().find(contents => visibleCfi.value.startsWith(`epubcfi(${contents.cfiBase}!`))
  if (!contents || !visibleCfi.value) return current
  const range = contents.range(visibleCfi.value)
  for (const entry of entries) {
    const fragment = entry.href.split('#')[1]
    const heading = fragment && contents.document.getElementById(decodeURIComponent(fragment))
    if (heading && range.comparePoint(heading, 0) <= 0) current = entry.href
  }
  return current
})
watch([tocOpen, currentChapter], async ([open]) => {
  if (!open) return
  await nextTick()
  tocScroll.value?.querySelector('[aria-current="location"]')?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
})
function finishLayout() { layoutWaiters.forEach(resolve => resolve()); layoutWaiters.clear() }
function setPages(pages: PageLayout) {
  if (preferences.value.pages === pages) return
  const changesSpread = usesDoublePage(pages, stageWidth.value, file.value?.format === 'pdf' ? 'paginated' : preferences.value.flow) !== doublePage.value
  if (!changesSpread || !readerReady.value) { preferences.value.pages = pages; return }
  changeLayout(async () => {
    const settled = new Promise<void>(resolve => layoutWaiters.add(resolve))
    preferences.value.pages = pages
    await settled
  })
}
function applyTypography() {
  if (!rendition) return
  const { fontSize, lineHeight, font, fontWeight, indent } = preferences.value
  const family = readerFontFamily(font)
  const face = loadedReaderFont(font)
  const variableWeight = font === 'serif' || font === 'sourceSans'
  const weight = variableWeight ? fontWeight : 400
  // Static faces have no medium cut. A hairline adds ink without synthetic bold.
  const stroke = !variableWeight && fontWeight > 400 ? '.12px' : '0'
  const math = ':is(math, .math, .formula, .equation, .katex, .MathJax, [role="math"])'
  const prose = `:not(${math}, ${math} *)`
  rendition.themes.default({
    ...(face ? { '@font-face': { 'font-family': `"${face.family}"`, src: face.source, 'font-weight': face.weight, 'font-style': 'normal' } } : {}),
    html: { 'scrollbar-width': 'thin', 'scrollbar-color': '#858b9466 transparent' },
    '::-webkit-scrollbar': { width: '6px', height: '6px' },
    '::-webkit-scrollbar-thumb': { background: '#858b9466', 'border-radius': '8px' },
    '::-webkit-scrollbar-track': { background: 'transparent' },
    body: { 'line-height': `${lineHeight} !important`, 'padding-top': '4px !important', 'padding-bottom': '4px !important', 'overflow-wrap': 'break-word' },
    [`:root body :where(p, li, dd, dt, blockquote, td, th, div, span, font, section, article, b, strong, em, i)${prose}`]: {
      'line-height': `${lineHeight} !important`, 'font-family': `${family} !important`,
      'font-weight': `${weight} !important`, 'font-variation-settings': 'normal !important',
      '-webkit-text-stroke': `${stroke} !important`,
      'font-synthesis': 'style !important', 'font-variant-numeric': 'lining-nums proportional-nums !important',
    },
    [`:root body :where(p, li, dd, dt, blockquote, td, th, div, section, article)${prose}`]: { 'font-size': `${fontSize}px !important` },
    [`:root body :where(span, font, b, strong, em, i)${prose}`]: { 'font-size': 'inherit !important' },
    [`:root body :is(b, strong, h1, h2, h3, h4, h5, h6)${prose}, :root body :is(b, strong, h1, h2, h3, h4, h5, h6) *${prose}`]: { 'font-family': `${family} !important`, 'font-weight': `${variableWeight ? Math.max(weight, 500) : 400} !important`, '-webkit-text-stroke': `${variableWeight ? '0' : '.12px'} !important` },
    [`:root body :is(p, li, dd, dt, blockquote, td, th) :is(b, strong)${prose}, :root body :is(p, li, dd, dt, blockquote, td, th) :is(b, strong) *${prose}`]: { 'font-family': `${family} !important`, 'font-size': `${fontSize}px !important` },
    'p.reader-paragraph': { 'text-indent': `${indent ? 2 : 0}em !important`, 'margin-top': '0 !important', 'margin-bottom': '.6em !important', 'text-align': 'justify !important' },
    ':root body h1': { 'font-size': `${fontSize * 1.35}px !important`, 'margin-top': '.8em !important', 'margin-bottom': '.85em !important', 'padding-top': '0 !important', 'padding-bottom': '0 !important', 'line-height': '1.4 !important' },
    ':root body h2, :root body h3': { 'font-size': `${fontSize * 1.15}px !important`, 'margin-top': '1em !important', 'margin-bottom': '.6em !important', 'padding-top': '0 !important', 'padding-bottom': '0 !important', 'line-height': '1.45 !important' },
    ':root body .reader-initial, :root body p.reader-paragraph::first-letter': { float: 'none !important', display: 'inline !important', position: 'static !important', 'font-size': `${fontSize}px !important`, 'line-height': 'inherit !important', 'vertical-align': 'baseline !important', 'initial-letter': 'normal !important', margin: '0 !important', padding: '0 !important', 'text-indent': '0 !important' },
    '.reader-flow-heading': { position: 'static !important', inset: 'auto !important', width: 'auto !important', 'margin-top': '2em !important' },
    img: { 'max-width': '100% !important', 'object-fit': 'contain' },
    svg: { 'max-width': '100% !important' },
    table: { 'max-width': '100% !important' },
    pre: { 'white-space': 'pre-wrap', 'overflow-wrap': 'anywhere' },
    ':root body .reader-noteref-sup': { 'vertical-align': 'baseline !important', 'font-size': 'inherit !important', 'line-height': '0 !important', position: 'static !important' },
    ':root body a.reader-noteref': { display: 'inline-block', position: 'relative', top: '0 !important', height: '1px !important', 'vertical-align': 'baseline !important', 'text-decoration': 'none !important', 'font-size': '0 !important', 'text-indent': '0 !important', 'line-height': '0 !important', color: 'inherit !important', background: 'transparent !important', border: '0 !important', margin: '0 !important', padding: '0 !important', 'border-radius': '0 !important' },
    ':root body a.reader-noteref *': { display: 'none !important' },
    ':root body a.reader-noteref::before': { content: '""', position: 'absolute', inset: '-20px -5px -4px' },
    ':root body a.reader-noteref::after': { content: 'attr(data-note-label)', display: 'inline-block', position: 'relative', top: `${-fontSize * .4}px`, 'font-family': 'Georgia, serif !important', 'font-size': `${Math.min(13, Math.max(11, fontSize * .65))}px !important`, 'font-weight': '400 !important', 'line-height': '0 !important', 'margin-inline': '.2em', opacity: '.8', transition: 'opacity .15s' },
    ':root body a.reader-noteref:hover::after': { opacity: '1', 'text-decoration': 'underline', 'text-underline-offset': '3px' },
    ':root body a.reader-noteref:focus-visible': { outline: 'none' },
    ':root body a.reader-noteref:focus-visible::after': { outline: '1px solid currentColor', 'outline-offset': '6px', 'border-radius': '2px' },
    ':root body :is(math, .math, .formula, .equation)': {
      'font-family': '"Cambria Math", "STIX Two Math", "Noto Sans Math", math !important',
      'font-variant-numeric': 'normal !important', 'font-synthesis': 'none !important',
    },
  })
  rendition?.themes.override('font-family', family, true)
  rendition.themes.override('font-size', `${fontSize}px`, true)
  rendition.themes.override('font-weight', `${weight}`, true)
  for (const contents of activeContents()) formatContents(contents)
}

function activeContents() {
  // epub.js returns an array; its bundled declaration incorrectly says Contents.
  return (rendition?.getContents() || []) as unknown as Contents[]
}

function formatContents(contents: Contents) {
  const mode = `${preferences.value.punctuation}:${preferences.value.spacing}`
  const walker = contents.document.createTreeWalker(contents.document.body, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    nodes.push(current as Text)
  }
  const block = (node?: Text) => node?.parentElement?.closest('p, li, dd, dt, td, th, blockquote, h1, h2, h3, h4, h5, h6, div, section, article, body')
  const sourceText = (node: Text) => formattedNodes.get(node)?.source ?? node.data
  for (const [index, node] of nodes.entries()) {
    if (node.parentElement?.closest('pre, code, kbd, samp, math, .math, .formula, .equation, .katex, .MathJax, [role="math"], svg, style, script, a, rt')) continue
    const previous = formattedNodes.get(node)
    if (previous?.mode === mode) continue
    const source = previous?.source ?? node.data
    const before = index > 0 && block(nodes[index - 1]) === block(node) ? sourceText(nodes[index - 1]).slice(-1) : ''
    const after = index + 1 < nodes.length && block(nodes[index + 1]) === block(node) ? sourceText(nodes[index + 1]).slice(0, 1) : ''
    const formatted = formatReadingText(source, preferences.value, { before, after })
    formattedNodes.set(node, { source, mode, formatted })
    if (node.data !== formatted.text) node.data = formatted.text
  }
}

async function displayAt(target?: string) {
  await rendition?.display(target)
  const terminal = target?.match(/:(\d+)(?=\)$)/)
  if (!terminal) return
  const contents = activeContents().find(contents => target!.startsWith(`epubcfi(${contents.cfiBase}!`))
  if (!contents) return
  const node = contents.range(target!.replace(/:\d+(?=\)$)/, ':0')).startContainer as Text
  const formatted = formattedNodes.get(node)?.formatted
  if (!formatted?.offsets) return
  const offset = displayTextOffset(formatted, Number(terminal[1]))
  if (offset !== Number(terminal[1])) await rendition?.display(target!.replace(/:\d+(?=\)$)/, `:${offset}`))
}
function saveLocation(location: ReaderLocation) {
  anchor = visibleLocation(location.start.cfi)
  try { localStorage.setItem(`shelf-position-${file.value!.id}`, anchor) } catch { /* Reading continues without saved progress. */ }
}
function scheduleLayout() {
  if (!rendition || !readerReady.value) return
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
    if (!rendition || !host.value) return
    applyTypography()
    await Promise.all(activeContents().map(contents => contents.document.fonts.ready))
    // flow() clears every view even when the reading mode has not changed.
    if (rendition.settings.flow !== preferences.value.flow) rendition.flow(preferences.value.flow)
    const spread = doublePage.value ? 'auto' : 'none'
    if (rendition.settings.spread !== spread) rendition.spread(spread, 1)
    rendition.resize(host.value.clientWidth, host.value.clientHeight)
    await displayAt(target || undefined)
  } catch { if (current === generation) error.value = '排版未能完成，请重新打开这本书。' }
  finally {
    updatingLayout = false
    if (current === generation) {
      if (pendingLayout) scheduleLayout()
      else {
        reflowing.value = false
        if (lastLocation) saveLocation(lastLocation)
        finishLayout()
      }
    }
  }
}
watch(() => [preferences.value.fontSize, preferences.value.lineHeight, preferences.value.font, preferences.value.fontWeight, preferences.value.indent, preferences.value.margin, preferences.value.flow, preferences.value.punctuation, preferences.value.spacing, doublePage.value], scheduleLayout)
watch(readerTheme, value => { rendition?.themes.select(value) })
watch(preferences, value => {
  try { localStorage.setItem(preferenceKey, JSON.stringify(value)) }
  catch { /* Keep this session's settings without preventing reading. */ }
}, { deep: true })

async function prepareContents(contents: Contents) {
  contents.document.addEventListener('pointerdown', event => {
    if (!(event.target as Element).closest('a.reader-noteref')) closePanels()
  })
  prepareNoteReferences(contents.document, book!.spine.get(contents.sectionIndex).href)
  contents.document.addEventListener('click', event => {
    const link = (event.target as Element).closest<HTMLAnchorElement>('a.reader-noteref')
    if (!link) return
    event.preventDefault(); event.stopImmediatePropagation()
    void showAnnotation(link, contents)
  }, true)
  // Positioned headings escape CSS columns and can create empty pages.
  if (book?.packaging.metadata.layout !== 'pre-paginated') {
    for (const heading of contents.document.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
      if (contents.window.getComputedStyle(heading).position === 'absolute') heading.classList.add('reader-flow-heading')
    }
  }
  contents.document.addEventListener('keydown', readKey)
  contents.document.addEventListener('wheel', readWheel, { passive: false })
  contents.document.addEventListener('scroll', () => { annotation.value = null }, { passive: true, capture: true })
  for (const event of ['pointerdown', 'keydown', 'scroll']) contents.document.addEventListener(event, readingActivity, { passive: true, capture: true })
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
  for (const paragraph of contents.document.querySelectorAll('p')) {
    const initial = paragraph.firstElementChild
    if (initial?.matches('span, b, strong, em') && initial.textContent!.trim().length <= 3) {
      const style = contents.window.getComputedStyle(initial)
      if (/drop.?caps?|initial/i.test(initial.className) || style.float !== 'none' && parseFloat(style.fontSize) > parseFloat(contents.window.getComputedStyle(paragraph).fontSize) * 1.4) initial.classList.add('reader-initial')
    }
    const align = contents.window.getComputedStyle(paragraph).textAlign
    if (paragraph.textContent!.trim().length > 35 && !['center', 'right', 'end'].includes(align) && !paragraph.closest('blockquote, figure, table')) {
      paragraph.classList.add('reader-paragraph')
    }
  }
  formatContents(contents)
  const face = loadedReaderFont(preferences.value.font)
  if (face) await contents.document.fonts.load(`${preferences.value.fontSize}px "${face.family}"`)
}

function visibleLocation(fallback: string) {
  if (!host.value) return fallback
  const viewport = host.value.getBoundingClientRect()
  // A spread can contain two chapter frames. Anchor the first visible page.
  const visible = activeContents().filter(contents => {
    const element = contents.window.frameElement
    if (!element?.isConnected) return false
    const rect = element.getBoundingClientRect()
    return rect.right > viewport.left && rect.left < viewport.right
  }).sort((a, b) => a.window.frameElement!.getBoundingClientRect().left - b.window.frameElement!.getBoundingClientRect().left)
  for (const contents of visible) {
    const found = visibleCharacter(contents, viewport)
    if (found) return found
  }
  return fallback
}

function visibleCharacter(pageContents: Contents, viewport: DOMRect) {
  const frame = pageContents.window.frameElement!.getBoundingClientRect()
  const doc = pageContents.document
  const line = preferences.value.fontSize * preferences.value.lineHeight
  // epub.js maps words separated by spaces; a Chinese paragraph can span pages.
  // Anchor a visible character so restoring a page does not return to its paragraph start.
  const left = Math.max(viewport.left - frame.left, 0)
  const top = Math.max(viewport.top - frame.top, 0)
  // Probe within the first visible column, beyond epub.js's native gutter.
  const x = left + (parseFloat(pageContents.window.getComputedStyle(doc.body).paddingLeft) || 0) + 6
  for (let y = top + line / 2; y < viewport.bottom - frame.top; y += line) {
    const caret = doc.caretPositionFromPoint?.(x, y)
    const range = doc.createRange()
    if (caret) range.setStart(caret.offsetNode, caret.offset)
    else {
      const legacy = doc.caretRangeFromPoint?.(x, y)
      if (!legacy) continue
      range.setStart(legacy.startContainer, legacy.startOffset)
    }
    if (range.startContainer.nodeType !== Node.TEXT_NODE || !range.startContainer.textContent?.trim()) continue
    range.collapse(true)
    const rect = range.getBoundingClientRect()
    if (rect.top + frame.top < viewport.top || rect.bottom + frame.top > viewport.bottom) continue
    const cfi = pageContents.cfiFromRange(range)
    const formatted = formattedNodes.get(range.startContainer as Text)?.formatted
    return formatted ? cfi.replace(/:\d+(?=\)$)/, `:${originalTextOffset(formatted, range.startOffset)}`) : cfi
  }
  return ''
}

function toggleTheme() {
  preferences.value.theme = palette.value.dark ? 'paper' : 'night'
}
async function showAnnotation(link: HTMLAnchorElement, contents: Contents) {
  if (annotation.value && annotationLink === link) { annotation.value = null; return }
  settingsOpen.value = false; tocOpen.value = false
  const currentBook = book!
  const target = noteTarget(link.getAttribute('href')!, currentBook.spine.get(contents.sectionIndex).href)!
  const frame = contents.window.frameElement!.getBoundingClientRect()
  const rect = link.getBoundingClientRect()
  annotationLink = link
  annotation.value = { label: link.dataset.noteLabel!, text: '', left: frame.left + rect.left, top: frame.top + rect.bottom + 10 }
  const active = annotation.value
  try {
    const section = currentBook.spine.get(target.path)
    let note: Element | null = null
    if (section?.index === contents.sectionIndex) note = contents.document.getElementById(target.id)
    else if (section) {
      await section.load(currentBook.load.bind(currentBook))
      note = section.document.getElementById(target.id)
    }
    if (annotation.value !== active) return
    active.text = note && noteText(note, link.id) || '原书中未找到这条注释。'
  } catch {
    if (annotation.value !== active) return
    active.text = '这条注释暂时无法读取。'
  }
  await nextTick()
  if (annotation.value !== active || !annotationPanel.value) return
  Object.assign(active, notePosition({ left: frame.left + rect.left, top: frame.top + rect.top, bottom: frame.top + rect.bottom }, { width: annotationPanel.value.offsetWidth, height: annotationPanel.value.offsetHeight }, { width: innerWidth, height: innerHeight }))
}
watch(annotation, (value, previous) => {
  if (!value && previous) annotationLink = null
})
function closePanels() { settingsOpen.value = false; tocOpen.value = false; annotation.value = null }
function dismissPanels(event: PointerEvent) {
  if (!(event.target as Element).closest('.reader-settings, .reader-toc, .reader-annotation, [data-reader-trigger]')) closePanels()
}
function followSystem(event: Event) { preferences.value.theme = (event.target as HTMLInputElement).checked ? 'system' : readerTheme.value }
function syncSystemTheme(event: MediaQueryListEvent) { systemDark.value = event.matches }
function togglePages() { setPages(doublePage.value ? 'single' : 'double') }

function resetPreferences() {
  preferences.value = { ...defaults, ...comfortableTypography(stageWidth.value), theme: readerTheme.value }
}

function useComfortableTypography() {
  Object.assign(preferences.value, comfortableTypography(stageWidth.value))
}

function dispose() {
  annotation.value = null
  generation++
  finishLayout()
  clearTimeout(layoutTimer)
  rendition?.destroy(); book?.destroy()
  rendition = undefined; book = undefined
  anchor = ''; lastLocation = undefined; reflowing.value = false; pendingLayout = false
  toc.value = []; position.value = ''
}
watch(file, async file => {
  readerReady.value = false
  dispose()
  if (!file) return
  const current = generation
  loading.value = true; error.value = ''; tocOpen.value = false; settingsOpen.value = false
  try {
    await nextTick()
    if (file.format === 'pdf') {
      loading.value = false
      return
    }
    const [{ default: ePub }, face] = await Promise.all([import('epubjs'), loadReaderFont(preferences.value.font)])
    if (!face && !['systemSerif', 'sans'].includes(preferences.value.font)) preferences.value.font = 'systemSerif'
    if (current !== generation || !host.value) return
    book = ePub({ replacements: 'blobUrl' })
    // Local books are data, with no script or network privileges.
    book.spine.hooks.content.register((document: Document) => {
      for (const element of document.querySelectorAll('script, iframe, object, embed, form, base, meta[http-equiv="refresh"]')) element.remove()
      for (const element of document.querySelectorAll('*')) {
        for (const attribute of [...element.attributes]) if (/^on/i.test(attribute.name)) element.removeAttribute(attribute.name)
      }
      const policy = document.createElement('meta')
      policy.setAttribute('http-equiv', 'Content-Security-Policy')
      policy.setAttribute('content', "default-src 'none'; img-src blob: data:; style-src 'unsafe-inline' blob:; font-src blob: data:; media-src blob: data:; connect-src 'none'; form-action 'none'; base-uri 'none'")
      document.head?.prepend(policy)
    })
    await openLocalEpub(book, file.blob)
    if (current !== generation) return
    rendition = book.renderTo(host.value, { width: '100%', height: '100%', spread: doublePage.value ? 'auto' : 'none', minSpreadWidth: 1, flow: preferences.value.flow, allowScriptedContent: false })
    rendition.hooks.content.register(prepareContents)
    for (const [name, theme] of Object.entries(readerThemes)) {
      const body = `body.${name}`
      rendition.themes.register(name, {
        [body]: { color: `${theme.ink} !important`, background: `${theme.paper} !important` },
        [`:root ${body} :is(p, div, span, section, article, li, dd, dt, h1, h2, h3, h4, h5, h6, blockquote, td, th, figcaption, font)`]: { color: 'inherit !important' },
        [`:root ${body} :is(p, div, span, section, article, blockquote, td, th)`]: { background: 'transparent !important' },
        [`${body} a, ${body} a *`]: { color: `${theme.accent} !important` },
        [`${body}::selection, ${body} *::selection`]: { background: `${theme.control} !important`, color: `${theme.ink} !important` },
      })
    }
    rendition.themes.select(readerTheme.value)
    applyTypography()
    rendition.on('relocated', (location: ReaderLocation) => {
      lastLocation = location
      const { start, end } = location
      visibleCfi.value = start.cfi
      currentSection.value = book!.spine.get(start.index).href
      chapterProgress.value = end.displayed.page / start.displayed.total
      position.value = doublePage.value && end.index === start.index && end.displayed.page !== start.displayed.page
        ? `${start.displayed.page} – ${end.displayed.page}`
        : String(start.displayed.page)
      atStart.value = location.atStart; atEnd.value = location.atEnd
      if (readerReady.value && !reflowing.value) saveLocation(location)
    })
    let saved: string | null = null
    try { saved = localStorage.getItem(`shelf-position-${file.id}`) } catch { /* Open at the beginning. */ }
    try { await displayAt(saved || undefined) } catch { await rendition.display() }
    // Keep the first layout off-screen until epub.js reports the restored location.
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    if (current !== generation) return
    toc.value = normalizeEpubNavigation((await book.loaded.navigation).toc, book.path.resolve('.'), href => Boolean(book!.spine.get(href)))
    readerReady.value = true
    if (lastLocation) saveLocation(lastLocation)
  } catch (cause) {
    if (current === generation) error.value = `无法打开：${cause instanceof Error ? cause.message : '格式解析失败'}。可返回书架下载原文件。`
  } finally { if (current === generation) loading.value = false }
}, { immediate: true })
async function navigate(href: string) {
  try { await rendition?.display(href); tocOpen.value = false }
  catch { error.value = '这一章无法打开，请尝试其他章节。' }
}
async function turn(direction: 'next' | 'prev') {
  annotation.value = null
  if (file.value?.format === 'pdf') { pdfReader.value?.turn(direction); return }
  if (!readerReady.value || turning.value || reflowing.value || (direction === 'next' ? atEnd.value : atStart.value)) return
  turning.value = true
  try {
    await rendition?.[direction]()
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      host.value?.animate([
        { opacity: .65, transform: `translateX(${direction === 'next' ? 6 : -6}px)` },
        { opacity: 1, transform: 'translateX(0)' },
      ], { duration: 190, easing: 'cubic-bezier(.2,.8,.2,1)' })
    }
  } catch { error.value = '无法翻页，请通过目录选择章节。' }
  finally { turning.value = false }
}
function readKey(event: KeyboardEvent) {
  if (event.key === 'Escape') { closePanels(); return }
  if (tocOpen.value || settingsOpen.value || annotation.value || (event.target as Element)?.closest('input, select, textarea, [contenteditable="true"]')) return
  if (['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown'].includes(event.key)) {
    event.preventDefault()
    void turn(['ArrowLeft', 'PageUp'].includes(event.key) ? 'prev' : 'next')
  }
}
function readWheel(event: WheelEvent) {
  if (!readerReady.value || event.ctrlKey || event.metaKey || tocOpen.value || settingsOpen.value) return
  if (file.value?.format === 'epub' && preferences.value.flow !== 'paginated') return
  if (file.value?.format === 'pdf' && pdfReader.value?.canScrollWheel(event)) return
  event.preventDefault()
  readingActivity()
  const dominant = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX
  const delta = dominant * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.value!.clientHeight : 1)
  const direction = wheel.push(delta, performance.now())
  if (direction) void turn(direction)
}
onMounted(async () => {
  systemTheme.addEventListener('change', syncSystemTheme)
  stageWidth.value = stage.value!.clientWidth
  stageObserver = new ResizeObserver(entries => {
    annotation.value = null
    stageWidth.value = entries[0].contentRect.width
    scheduleLayout()
  })
  stageObserver.observe(stage.value!)
  loading.value = true
  try {
    const stored = await getPrivateBook(String(route.params.bookId))
    if (!stored) { error.value = '此浏览器还没有这本书，请先导入。'; loading.value = false }
    else if (stored.trashed) { error.value = '这本书已移出，请先在电子书架恢复。'; loading.value = false }
    else file.value = stored
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '电子书无法读取'
    loading.value = false
  }
})
onBeforeUnmount(() => {
  systemTheme.removeEventListener('change', syncSystemTheme)
  stageObserver?.disconnect()
  dispose()
})
</script>

<template>
  <main class="reader-view" :data-reader-theme="readerTheme" :data-reader-font="preferences.font" :style="appearance" aria-labelledby="reader-title" @pointerdown.capture="dismissPanels">
    <div class="reader-shell" :style="{ '--reader-margin': `${preferences.margin}px` }" @keydown="readKey" @pointerdown.passive="readingActivity" @scroll.capture.passive="readingActivity">
      <header class="reader-heading">
        <button class="icon-button reader-back" aria-label="返回" title="返回" @click="leaveReader"><ArrowLeft :size="18" :stroke-width="1.5" /></button><h1 id="reader-title">{{ headingTitle }}</h1>
        <button v-if="file" class="reader-timer" :aria-label="timerPaused ? '开始阅读计时' : '暂停阅读计时'" :data-tooltip="timerError || `本次 ${readingDuration(sessionTime)}，${timerPaused ? '点击继续' : '点击暂停'}`" :aria-pressed="!timerPaused" @click="timerPaused = !timerPaused">
          <Pause v-if="timerPaused" :size="14" /><Clock3 v-else :size="14" /><span v-for="part in timerParts" :key="part.unit" class="reader-time-part"><b>{{ part.value }}</b><small>{{ part.unit }}</small></span>
        </button>
        <button v-if="file && stageWidth >= 760" class="icon-button reader-layout-button" :aria-label="doublePage ? '切换为单页' : '切换为双页'" :title="doublePage ? '单页' : '双页'" :disabled="file.format === 'epub' && preferences.flow !== 'paginated'" @click="togglePages"><PanelLeft v-if="doublePage" :size="19" /><Columns2 v-else :size="19" /></button>
      </header>
      <p v-if="loading" class="reader-message"><LoaderCircle class="spin" :size="18" />正在打开…</p>
      <div v-if="error" class="reader-message form-error" role="alert"><span>{{ error }}</span><RouterLink v-if="!file" class="text-button" to="/library">前往电子书架</RouterLink></div>
      <Transition name="reader-panel">
        <nav v-if="tocOpen" class="reader-toc" aria-label="章节目录">
          <div class="reader-panel-heading"><h3>目录</h3><button class="icon-button" aria-label="收起目录" @click="tocOpen = false"><X :size="18" /></button></div>
          <div ref="tocScroll" class="reader-toc-scroll"><button v-for="(entry, index) in flatToc" :key="`${entry.href}-${index}`" class="reader-chapter" :class="{ 'reader-chapter--section': entry.subitems?.length }" :style="{ paddingLeft: `${12 + entry.depth * 14}px`, '--chapter-progress': `${chapterProgress * 100}%` }" :aria-current="entry.href === currentChapter ? 'location' : undefined" @click="navigate(entry.href)"><span>{{ entry.label }}</span><small v-if="entry.href === currentChapter">{{ Math.round(chapterProgress * 100) }}%</small></button></div>
        </nav>
      </Transition>
      <div ref="stage" class="reader-stage" :class="{ 'reader-stage--double': doublePage, 'reader-stage--opening': !readerReady }" :aria-busy="!readerReady || reflowing" @wheel="readWheel">
        <button v-if="file?.format === 'epub' && preferences.flow === 'paginated'" class="reader-edge reader-edge--prev" aria-label="左侧上一页" title="上一页 ←" :disabled="!readerReady || turning || atStart" @click="turn('prev')"><ChevronLeft :size="24" /></button>
        <PdfDocument v-if="file?.format === 'pdf'" ref="pdfReader" :key="file.id" :file="file.blob" :book-id="file.id" :night="palette.dark" :spread="doublePage" @ready="readerReady = true" @rendered="finishLayout" />
        <div v-show="file?.format === 'epub'" class="reader-page" @pointerdown="settingsOpen = false; tocOpen = false"><div ref="host" class="epub-viewer"></div></div>
        <button v-if="file?.format === 'epub' && preferences.flow === 'paginated'" class="reader-edge reader-edge--next" aria-label="右侧下一页" title="下一页 →" :disabled="!readerReady || turning || atEnd" @click="turn('next')"><ChevronRight :size="24" /></button>
      </div>

      <Transition name="reader-panel">
        <aside v-if="annotation?.text" ref="annotationPanel" class="reader-annotation" role="dialog" :aria-label="`注释 ${annotation.label}`" :style="{ left: `${annotation.left}px`, top: `${annotation.top}px` }">
          <div class="reader-panel-heading"><h3>注释 <span>{{ annotation.label }}</span></h3><button class="icon-button" aria-label="收起注释" @click="annotation = null"><X :size="16" /></button></div>
          <p>{{ annotation.text }}</p>
        </aside>
      </Transition>

      <Transition name="reader-panel">
        <section v-if="settingsOpen" class="reader-settings" aria-label="阅读设置">
          <div class="reader-panel-heading">
            <div class="reader-settings-tabs" role="tablist" aria-label="阅读设置分类">
              <button v-if="file?.format === 'epub'" id="reader-type-tab" role="tab" :aria-selected="settingsTab === 'type'" aria-controls="reader-type-panel" @click="settingsTab = 'type'"><Type :size="17" />排版</button>
              <button id="reader-theme-tab" role="tab" :aria-selected="settingsTab === 'theme'" aria-controls="reader-theme-panel" @click="settingsTab = 'theme'"><Palette :size="16" />外观</button>
            </div>
            <button class="icon-button" aria-label="重置阅读设置" title="重置" @click="resetPreferences"><RotateCcw :size="17" /></button>
            <button class="icon-button" aria-label="收起阅读设置" @click="settingsOpen = false"><X :size="18" /></button>
          </div>
          <div class="reader-settings-scroll">
          <div v-if="settingsTab === 'type' && file?.format === 'epub'" id="reader-type-panel" class="reader-type-panel" role="tabpanel" aria-labelledby="reader-type-tab">
          <button class="reader-comfort" type="button" @click="useComfortableTypography"><WandSparkles :size="15" />舒适排版</button>
          <ReaderSlider v-model="preferences.fontSize" class="reader-slider--full" label="字号" v-bind="readerRanges.fontSize">
            <template #start><span class="reader-size-small">A</span></template>
            <template #end><span class="reader-size-large">A</span></template>
          </ReaderSlider>
          <ReaderSlider v-model="preferences.margin" label="边距" v-bind="readerRanges.margin">
            <template #icon><MoveHorizontal :size="14" /></template>
          </ReaderSlider>
          <ReaderSlider v-model="lineHeightPercent" label="行距" v-bind="readerRanges.lineHeightPercent" :format="value => `${value}%`">
            <template #icon><MoveVertical :size="14" /></template>
          </ReaderSlider>
          <div class="reader-setting-row">
            <span>字体</span>
            <ReaderFontPicker v-model="preferences.font" />
          </div>
          <div class="reader-setting-row">
            <span>字重</span>
            <div class="reader-segments" role="group" aria-label="字重"><button v-for="weight in weightChoices" :key="weight.value" :aria-pressed="preferences.fontWeight === weight.value" :style="{ fontWeight: weight.value }" @click="preferences.fontWeight = weight.value">{{ weight.label }}</button></div>
          </div>
          <label class="reader-setting-row"><span>首行缩进</span><input v-model="preferences.indent" type="checkbox" class="reader-switch" role="switch" aria-label="首行缩进"></label>
          <details class="reader-text-options">
            <summary>文字整理<ChevronRight :size="14" /></summary>
            <label class="reader-setting-row"><span>英文标点</span><input v-model="preferences.punctuation" type="checkbox" class="reader-switch" role="switch" aria-label="英文标点"></label>
            <label class="reader-setting-row"><span>中西文间距</span><input v-model="preferences.spacing" type="checkbox" class="reader-switch" role="switch" aria-label="中西文间距"></label>
            <p>中文, English 1 ~ 5</p>
          </details>
          <div class="reader-setting-row">
            <span>翻页</span>
            <div class="reader-segments" role="group" aria-label="翻页方式">
              <button :aria-pressed="preferences.flow === 'paginated'" @click="preferences.flow = 'paginated'"><Columns2 :size="15" />左右</button>
              <button :aria-pressed="preferences.flow === 'scrolled-doc'" @click="preferences.flow = 'scrolled-doc'"><ScrollText :size="15" />滚动</button>
            </div>
          </div>
          </div>
          <div v-if="settingsTab === 'theme'" id="reader-theme-panel" class="reader-theme-panel" role="tabpanel" aria-labelledby="reader-theme-tab">
            <div class="reader-theme-options" role="group" aria-label="阅读主题">
              <button v-for="(theme, key) in readerThemes" :key="key" :aria-label="`使用${theme.label}主题`" :aria-pressed="preferences.theme === key" :style="{ '--swatch-paper': theme.paper, '--swatch-ink': theme.ink }" @click="preferences.theme = key"><span class="reader-theme-sample">Aa<Check v-if="preferences.theme === key" :size="13" /></span><span>{{ theme.label }}</span></button>
            </div>
            <label class="reader-setting-row"><span>跟随系统</span><input type="checkbox" class="reader-switch" role="switch" aria-label="跟随系统外观" :checked="preferences.theme === 'system'" @change="followSystem"></label>
          </div>
          <div class="reader-setting-row reader-layout-setting">
            <span>页面</span>
            <div class="reader-segments" role="group" aria-label="页面布局"><button :aria-pressed="preferences.pages === 'auto'" @click="setPages('auto')">自动</button><button :aria-pressed="preferences.pages === 'single'" @click="setPages('single')">单页</button><button :aria-pressed="preferences.pages === 'double'" :disabled="stageWidth < 760 || (file?.format === 'epub' && preferences.flow !== 'paginated')" @click="setPages('double')">双页</button></div>
          </div>
          </div>
        </section>
      </Transition>

      <footer v-if="file" class="reader-bottom-bar">
        <button v-if="file?.format === 'epub'" class="icon-button" data-reader-trigger aria-label="目录" title="目录" :aria-expanded="tocOpen" @click="tocOpen = !tocOpen; settingsOpen = false; annotation = null"><List :size="21" /></button>
        <div v-if="file?.format === 'epub'" class="reader-pagination">
          <button class="icon-button" aria-label="上一页" title="上一页" :disabled="!readerReady || turning || atStart" @click="turn('prev')"><ChevronLeft :size="18" :stroke-width="1.5" /></button>
          <span aria-label="章节页码">{{ position }}</span>
          <button class="icon-button" aria-label="下一页" title="下一页" :disabled="!readerReady || turning || atEnd" @click="turn('next')"><ChevronRight :size="18" :stroke-width="1.5" /></button>
        </div>
        <button class="icon-button" :aria-label="palette.dark ? '日间阅读' : '夜间阅读'" :title="palette.dark ? '日间' : '夜间'" @click="toggleTheme"><Sun v-if="palette.dark" :size="19" /><Moon v-else :size="19" /></button>
        <button class="icon-button" data-reader-trigger aria-label="阅读设置" title="阅读设置" :aria-expanded="settingsOpen" @click="settingsOpen = !settingsOpen; tocOpen = false; annotation = null; settingsTab = file?.format === 'epub' ? settingsTab : 'theme'"><Type v-if="file?.format === 'epub'" :size="22" /><Palette v-else :size="21" /></button>
      </footer>
    </div>
  </main>
</template>
