<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { BookOpen, ChevronLeft, ChevronRight, ChevronDown, ArrowUpRight, CalendarDays, LockKeyhole } from 'lucide-vue-next'
import PageHeader from './PageHeader.vue'
import { bookCatalog } from '../catalog.ts'
import type { BookEdition } from '../domain/book-display.ts'
import CoverImage from './CoverImage.vue'
import { listPrivateBooks, listReadingDays } from '../domain/private-books.ts'
import { localDay, readingDuration, readingDurationParts, summarizeReading } from '../domain/reading.ts'
import type { ReadingDay } from '../domain/reading.ts'

const router = useRouter()
function read(bookId: string) { void router.push({ name: 'reader', params: { bookId } }) }
const days = shallowRef<ReadingDay[]>([])
const editions = shallowRef(new Map<string, BookEdition>())
const year = ref(new Date().getFullYear())
const error = ref('')
const today = ref(localDay(Date.now()))
const selectedDay = ref(today.value)
const calendar = ref<HTMLElement>()
const monthsPerPeriod = ref(12)
const tooltip = ref<{ day: string; time: number; x: number; y: number }>()
let calendarObserver: ResizeObserver | undefined
const summary = computed(() => summarizeReading(days.value))
const selected = computed(() => summary.value.byDay.get(selectedDay.value))
const duration = computed(() => {
  const [main, ...rest] = readingDurationParts(summary.value.milliseconds)
  return { ...main, rest: rest.map(part => `${part.value} ${part.unit}`).join(' ') }
})

const recentBooks = computed(() => [...summary.value.byBook].flatMap(([id, time]) => {
  const edition = editions.value.get(id)
  return edition && time.milliseconds > 0 ? [{ ...edition, time: time.milliseconds, lastRead: time.lastRead }] : []
}).sort((a, b) => b.lastRead - a.lastRead || a.book.id.localeCompare(b.book.id)).slice(0, 6))
const coverBooks = computed(() => recentBooks.value.filter(entry => !entry.book.trashed).slice(0, 3))
const selectedBooks = computed(() => (selected.value?.records ?? []).map(record => {
  const edition = editions.value.get(record.bookId)
  return { ...record, ...edition, title: edition?.title ?? '已移出的书籍' }
}))
const periods = computed(() => Array.from({ length: 12 / monthsPerPeriod.value }, (_, index) => index * monthsPerPeriod.value).map(month => {
  const start = new Date(year.value, month, 1)
  const end = new Date(year.value, month + monthsPerPeriod.value, 1)
  const offset = (start.getDay() + 6) % 7
  const count = Math.round((end.getTime() - start.getTime()) / 86_400_000)
  const weeks = Math.ceil((offset + count) / 7)
  const months = Array.from({ length: monthsPerPeriod.value }, (_, index) => {
    const elapsed = Math.round((new Date(year.value, month + index, 1).getTime() - start.getTime()) / 86_400_000)
    return { label: `${month + index + 1}月`, column: Math.floor((offset + elapsed) / 7) + 1 }
  })
  const cells = Array.from({ length: weeks * 7 }, (_, index) => {
    const date = new Date(year.value, month, index - offset + 1)
    const day = localDay(date.getTime())
    const time = summary.value.byDay.get(day)?.milliseconds ?? 0
    const level = time >= 7_200_000 ? 4 : time >= 3_600_000 ? 3 : time >= 1_800_000 ? 2 : time > 0 ? 1 : 0
    return { day, time, level, empty: date < start || date >= end, future: day > today.value }
  })
  return { month, months, weeks, cells }
}))
function showDay(event: Event, day: string, time: number) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  tooltip.value = { day, time, x: Math.max(100, Math.min(innerWidth - 100, rect.left + rect.width / 2)), y: rect.bottom + 10 }
}
function selectDay(event: MouseEvent, day: string, time: number) {
  selectedDay.value = day
  showDay(event, day, time)
}
async function moveDay(event: KeyboardEvent, day: string) {
  const offset: Record<string, number> = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }
  if (!(event.key in offset)) return
  event.preventDefault()
  const date = new Date(`${day}T12:00:00`)
  date.setDate(date.getDate() + offset[event.key])
  const next = localDay(date.getTime())
  if (!next.startsWith(String(year.value)) || next > today.value) return
  selectedDay.value = next
  await nextTick()
  calendar.value?.querySelector<HTMLButtonElement>(`[data-day="${next}"]:not(:disabled)`)?.focus()
}
watch(year, value => {
  selectedDay.value = value === Number(today.value.slice(0, 4)) ? today.value : `${value}-12-31`
})
onMounted(async () => {
  calendarObserver = new ResizeObserver(entries => {
    const width = entries[0].contentRect.width
    monthsPerPeriod.value = width >= 780 ? 12 : width >= 540 ? 6 : 4
    tooltip.value = undefined
  })
  calendarObserver.observe(calendar.value!)
  today.value = localDay(Date.now())
  selectedDay.value = year.value === Number(today.value.slice(0, 4)) ? today.value : `${year.value}-12-31`
  error.value = ''
  try {
    const [records, files] = await Promise.all([listReadingDays(), listPrivateBooks()])
    editions.value = new Map(files.map(book => [book.id, bookCatalog.describe(book)]))
    days.value = records
  }
  catch (cause) { error.value = cause instanceof Error ? cause.message : '阅读记录暂时无法读取' }
})
onBeforeUnmount(() => calendarObserver?.disconnect())
</script>

<template>
  <div class="standalone-page"><PageHeader /><main class="journal-page" aria-labelledby="journal-title">
    <div class="reading-journal">
      <header class="journal-heading"><BookOpen :size="20" /><h1 id="journal-title">我的阅读</h1></header>
      <p v-if="error" class="form-error" role="alert">{{ error }}</p>
      <div class="journal-summary">
        <div class="journal-time">
          <p>累计阅读</p>
          <div class="journal-duration"><strong>{{ duration.value }}</strong><span>{{ duration.unit }}</span><small v-if="duration.rest">{{ duration.rest }}</small></div>
          <div class="journal-milestones"><span><BookOpen :size="14" />{{ summary.byBook.size }} 本</span><span><CalendarDays :size="14" />{{ summary.byDay.size }} 天</span></div>
        </div>
        <div class="journal-covers" :class="{ 'journal-covers--single': coverBooks.length === 1 }">
          <button v-for="(entry, index) in coverBooks" :key="entry.book.id" class="journal-cover" :style="{ '--book-index': index }" :aria-label="`继续阅读《${entry.title}》`" @click="read(entry.book.id)">
            <CoverImage v-if="entry.item" :item="entry.item" eager /><BookOpen v-else :size="30" />
          </button>
          <button v-if="!coverBooks.length" class="journal-cover-empty" aria-label="导入电子书" @click="router.push({ name: 'library' })"><BookOpen :size="36" /><ArrowUpRight :size="16" /></button>
        </div>
      </div>
      <section ref="calendar" class="journal-calendar" aria-label="年度阅读热力图" @pointerleave="tooltip = undefined">
        <header class="journal-calendar-heading">
          <h3>阅读足迹</h3>
          <div class="journal-year"><button class="icon-button" aria-label="上一年" @click="year--"><ChevronLeft :size="16" /></button><span>{{ year }}</span><button class="icon-button" aria-label="下一年" :disabled="year >= new Date().getFullYear()" @click="year++"><ChevronRight :size="16" /></button></div>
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
        <Transition name="heat-tip"><div v-if="tooltip" id="reading-day-tip" class="journal-tooltip" role="tooltip" :style="{ left: `${tooltip.x}px`, top: `${tooltip.y}px` }"><span>{{ tooltip.day.replaceAll('-', '/') }}</span><strong>{{ readingDuration(tooltip.time) }}</strong></div></Transition>
      </section>
      <section class="journal-day" aria-label="当天阅读">
        <div class="journal-day-heading"><input v-model="selectedDay" type="date" aria-label="选择阅读日期" :min="`${year}-01-01`" :max="year === Number(today.slice(0, 4)) ? today : `${year}-12-31`"><span v-if="selected && selectedBooks.length > 1">{{ readingDuration(selected.milliseconds) }}</span></div>
        <div aria-live="polite">
          <button v-for="entry in selectedBooks" :key="entry.id" class="journal-book-row" :disabled="!entry.book || entry.book.trashed" @click="read(entry.bookId)"><CoverImage v-if="entry.item" :item="entry.item" /><BookOpen v-else :size="20" /><span>{{ entry.title }}</span><small>{{ readingDuration(entry.milliseconds) }}</small><ArrowUpRight :size="16" /></button>
          <p v-if="!selectedBooks.length" class="journal-empty-day"><BookOpen :size="18" /><span>没有阅读记录</span></p>
        </div>
      </section>
      <details v-if="recentBooks.length" class="journal-history">
        <summary>最近翻阅<small>{{ recentBooks.length }} 本</small><ChevronDown :size="15" /></summary>
        <button v-for="entry in recentBooks" :key="entry.book.id" class="journal-book-row" :disabled="entry.book.trashed" @click="read(entry.book.id)"><CoverImage v-if="entry.item" :item="entry.item" /><BookOpen v-else :size="20" /><span>{{ entry.title }}</span><small>{{ readingDuration(entry.time) }}</small><ArrowUpRight :size="16" /></button>
      </details>
      <footer class="journal-footer"><span title="仅记录本机前台阅读，闲置 5 分钟后暂停"><LockKeyhole :size="12" />仅本机</span><button @click="router.push({ name: 'library' })">电子书<ArrowUpRight :size="13" /></button></footer>
    </div>
  </main></div>
</template>
