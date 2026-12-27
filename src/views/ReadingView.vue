<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
  BookOpen, BookPlus, Calendar, CalendarDays, ChartNoAxesColumn, ChevronDown, ChevronLeft, ChevronRight,
  Clock, Flame, LibraryBig, LockKeyhole, Type,
} from '@lucide/vue'
import PageHeader from '../components/PageHeader.vue'
import CoverImage from '../components/CoverImage.vue'
import { bookCatalog } from '../catalog.ts'
import type { BookEdition } from '../domain/book-display.ts'
import {
  computeReadingInsights,
  formatCharCount,
  formatChineseDate,
  formatLastReadDay,
  localDay,
  readingDuration,
  readingDurationParts,
  summarizeReading,
} from '../domain/reading.ts'
import type { ReadingDay } from '../domain/reading.ts'
import {
  buildReadingCalendarPeriods,
  buildRecentReadingCalendarPeriod,
  defaultSelectedDayForYear,
  normalizeSelectedDay,
  monthsPerCalendarPeriod,
  rankRecentBooks,
  shiftCalendarDay,
} from '../domain/reading-calendar.ts'
import { listPrivateBookMetadata } from '../storage/private-books.ts'
import { listReadingDays } from '../storage/reading-log.ts'
import { notePosition } from '../domain/reader-notes.ts'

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
const tooltip = ref<{ day: string; time: number; x: number; y: number }>()
const tooltipElement = ref<HTMLElement>()
let calendarObserver: ResizeObserver | undefined
let calendarFrame = 0
let active = true

const summary = computed(() => summarizeReading(days.value))
const insights = computed(() => computeReadingInsights(days.value, today.value))
const selected = computed(() => summary.value.byDay.get(selectedDay.value))
const duration = computed(() => {
  const [main, ...rest] = readingDurationParts(summary.value.milliseconds)
  return { ...main, rest: rest.map(part => `${part.value} ${part.unit}`).join(' ') }
})
const recentBooks = computed(() => rankRecentBooks(summary.value, editions.value))
const coverBooks = computed(() => recentBooks.value.filter(entry => !entry.book.trashed).slice(0, 3))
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
    percent: Math.max(1, Math.round(share.ratio * 100)),
  }
}))
const periods = computed(() => {
  if (compactCalendar.value && !expandMobileCalendar.value) {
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

async function showDay(event: Event, day: string, time: number) {
  if (event instanceof PointerEvent && event.type === 'pointerenter' && event.pointerType === 'touch') return
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const current = { day, time, x: rect.left, y: rect.bottom + 10 }
  tooltip.value = current
  await nextTick()
  const element = tooltipElement.value
  if (tooltip.value?.day !== day || !element) return
  const { offsetWidth: width, offsetHeight: height } = element
  const position = notePosition(
    { left: rect.left + (rect.width - width) / 2, top: rect.top, bottom: rect.bottom },
    { width, height },
    { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight },
  )
  tooltip.value = { ...current, x: position.left, y: position.top }
}
function selectDay(event: MouseEvent, day: string, time: number) {
  selectedDay.value = day
  showDay(event, day, time)
}
function selectDate(event: Event) {
  const input = event.target as HTMLInputElement
  selectedDay.value = normalizeSelectedDay(input.value, year.value, today.value)
  input.value = selectedDay.value
}
async function moveDay(event: KeyboardEvent, day: string) {
  const offsets: Record<string, number> = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }
  if (!(event.key in offsets)) return
  event.preventDefault()
  const next = shiftCalendarDay(day, offsets[event.key], year.value, today.value)
  if (!next) return
  selectedDay.value = next
  await nextTick()
  calendar.value?.querySelector<HTMLButtonElement>(`[data-day="${next}"]:not(:disabled)`)?.focus()
}
watch(year, value => {
  hideDay()
  selectedDay.value = defaultSelectedDayForYear(value, today.value)
})
onMounted(async () => {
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
  today.value = localDay(Date.now())
  selectedDay.value = defaultSelectedDayForYear(year.value, today.value)
  error.value = ''
  try {
    const [records, files] = await Promise.all([listReadingDays(), listPrivateBookMetadata()])
    if (!active) return
    editions.value = new Map(files.map(book => [book.id, bookCatalog.describe(book)]))
    days.value = records
  } catch (cause) {
    if (active) error.value = cause instanceof Error ? cause.message : '阅读记录暂时无法读取'
  }
})
onBeforeUnmount(() => {
  active = false
  cancelAnimationFrame(calendarFrame)
  calendarObserver?.disconnect()
  window.removeEventListener('scroll', hideDay)
  window.removeEventListener('resize', hideDay)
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
          <span><Type :size="12" />已读字数</span>
          <strong>{{ formatCharCount(insights.totalChars) }}</strong>
          <small>{{ insights.charsPerMinute > 0 ? `约 ${insights.charsPerMinute} 字/分` : '阅读时自动累计' }}</small>
        </div>
        <div class="journal-insight">
          <span><CalendarDays :size="12" />本月阅读</span>
          <strong>{{ readingDuration(insights.monthMilliseconds) }}</strong>
          <small>活跃 {{ insights.monthActiveDays }} 天</small>
        </div>
        <div class="journal-insight">
          <span><Clock :size="12" />日均时长</span>
          <strong>{{ readingDuration(insights.averageDailyMilliseconds) }}</strong>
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
            <small>{{ insights.peakSlot ? `偏好 ${insights.peakSlot.label}` : '暂无记录' }}</small>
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
                  <small v-if="row.chars > 0">{{ formatCharCount(row.chars) }} · </small>{{ readingDuration(row.milliseconds) }} · <b>{{ row.percent }}%</b>
                </span>
              </div>
              <div class="journal-share-track"><i :style="{ width: `${row.percent}%` }"></i></div>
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
            <div class="journal-year"><button class="icon-button" aria-label="上一年" @click="year--"><ChevronLeft :size="16" /></button><span>{{ year }}</span><button class="icon-button" aria-label="下一年" :disabled="year >= currentYear" @click="year++"><ChevronRight :size="16" /></button></div>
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
        <Transition name="heat-tip"><div v-if="tooltip" id="reading-day-tip" ref="tooltipElement" class="journal-tooltip" role="tooltip" :style="{ left: `${tooltip.x}px`, top: `${tooltip.y}px` }"><span>{{ tooltip.day.replaceAll('-', '/') }}</span><strong>{{ readingDuration(tooltip.time) }}</strong></div></Transition>
      </section>

      <section class="journal-day" aria-label="当天阅读">
        <div class="journal-day-heading">
          <label class="journal-date-trigger">
            <span>{{ formatChineseDate(selectedDay) }}</span>
            <Calendar :size="14" />
            <input :value="selectedDay" type="date" aria-label="选择阅读日期" :min="`${year}-01-01`" :max="year === currentYear ? today : `${year}-12-31`" @change="selectDate">
          </label>
          <span v-if="selected">{{ readingDuration(selected.milliseconds) }}</span>
        </div>
        <div aria-live="polite">
          <button v-for="entry in selectedBooks" :key="entry.id" class="journal-book-row" :disabled="!entry.book || entry.book.trashed" @click="read(entry.bookId)"><CoverImage v-if="entry.item" :item="entry.item" /><span v-else class="journal-book-placeholder" aria-hidden="true"><BookOpen :size="18" /></span><span class="journal-book-title">{{ entry.title }}</span><small>{{ readingDuration(entry.milliseconds) }}</small><ChevronRight :size="16" /></button>
          <p v-if="!selectedBooks.length" class="journal-empty-day"><CalendarDays :size="16" /><span>这一天没有阅读记录</span></p>
        </div>
      </section>

      <details v-if="recentBooks.length" class="journal-history">
        <summary>最近翻阅<small>{{ recentBooks.length }} 本</small><ChevronDown :size="15" /></summary>
        <button v-for="entry in recentBooks" :key="entry.book.id" class="journal-book-row" :disabled="entry.book.trashed" @click="read(entry.book.id)"><CoverImage v-if="entry.item" :item="entry.item" /><span v-else class="journal-book-placeholder" aria-hidden="true"><BookOpen :size="18" /></span><span class="journal-book-copy"><span class="journal-book-title">{{ entry.title }}</span><small v-if="entry.lastRead" class="journal-book-date">最近 {{ formatLastReadDay(entry.lastRead, today) }}</small></span><small>{{ readingDuration(entry.time) }}</small><ChevronRight :size="16" /></button>
      </details>

      <footer class="journal-footer"><span><LockKeyhole :size="12" />记录存本机</span><button @click="router.push({ name: 'library' })"><LibraryBig :size="13" />我的电子书<ChevronRight :size="13" /></button></footer>
    </div>
  </main></div>
</template>
