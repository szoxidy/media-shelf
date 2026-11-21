<script setup lang="ts" generic="T extends string">
import { computed, ref, useId } from 'vue'
import { Check, ChevronDown } from 'lucide-vue-next'
import { usePopoverMenu } from '../composables/usePopoverMenu.ts'

const props = defineProps<{ label: string; options: ReadonlyArray<{ value: T; label: string }>; compact?: boolean }>()
const value = defineModel<T>({ required: true })
const id = useId()
const trigger = ref<HTMLButtonElement>()
const menu = ref<HTMLDivElement>()
const selected = computed(() => props.options.find(option => option.value === value.value))
const { opened, close, place, syncToggle, handleKeydown } = usePopoverMenu({
  trigger,
  menu,
  minWidth: 156,
  closeOnScroll: true,
  keyOffsets: { ArrowDown: 1, ArrowUp: -1 },
})

function sync(event: Event) { syncToggle(event, true) }
function beforeToggle(event: Event) { if ((event as ToggleEvent).newState === 'open') place() }
function choose(next: T) {
  value.value = next
  close()
  trigger.value?.focus({ preventScroll: true })
}
</script>

<template>
  <div class="select-menu" :class="{ 'select-menu--compact': compact }">
    <button ref="trigger" class="select-trigger" type="button" :aria-label="`${label}：${selected?.label}`" aria-haspopup="listbox" :aria-controls="id" :aria-expanded="opened" :popovertarget="id" @keydown.down.prevent="menu?.showPopover()" @keydown.up.prevent="menu?.showPopover()"><slot name="icon" /><span>{{ selected?.label }}</span><ChevronDown class="select-chevron" :size="14" /></button>
    <div :id="id" ref="menu" class="select-options" role="listbox" :aria-label="label" popover="auto" @beforetoggle="beforeToggle" @toggle="sync" @keydown.stop="handleKeydown">
      <button v-for="option in options" :key="option.value" type="button" role="option" :aria-selected="value === option.value" :tabindex="value === option.value ? 0 : -1" @click="choose(option.value)"><span>{{ option.label }}</span><Check v-if="value === option.value" :size="15" /></button>
    </div>
  </div>
</template>
