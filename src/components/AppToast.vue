<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { Check, CircleAlert, LoaderCircle } from '@lucide/vue'
import type { ToastTone } from '../composables/useToast.ts'

const props = defineProps<{
  message: string
  busy?: boolean
  tone?: ToastTone
  nonce?: number
}>()

const el = ref<HTMLElement>()
const supportsPopover = ref(typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function')

function hide() {
  if (!supportsPopover.value || !el.value) return
  try {
    if (el.value.matches(':popover-open')) el.value.hidePopover()
  } catch {
    supportsPopover.value = false
  }
}

watch(() => [props.message, props.nonce] as const, async ([value]) => {
  await nextTick()
  if (!el.value || !supportsPopover.value) return
  if (value) {
    try {
      // Re-open so the toast always stacks above any already-open <dialog> in the top layer.
      if (el.value.matches(':popover-open')) el.value.hidePopover()
      el.value.showPopover()
    } catch {
      // Fall back to fixed positioning instead of leaving the toast hidden by :not(:popover-open).
      supportsPopover.value = false
    }
  } else {
    hide()
  }
}, { immediate: true })

onBeforeUnmount(hide)
</script>

<template>
  <div
    v-show="message"
    ref="el"
    :popover="supportsPopover ? 'manual' : undefined"
    class="toast"
    :class="{ 'toast--error': !busy && tone === 'error', 'toast--warning': !busy && tone === 'warning' }"
    :role="!busy && tone === 'error' ? 'alert' : 'status'"
    :aria-live="!busy && tone === 'error' ? 'assertive' : 'polite'"
  >
    <LoaderCircle v-if="busy" class="spin" :size="17" />
    <CircleAlert v-else-if="tone === 'error' || tone === 'warning'" :size="17" />
    <Check v-else :size="17" />
    <span>{{ message }}</span>
  </div>
</template>
