<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import {
  BookOpen, BookPlus, CalendarDays, ChartNoAxesColumn, ChevronDown, ChevronLeft, ChevronRight,
  Clock, Flame, LibraryBig, LockKeyhole, Type,
} from '@lucide/vue'
import PageHeader from '../components/PageHeader.vue'
import CoverImage from '../components/CoverImage.vue'
import ReadingDatePicker from '../components/ReadingDatePicker.vue'
import { publicItems } from '../catalog.ts'
import { createBookCatalog } from '../domain/book-display.ts'
import type { BookEdition } from '../domain/book-display.ts'
import {
  computeReadingInsights,
  formatCharCount,
  formatLastReadDay,
  localDay,
  readingDuration,
  readingDurationParts,
} from '../domain/reading.ts'
import type { ReadingDay } from '../domain/reading.ts'
import {
  buildReadingCalendarPeriods,
  buildRecentReadingCalendarPeriod,
  defaultSelectedDayForYear,
  monthsPerCalendarPeriod,
  rankRecentBooks,
  shiftCalendarDay,
} from '../domain/reading-calendar.ts'
import { listPrivateBookMetadata } from '../storage/private-books.ts'
import { listReadingDays } from '../storage/reading-log.ts'
import { listUserEntries } from '../storage/user-entries.ts'
import { notePosition } from '../domain/reader-notes.ts'
import { SHELF_SYNCED_EVENT } from '../composables/useShelfSync.ts'

const router = useRouter()
function read(bookId: string) { void router.push({ name: 'reader', params: { bookId } }) }
const days = shallowRef<ReadingDay[]>([])
const editions = shallowRef(new Map<string, BookEdition>())
const today = ref(localDay(Date.now()))
const currentYear = computed(() => Number(today.value.slice(0, 4)))
const year = ref(currentYear.value)
const error = ref('')
const selectedDay = ref(today.value)
const calendar = ref<HTMLElement>()
const monthsPerPeriod = ref<12 | 6 | 4>(12)
const expandMobileCalendar = ref(false)
const compactCalendar = computed(() => monthsPerPeriod.value === 4)
const recentCalendarMode = computed(() => compactCalendar.value && !expandMobileCalendar.value)
const tooltip = ref<{ day: string; time: number; x: number; y: number; maxWidth: number }>()
const tooltipElement = ref<HTMLElement>()
let calendarObserver: ResizeObserver | undefined
let calendarFrame = 0
let midnightTimer: number
let active = true

const insights = computed(() => computeReadingInsights(days.value, today.value))
const summary = computed(() => insights.value.summary)
const selected = computed(() => summary.value.byDay.get(selectedDay.value))
const duration = computed(() => {
  const [main, ...rest] = readingDurationParts(summary.value.milliseconds)
  return { ...main, rest: rest.map(part => `${part.value} ${part.unit}`).join(' ') }
})
const recentBooks = computed(() => rankRecentBooks(summary.value, editions.value))
const coverBooks = computed(() => recentBooks.value.slice(0, 3))
const selectedBooks = computed(() => (selected.value?.records ?? []).map(record => {
  const edition = editions.value.get(record.bookId)
  return { ...record, ...edition, title: edition?.title ?? '已移出的书籍' }
}))
const shareRows = computed(() => insights.value.bookShares.map(share => {
  const edition = editions.value.get(share.bookId)
  return {
    ...share,
    edition,
    title: edition?.title ?? '已移出的书籍',
    disabled: !edition || edition.book.trashed,
    percent: Math.round(share.ratio * 100),
  }
}))
const periods = computed(() => {
  if (recentCalendarMode.value) {
    return [buildRecentReadingCalendarPeriod(year.value, selectedDay.value, summary.value.byDay, today.value, 3)]
  }
  return buildReadingCalendarPeriods(year.value, monthsPerPeriod.value, summary.value.byDay, today.value)
})

function shortMinutes(milliseconds: number) {
  if (milliseconds <= 0) return ''
  const mins = Math.round(milliseconds / 60_000)
  if (mins >= 60) return `${(mins / 60).toFixed(1).replace(/\.0$/, '')}h`
  return mins > 0 ? `${mins}m` : '<1m'
}

function hideDay() { tooltip.value = undefined }

function dayButton(day: string) {
  return calendar.value?.querySelector<HTMLButtonElement>(`[data-day="${day}"]:not(:disabled)`)
}

async function showDay(event: Event, day: string, time: number) {
  if (event instanceof PointerEvent && event.type === 'pointerenter' && event.pointerType === 'touch') return
  const viewport = window.visualViewport
  // 日历内边界已经避开横屏安全区，缩放后再与可视视口取交集。
  const bounds = calendar.value!.getBoundingClientRect()
  const viewportLeft = viewport?.offsetLeft ?? 0
  const viewportWidth = viewport?.width ?? document.documentElement.clientWidth
  const left = Math.max(bounds.left, viewportLeft)
  const width = Math.min(bounds.right, viewportLeft + viewportWidth) - left
  const top = viewport?.offsetTop ?? 0
  const height = viewport?.height ?? document.documentElement.clientHeight
  const current = { day, time, x: left, y: top, maxWidth: width - 20 }
  tooltip.value = current
  await nextTick()
  const element = tooltipElement.value
  if (tooltip.value?.day !== day || !element) return
  // 紧凑日历换月时会替换整组格子，等新格子定位后再测量。
  const rect = dayButton(day)?.getBoundingClientRect()
  if (!rect) return hideDay()
  const panel = { width: element.offsetWidth, height: element.offsetHeight }
  const position = notePosition(
    { left: rect.left - left + (rect.width - panel.width) / 2, top: rect.top - top, bottom: rect.bottom - top },
    panel,
    { width, height },
  )
  tooltip.value = { ...current, x: left + position.left, y: top + position.top }
}
const activeDays = computed(() => {
  const result = new Set<string>()
  for (const [day, entry] of summary.value.byDay) {
    if (entry.milliseconds > 0) result.add(day)
  }
  return result
})
function selectDate(day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day > today.value) return
  selectedDay.value = day
  year.value = Number(day.slice(0, 4))
}
function changeYear(delta: number) {
  const next = Math.min(currentYear.value, year.value + delta)
  if (next === year.value) return
  year.value = next
  selectedDay.value = defaultSelectedDayForYear(next, today.value)
  hideDay()
}
function pickToday() {
  selectDate(today.value)
  hideDay()
}
function pickDateFromPicker(day: string) {
  selectDate(day)
  hideDay()
}
function refreshToday() {
  const wasToday = selectedDay.value === today.value
  const now = new Date()
  today.value = localDay(now.getTime())
  if (wasToday && selectedDay.value !== today.value) pickToday()
  clearTimeout(midnightTimer)
  const midnight = new Date(now).setHours(24, 0, 0, 0)
  midnightTimer = window.setTimeout(refreshToday, midnight - now.getTime())
}
function onWindowPointerDown(event: PointerEvent) {
  const target = event.target as Node | null
  if (tooltip.value && !(target instanceof Element && target.closest('[data-day]'))) hideDay()
}
function onWindowKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') hideDay()
}
function selectDay(event: MouseEvent, day: string, time: number) {
  selectDate(day)
  showDay(event, day, time)
}
async function moveDay(event: KeyboardEvent, day: string) {
  const offsets: Record<string, number> = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }
  if (!(event.key in offsets)) return
  event.preventDefault()
  const next = shiftCalendarDay(day, offsets[event.key], year.value, today.value, recentCalendarMode.value)
  if (!next) return
  selectDate(next)
  await nextTick()
  dayButton(next)?.focus()
}
async function loadReadingData() {
  error.value = ''
  try {
    const [records, files, entries] = await Promise.all([
      listReadingDays(),
      listPrivateBookMetadata(),
      listUserEntries().catch(() => []),
    ])
    if (!active) return
    const catalog = createBookCatalog(publicItems, entries)
    editions.value = new Map(files.map(book => [book.id, catalog.describe(book)]))
    days.value = records
  } catch (cause) {
    if (active) error.value = cause instanceof Error ? cause.message : '阅读记录暂时无法读取'
  }
}

function handleSynced() {
  void loadReadingData()
}

onMounted(async () => {
  if (calendar.value) monthsPerPeriod.value = monthsPerCalendarPeriod(calendar.value.clientWidth)
  calendarObserver = new ResizeObserver(entries => {
    const next = monthsPerCalendarPeriod(entries[0].contentRect.width)
    cancelAnimationFrame(calendarFrame)
    calendarFrame = requestAnimationFrame(() => {
      if (monthsPerPeriod.value === next) return
      monthsPerPeriod.value = next
      hideDay()
    })
  })
  calendarObserver.observe(calendar.value!)
  window.addEventListener('scroll', hideDay, { passive: true })
  window.addEventListener('resize', hideDay)
  window.addEventListener('orientationchange', hideDay)
  window.visualViewport?.addEventListener('resize', hideDay)
  window.visualViewport?.addEventListener('scroll', hideDay)
  document.addEventListener('visibilitychange', refreshToday)
  window.addEventListener('pointerdown', onWindowPointerDown)
  window.addEventListener('keydown', onWindowKeydown)
  window.addEventListener(SHELF_SYNCED_EVENT, handleSynced)
  refreshToday()
  await loadReadingData()
})
onBeforeUnmount(() => {
  active = false
  cancelAnimationFrame(calendarFrame)
  calendarObserver?.disconnect()
  window.removeEventListener('scroll', hideDay)
  window.removeEventListener('resize', hideDay)
  window.removeEventListener('orientationchange', hideDay)
  window.visualViewport?.removeEventListener('resize', hideDay)
  window.visualViewport?.removeEventListener('scroll', hideDay)
  document.removeEventListener('visibilitychange', refreshToday)
  clearTimeout(midnightTimer)
  window.removeEventListener('pointerdown', onWindowPointerDown)
  window.removeEventListener('keydown', onWindowKeydown)
  window.removeEventListener(SHELF_SYNCED_EVENT, handleSynced)
})
</script>

<template>
  <div class="standalone-page"><PageHeader /><main class="journal-page" aria-labelledby="journal-title">
    <div class="reading-journal">
      <header class="journal-heading"><ChartNoAxesColumn :size="20" /><h1 id="journal-title">我的阅读</h1></header>
      <p v-if="error" class="form-error" role="alert">{{ error }}</p>
      <div class="journal-summary">
        <div class="journal-time">
          <p>累计阅读</p>
          <div class="journal-duration"><strong>{{ duration.value }}</strong><span>{{ duration.unit }}</span><small v-if="duration.rest">{{ duration.rest }}</small></div>
          <div class="journal-milestones">
            <span><LibraryBig :size="14" />{{ summary.byBook.size }} 本</span>
            <span><CalendarDays :size="14" />{{ summary.byDay.size }} 天</span>
            <span v-if="insights.totalChars > 0"><Type :size="14" />{{ formatCharCount(insights.totalChars) }}</span>
          </div>
        </div>
        <div class="journal-covers" :class="{ 'journal-covers--single': coverBooks.length === 1 }">
          <button v-for="(entry, index) in coverBooks" :key="entry.book.id" class="journal-cover" :style="{ '--book-index': index }" :aria-label="`继续阅读《${entry.title}》`" @click="read(entry.book.id)">
            <CoverImage v-if="entry.item" :item="entry.item" eager /><BookOpen v-else :size="26" />
          </button>
          <button v-if="!coverBooks.length" class="journal-cover-empty" aria-label="去导入电子书" @click="router.push({ name: 'library' })">
            <BookPlus :size="26" />
            <span>去导入</span>
          </button>
        </div>
      </div>

      <div class="journal-insights" aria-label="核心阅读指标">
        <div class="journal-insight">
          <span><Flame :size="12" />连续阅读</span>
          <strong>{{ insights.currentStreak }} 天</strong>
          <small>{{ insights.longestStreak > 0 ? `最长 ${insights.longestStreak} 天` : '开启第一天' }}</small>
        </div>
        <div class="journal-insight">
          <span><Type :size="12" />估算字数</span>
          <strong>{{ formatCharCount(insights.totalChars) }}</strong>
          <small>{{ insights.charsPerMinute > 0 ? `约 ${insights.charsPerMinute} 字/分` : '按阅读进度估算' }}</small>
        </div>
        <div class="journal-insight">
          <span><CalendarDays :size="12" />本月阅读</span>
          <strong><span v-for="part in readingDurationParts(insights.monthMilliseconds)" :key="part.unit">{{ part.value }} {{ part.unit }}</span></strong>
          <small>活跃 {{ insights.monthActiveDays }} 天</small>
        </div>
        <div class="journal-insight">
          <span><Clock :size="12" />日均时长</span>
          <strong><span v-for="part in readingDurationParts(insights.averageDailyMilliseconds)" :key="part.unit">{{ part.value }} {{ part.unit }}</span></strong>
          <small>按活跃日计算</small>
        </div>
      </div>

      <div class="journal-bento" aria-label="阅读分析">
        <section class="journal-card" aria-label="近 7 天阅读趋势">
          <header class="journal-card-head">
            <h3>近 7 天阅读</h3>
            <small>{{ readingDuration(insights.weekMilliseconds) }}</small>
          </header>
          <div class="journal-week-bars">
            <div v-for="bar in insights.recent7Days" :key="bar.day" class="journal-week-col" :class="{ 'is-today': bar.isToday }">
              <span class="journal-week-val">{{ shortMinutes(bar.milliseconds) }}</span>
              <div class="journal-week-track">
                <i class="journal-week-fill" :style="{ height: bar.milliseconds > 0 && insights.weekMaxMilliseconds > 0 ? `${Math.max(10, Math.round((bar.milliseconds / insights.weekMaxMilliseconds) * 100))}%` : '4px' }" :class="{ 'is-empty': bar.milliseconds === 0 }"></i>
              </div>
              <span class="journal-week-day">{{ bar.isToday ? '今' : bar.weekday }}</span>
            </div>
          </div>
        </section>

        <section class="journal-card" aria-label="24 小时阅读节律">
          <header class="journal-card-head">
            <h3>阅读时段分布</h3>
            <small>{{ insights.peakSlot ? `偏好 ${insights.peakSlot.label}${insights.hasUntrackedSlots ? ' · 仅含已记录时段' : ''}` : '暂无记录' }}</small>
          </header>
          <div class="journal-rhythm">
            <div v-for="slot in insights.timeSlots" :key="slot.key" class="journal-rhythm-row">
              <span class="journal-rhythm-label">{{ slot.label }}<small>{{ slot.range }}</small></span>
              <div class="journal-rhythm-track"><i :style="{ width: `${Math.round(slot.ratio * 100)}%` }"></i></div>
              <span class="journal-rhythm-pct">{{ Math.round(slot.ratio * 100) }}%</span>
            </div>
          </div>
        </section>

        <section v-if="shareRows.length" class="journal-card journal-card--full" aria-label="单书投入占比">
          <header class="journal-card-head">
            <h3>单书投入占比</h3>
            <small>按累计时长排行</small>
          </header>
          <div class="journal-shares">
            <button v-for="row in shareRows" :key="row.bookId" class="journal-share-row" :disabled="row.disabled" @click="read(row.bookId)">
              <div class="journal-share-top">
                <span class="journal-share-title">{{ row.title }}</span>
                <span class="journal-share-meta">
                  <small v-if="row.chars > 0">{{ formatCharCount(row.chars) }} · </small>{{ readingDuration(row.milliseconds) }} · <b>{{ row.percent || '<1' }}%</b>
                </span>
              </div>
              <div class="journal-share-track"><i :style="{ width: `${row.ratio * 100}%` }"></i></div>
            </button>
          </div>
        </section>
      </div>

      <section ref="calendar" class="journal-calendar" aria-label="年度阅读热力图" @pointerleave="tooltip = undefined">
        <header class="journal-calendar-heading">
          <h3>阅读足迹</h3>
          <div class="journal-calendar-controls">
            <button
              v-if="compactCalendar"
              class="journal-range-toggle"
              :aria-pressed="expandMobileCalendar"
              @click="expandMobileCalendar = !expandMobileCalendar; hideDay()"
            >{{ expandMobileCalendar ? '近 3 个月' : '展开全年' }}</button>
            <div class="journal-year"><button class="icon-button" aria-label="上一年" @click="changeYear(-1)"><ChevronLeft :size="16" /></button><span>{{ year }}</span><button class="icon-button" aria-label="下一年" :disabled="year >= currentYear" @click="changeYear(1)"><ChevronRight :size="16" /></button></div>
          </div>
        </header>
        <div class="journal-calendar-periods">
          <div v-for="period in periods" :key="period.month" class="journal-calendar-period" :style="{ '--weeks': period.weeks }">
            <div class="journal-months"><span v-for="month in period.months" :key="month.label" :style="{ gridColumn: month.column }">{{ month.label }}</span></div>
            <div class="journal-weekdays" aria-hidden="true"><span style="grid-row: 1">一</span><span style="grid-row: 3">三</span><span style="grid-row: 5">五</span></div>
            <div class="journal-heatmap">
              <button v-for="(cell, index) in period.cells" :key="index" :data-day="cell.empty ? undefined : cell.day" :class="[`heat-${cell.level}`, { 'heat-empty': cell.empty, 'heat-future': cell.future, 'heat-today': cell.day === today }]" :disabled="cell.empty || cell.future" :tabindex="cell.day === selectedDay && !cell.empty ? 0 : -1" :aria-pressed="!cell.empty && cell.day === selectedDay" :aria-label="cell.empty ? undefined : `${cell.day}，${readingDuration(cell.time)}`" :aria-describedby="tooltip?.day === cell.day && !cell.empty ? 'reading-day-tip' : undefined" :aria-hidden="cell.empty" @pointerenter="!cell.empty && !cell.future && showDay($event, cell.day, cell.time)" @focus="showDay($event, cell.day, cell.time)" @blur="tooltip = undefined" @click="selectDay($event, cell.day, cell.time)" @keydown="moveDay($event, cell.day)"></button>
            </div>
          </div>
        </div>
        <div class="journal-legend"><span>少</span><i v-for="level in [0, 1, 2, 3, 4]" :key="level" :class="`heat-${level}`"></i><span>多</span></div>
        <Teleport to="body">
          <Transition name="heat-tip">
            <div
              v-if="tooltip" id="reading-day-tip" ref="tooltipElement" class="journal-tooltip" role="tooltip"
              :style="{ left: `${tooltip.x}px`, top: `${tooltip.y}px`, maxWidth: `${tooltip.maxWidth}px` }"
            >
              <span>{{ tooltip.day.replaceAll('-', '/') }}</span>
              <strong>{{ readingDuration(tooltip.time) }}</strong>
            </div>
          </Transition>
        </Teleport>
      </section>

      <section class="journal-day" aria-label="当天阅读">
        <div class="journal-day-heading">
          <ReadingDatePicker :model-value="selectedDay" :today="today" :active-days="activeDays" @update:model-value="pickDateFromPicker" @pick-today="pickToday" />
          <span v-if="selected">{{ readingDuration(selected.milliseconds) }}</span>
        </div>
        <div aria-live="polite">
          <button v-for="entry in selectedBooks" :key="entry.id" class="journal-book-row" :disabled="!entry.book || entry.book.trashed" @click="read(entry.bookId)"><CoverImage v-if="entry.item" :item="entry.item" /><span v-else class="journal-book-placeholder" aria-hidden="true"><BookOpen :size="18" /></span><span class="journal-book-title">{{ entry.title }}</span><small>{{ readingDuration(entry.milliseconds) }}</small><ChevronRight :size="16" /></button>
          <p v-if="!selectedBooks.length" class="journal-empty-day"><CalendarDays :size="16" /><span>这一天没有阅读记录</span></p>
        </div>
      </section>

      <details v-if="recentBooks.length" class="journal-history" open>
        <summary>最近翻阅<small>{{ recentBooks.length }} 本</small><ChevronDown :size="15" /></summary>
        <button v-for="entry in recentBooks" :key="entry.book.id" class="journal-book-row" @click="read(entry.book.id)">
          <CoverImage v-if="entry.item" :item="entry.item" />
          <span v-else class="journal-book-placeholder" aria-hidden="true"><BookOpen :size="18" /></span>
          <span class="journal-book-copy">
            <span class="journal-book-title">{{ entry.title }}</span>
            <time class="journal-book-date" :datetime="entry.lastReadDay">最近 {{ formatLastReadDay(entry.lastReadDay, today) }}</time>
          </span>
          <small class="journal-book-time">
            <span>累计</span>
            <span v-for="part in readingDurationParts(entry.time)" :key="part.unit">{{ part.value }} {{ part.unit }}</span>
          </small>
          <ChevronRight :size="16" />
        </button>
      </details>

      <footer class="journal-footer"><span><LockKeyhole :size="12" />记录存本机</span><button @click="router.push({ name: 'library' })"><LibraryBig :size="13" />我的电子书<ChevronRight :size="13" /></button></footer>
    </div>
  </main></div>
</template>
