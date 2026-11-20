<script setup lang="ts" generic="T extends string">
import { computed, onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { Check, ChevronDown } from 'lucide-vue-next'

const props = defineProps<{ label: string; options: ReadonlyArray<{ value: T; label: string }>; compact?: boolean }>()
const value = defineModel<T>({ required: true })
const id = useId()
const trigger = ref<HTMLButtonElement>()
const menu = ref<HTMLDivElement>()
const opened = ref(false)
const selected = computed(() => props.options.find(option => option.value === value.value))

function close() { menu.value?.hidePopover() }
function place() {
  const anchor = trigger.value!.getBoundingClientRect()
  menu.value!.style.width = `${Math.min(Math.max(anchor.width, 156), innerWidth - 24)}px`
  const width = menu.value!.offsetWidth, height = menu.value!.offsetHeight
  const below = anchor.bottom + height + 8 <= innerHeight - 12
  menu.value!.dataset.side = below ? 'bottom' : 'top'
  menu.value!.style.left = `${Math.max(12, Math.min(anchor.right - width, innerWidth - width - 12))}px`
  menu.value!.style.top = `${below ? anchor.bottom + 8 : Math.max(12, anchor.top - height - 8)}px`
}
function sync(event: Event) {
  opened.value = (event as ToggleEvent).newState === 'open'
  if (opened.value) {
    place()
    menu.value?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true })
  }
}
function beforeToggle(event: Event) { if ((event as ToggleEvent).newState === 'open') place() }
function choose(next: T) {
  value.value = next
  close()
  trigger.value?.focus({ preventScroll: true })
}
function move(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault(); close(); trigger.value?.focus({ preventScroll: true }); return
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const choices = [...menu.value!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  const current = choices.indexOf(document.activeElement as HTMLButtonElement)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1 : (current + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length
  choices[next].focus({ preventScroll: true })
}
function scroll(event: Event) { if (!menu.value?.contains(event.target as Node)) close() }
onMounted(() => { window.addEventListener('resize', close); window.addEventListener('scroll', scroll, true) })
onBeforeUnmount(() => { close(); window.removeEventListener('resize', close); window.removeEventListener('scroll', scroll, true) })
</script>

<template>
  <div class="select-menu" :class="{ 'select-menu--compact': compact }">
    <button ref="trigger" class="select-trigger" type="button" :aria-label="`${label}：${selected?.label}`" aria-haspopup="listbox" :aria-controls="id" :aria-expanded="opened" :popovertarget="id" @keydown.down.prevent="menu?.showPopover()" @keydown.up.prevent="menu?.showPopover()"><slot name="icon" /><span>{{ selected?.label }}</span><ChevronDown class="select-chevron" :size="14" /></button>
    <div :id="id" ref="menu" class="select-options" role="listbox" :aria-label="label" popover="auto" @beforetoggle="beforeToggle" @toggle="sync" @keydown.stop="move">
      <button v-for="option in options" :key="option.value" type="button" role="option" :aria-selected="value === option.value" :tabindex="value === option.value ? 0 : -1" @click="choose(option.value)"><span>{{ option.label }}</span><Check v-if="value === option.value" :size="15" /></button>
    </div>
  </div>
</template>
