<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { Check, ChevronDown, LoaderCircle, RotateCcw } from 'lucide-vue-next'
import { availableReaderFonts, loadReaderFont, loadedReaderFont, readerFonts } from '../domain/reader-fonts.ts'
import type { ReaderFontKey } from '../domain/reader-fonts.ts'

const value = defineModel<ReaderFontKey>({ required: true })
const menuId = useId()
const trigger = ref<HTMLButtonElement>()
const menu = ref<HTMLDivElement>()
const opened = ref(false)
const choices = ref<ReaderFontKey[]>([])
const status = ref<Partial<Record<ReaderFontKey, 'loading' | 'ready' | 'error'>>>({})
const message = ref('')

async function preview(key: ReaderFontKey) {
  if (status.value[key] === 'ready' || status.value[key] === 'loading') return
  status.value[key] = 'loading'
  try { await loadReaderFont(key); status.value[key] = 'ready' }
  catch { status.value[key] = 'error' }
}

async function choose(key: ReaderFontKey) {
  message.value = ''
  status.value[key] = 'loading'
  try {
    await loadReaderFont(key)
    status.value[key] = 'ready'
    value.value = key
    closeMenu()
    trigger.value?.focus({ preventScroll: true })
  } catch (cause) {
    status.value[key] = 'error'
    message.value = cause instanceof Error ? cause.message : '字体未能加载，请重试'
  }
}

function closeMenu() {
  if (menu.value?.matches(':popover-open')) menu.value.hidePopover()
}

async function toggleMenu() {
  if (opened.value) { closeMenu(); return }
  choices.value = await availableReaderFonts()
  for (const key of choices.value) if (loadedReaderFont(key)) status.value[key] = 'ready'
  await nextTick()
  menu.value!.showPopover()
  const anchor = trigger.value!.getBoundingClientRect()
  const box = menu.value!.getBoundingClientRect()
  const below = anchor.bottom + box.height + 8 <= innerHeight - 12
  menu.value!.dataset.side = below ? 'bottom' : 'top'
  menu.value!.style.left = `${Math.max(12, Math.min(anchor.right - box.width, innerWidth - box.width - 12))}px`
  menu.value!.style.top = `${below ? anchor.bottom + 8 : Math.max(12, anchor.top - box.height - 8)}px`
}

function toggleState(event: Event) {
  opened.value = (event as ToggleEvent).newState === 'open'
  if (opened.value) menu.value?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true })
}

function move(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    closeMenu()
    trigger.value?.focus({ preventScroll: true })
    return
  }
  const offsets: Record<string, number> = { ArrowDown: 2, ArrowUp: -2, ArrowRight: 1, ArrowLeft: -1 }
  if (!(event.key in offsets) && !['Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const buttons = [...menu.value!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + offsets[event.key] + buttons.length) % buttons.length
  buttons[next].focus({ preventScroll: true })
}

onMounted(async () => {
  choices.value = await availableReaderFonts()
  window.addEventListener('resize', closeMenu)
})
onBeforeUnmount(() => { closeMenu(); window.removeEventListener('resize', closeMenu) })
</script>

<template>
  <div class="reader-font-picker">
    <button ref="trigger" class="reader-font-trigger" type="button" aria-label="选择字体" aria-haspopup="listbox" :aria-controls="menuId" :aria-expanded="opened" @click="toggleMenu"><span :style="{ fontFamily: readerFonts[value].family }">{{ readerFonts[value].label }}</span><ChevronDown :size="15" /></button>
    <div :id="menuId" ref="menu" class="reader-font-menu" popover="auto" @toggle="toggleState" @keydown.stop="move">
      <div class="reader-font-options" role="listbox" aria-label="阅读字体">
        <button v-for="key in choices" :key="key" class="reader-font-option" type="button" role="option" :aria-label="readerFonts[key].label" :aria-selected="value === key" :tabindex="value === key ? 0 : -1" :title="status[key] === 'error' ? '点击重新加载' : undefined" @pointerenter="preview(key)" @focus="preview(key)" @click="choose(key)">
          <span :style="{ fontFamily: readerFonts[key].family }">{{ readerFonts[key].label }}</span><LoaderCircle v-if="status[key] === 'loading'" class="spin" :size="14" /><RotateCcw v-else-if="status[key] === 'error'" :size="13" /><Check v-else-if="value === key" :size="15" />
        </button>
      </div>
      <p v-if="message" class="reader-font-error" role="alert">{{ message }}</p>
    </div>
  </div>
</template>
