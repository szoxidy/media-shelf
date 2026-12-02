<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { Check, ChevronDown, LoaderCircle, RotateCcw } from 'lucide-vue-next'
import { usePopoverMenu } from '../../composables/usePopoverMenu.ts'
import { readerFonts } from '../../domain/reader-fonts.ts'
import type { ReaderFontKey } from '../../domain/reader-fonts.ts'
import { availableReaderFonts, loadReaderFont, loadedReaderFont } from '../../infrastructure/reader-font-loader.ts'

const value = defineModel<ReaderFontKey>({ required: true })
const menuId = useId()
const trigger = ref<HTMLButtonElement>()
const menu = ref<HTMLDivElement>()
const choices = ref<ReaderFontKey[]>([])
const status = ref<Partial<Record<ReaderFontKey, 'loading' | 'ready' | 'error'>>>({})
const message = ref('')
let previewTimer: ReturnType<typeof setTimeout> | undefined

const { opened, close, place, syncToggle, handleKeydown } = usePopoverMenu({
  trigger,
  menu,
  closeOnScroll: true,
  keyOffsets: { ArrowDown: 2, ArrowUp: -2, ArrowRight: 1, ArrowLeft: -1 },
})

function canPreloadOnHover() {
  return !('connection' in navigator) || !(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
}
async function preview(key: ReaderFontKey) {
  if (!canPreloadOnHover() || status.value[key] === 'ready' || status.value[key] === 'loading') return
  status.value[key] = 'loading'
  try {
    await loadReaderFont(key)
    status.value[key] = 'ready'
  } catch {
    status.value[key] = 'error'
  }
}
function schedulePreview(key: ReaderFontKey) {
  if (!canPreloadOnHover()) return
  clearTimeout(previewTimer)
  previewTimer = setTimeout(() => { void preview(key) }, 140)
}

async function choose(key: ReaderFontKey) {
  message.value = ''
  status.value[key] = 'loading'
  try {
    await loadReaderFont(key)
    status.value[key] = 'ready'
    value.value = key
    close()
    trigger.value?.focus({ preventScroll: true })
  } catch (cause) {
    status.value[key] = 'error'
    message.value = cause instanceof Error ? cause.message : '字体未能加载，请重试'
  }
}

async function toggleMenu() {
  if (opened.value) {
    close()
    return
  }
  choices.value = await availableReaderFonts()
  for (const key of choices.value) {
    if (loadedReaderFont(key)) status.value[key] = 'ready'
  }
  await nextTick()
  if (!menu.value || !trigger.value) return
  menu.value.showPopover()
  place()
}

onMounted(async () => {
  choices.value = await availableReaderFonts()
})
onBeforeUnmount(() => clearTimeout(previewTimer))
</script>

<template>
  <div class="reader-font-picker">
    <button ref="trigger" class="reader-font-trigger" type="button" aria-label="选择字体" aria-haspopup="listbox" :aria-controls="menuId" :aria-expanded="opened" @click="toggleMenu"><span :style="{ fontFamily: readerFonts[value].family }">{{ readerFonts[value].label }}</span><ChevronDown :size="15" /></button>
    <div :id="menuId" ref="menu" class="reader-font-menu" popover="auto" @toggle="syncToggle" @keydown.stop="handleKeydown">
      <div class="reader-font-options" role="listbox" aria-label="阅读字体">
        <button v-for="key in choices" :key="key" class="reader-font-option" type="button" role="option" :aria-label="readerFonts[key].label" :aria-selected="value === key" :tabindex="value === key ? 0 : -1" :title="status[key] === 'error' ? '点击重新加载' : undefined" @pointerenter="schedulePreview(key)" @focus="preview(key)" @click="choose(key)">
          <span :style="{ fontFamily: readerFonts[key].family }">{{ readerFonts[key].label }}</span><LoaderCircle v-if="status[key] === 'loading'" class="spin" :size="14" /><RotateCcw v-else-if="status[key] === 'error'" :size="13" /><Check v-else-if="value === key" :size="15" />
        </button>
      </div>
      <p v-if="message" class="reader-font-error" role="alert">{{ message }}</p>
    </div>
  </div>
</template>
