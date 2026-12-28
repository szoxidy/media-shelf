<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { Calendar, ChevronLeft, ChevronRight } from '@lucide/vue'
import { formatChineseDate } from '../domain/reading.ts'
import { notePosition } from '../domain/reader-notes.ts'

const props = defineProps<{
  modelValue: string
  today: string
  activeDays: ReadonlySet<string>
}>()

const emit = defineEmits<{ 'update:modelValue': [day: string]; 'pick-today': [] }>()

const open = ref(false)
const wrap = ref<HTMLElement>()
const trigger = ref<HTMLButtonElement>()
const popover = ref<HTMLElement>()
const popoverStyle = ref<Record<string, string>>({})
const todayYear = computed(() => Number(props.today.slice(0, 4)))
const todayMonth = computed(() => Number(props.today.slice(5, 7)))
const pickerYear = ref(todayYear.value)
const pickerMonth = ref(todayMonth.value)
const canGoNextMonth = computed(() =>
  pickerYear.value < todayYear.value || (pickerYear.value === todayYear.value && pickerMonth.value < todayMonth.value),
)
let listeners: AbortController | undefined

function syncPickerMonth(day: string) {
  const source = /^\d{4}-\d{2}-\d{2}$/.test(day) && day <= props.today ? day : props.today
  pickerYear.value = Number(source.slice(0, 4))
  pickerMonth.value = Number(source.slice(5, 7))
}

const cells = computed(() => {
  const leadingBlanks = (new Date(pickerYear.value, pickerMonth.value - 1, 1).getDay() + 6) % 7
  const totalDays = new Date(pickerYear.value, pickerMonth.value, 0).getDate()
  return [
    ...Array.from({ length: leadingBlanks }, () => ({ empty: true as const })),
    ...Array.from({ length: totalDays }, (_, i) => {
      const label = i + 1
      const day = `${pickerYear.value}-${String(pickerMonth.value).padStart(2, '0')}-${String(label).padStart(2, '0')}`
      return { empty: false as const, day, label, future: day > props.today, active: props.activeDays.has(day), today: day === props.today }
    }),
  ]
})

function positionPopover() {
  if (!open.value || !trigger.value) return
  const rect = trigger.value.getBoundingClientRect()
  const vp = window.visualViewport
  const vpLeft = vp?.offsetLeft ?? 0
  const vpTop = vp?.offsetTop ?? 0
  const vpWidth = vp?.width ?? document.documentElement.clientWidth
  const vpHeight = vp?.height ?? window.innerHeight
  const width = Math.min(276, Math.max(220, vpWidth - 16))
  const maxHeight = Math.max(120, Math.floor(vpHeight - 16))
  const height = Math.min(popover.value?.scrollHeight || 280, maxHeight)
  const pos = notePosition(
    { left: rect.left - vpLeft, top: rect.top - vpTop, bottom: rect.bottom - vpTop },
    { width, height },
    { width: vpWidth, height: vpHeight },
  )
  popoverStyle.value = { left: `${Math.round(vpLeft + pos.left)}px`, top: `${Math.round(vpTop + pos.top)}px`, width: `${Math.round(width)}px`, maxHeight: `${maxHeight}px` }
}

function close(restoreFocus = false) {
  if (!open.value) return
  open.value = false
  if (restoreFocus) trigger.value?.focus({ preventScroll: true })
}

async function toggle() {
  open.value = !open.value
  if (!open.value) return
  syncPickerMonth(props.modelValue)
  await nextTick()
  positionPopover()
  popover.value?.querySelector<HTMLButtonElement>('.journal-date-cell.is-selected, .journal-date-cell:not(:disabled)')?.focus({ preventScroll: true })
}

function shiftMonth(delta: number) {
  if (delta > 0 && !canGoNextMonth.value) return
  const shifted = new Date(pickerYear.value, pickerMonth.value - 1 + delta, 1)
  pickerYear.value = shifted.getFullYear()
  pickerMonth.value = shifted.getMonth() + 1
  void nextTick().then(positionPopover)
}

function pickDay(day: string) {
  if (day > props.today) return
  emit('update:modelValue', day)
  close(true)
}

function pickToday() {
  syncPickerMonth(props.today)
  emit('pick-today')
  close(true)
}

watch(open, isOpen => {
  listeners?.abort()
  listeners = undefined
  if (!isOpen) return
  listeners = new AbortController()
  const { signal } = listeners
  window.addEventListener('scroll', positionPopover, { passive: true, signal })
  window.addEventListener('resize', positionPopover, { signal })
  window.addEventListener('orientationchange', positionPopover, { signal })
  window.visualViewport?.addEventListener('resize', positionPopover, { signal })
  window.visualViewport?.addEventListener('scroll', positionPopover, { signal })
  window.addEventListener('pointerdown', event => {
    const target = event.target as Node | null
    if (!wrap.value?.contains(target) && !popover.value?.contains(target)) close(false)
  }, { signal })
  window.addEventListener('keydown', event => { if (event.key === 'Escape') close(true) }, { signal })
})

watch(() => props.modelValue, () => { open.value = false })

onBeforeUnmount(() => listeners?.abort())
</script>

<template>
  <div ref="wrap" class="journal-date-wrap">
    <button ref="trigger" type="button" class="journal-date-trigger" :aria-expanded="open" aria-haspopup="dialog" aria-label="选择阅读日期" @click="toggle">
      <span>{{ formatChineseDate(modelValue) }}</span>
      <Calendar :size="14" />
    </button>
    <Teleport to="body">
      <Transition name="heat-tip">
        <div v-if="open" ref="popover" class="journal-date-popover" role="dialog" aria-label="选择阅读日期" :style="popoverStyle">
          <div class="journal-date-popover-head">
            <button type="button" class="icon-button" aria-label="上一月" @click="shiftMonth(-1)"><ChevronLeft :size="15" /></button>
            <span>{{ pickerYear }} 年 {{ pickerMonth }} 月</span>
            <button type="button" class="icon-button" aria-label="下一月" :disabled="!canGoNextMonth" @click="shiftMonth(1)"><ChevronRight :size="15" /></button>
          </div>
          <div class="journal-date-weekdays" aria-hidden="true"><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span></div>
          <div class="journal-date-grid">
            <template v-for="(cell, index) in cells" :key="index">
              <span v-if="cell.empty" class="journal-date-blank" aria-hidden="true"></span>
              <button v-else type="button" class="journal-date-cell" :class="{ 'is-selected': cell.day === modelValue, 'is-today': cell.today, 'has-reading': cell.active }" :disabled="cell.future" :aria-pressed="cell.day === modelValue" :aria-label="`${formatChineseDate(cell.day)}${cell.active ? '，有阅读记录' : ''}`" @click="pickDay(cell.day)">
                <span>{{ cell.label }}</span>
                <i v-if="cell.active" aria-hidden="true"></i>
              </button>
            </template>
          </div>
          <div v-if="modelValue !== today" class="journal-date-popover-foot">
            <button type="button" class="text-button" @click="pickToday">回到今天</button>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>
