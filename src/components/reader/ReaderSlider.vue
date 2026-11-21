<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'

const props = withDefaults(defineProps<{
  label: string
  min: number
  max: number
  step: number
  format?: (value: number) => string
}>(), { format: String })
const value = defineModel<number>({ required: true })
const dragging = ref(false)
const keyboardAdjusting = ref(false)
const percentage = computed(() => (value.value - props.min) / (props.max - props.min) * 100)
const rangeStyle = computed(() => ({
  '--range-fill': `${percentage.value}%`,
  '--range-thumb': `calc(${percentage.value}% + ${8 - percentage.value * .16}px)`,
}))

function finishDrag() {
  dragging.value = false
  window.removeEventListener('pointerup', finishDrag)
  window.removeEventListener('pointercancel', finishDrag)
}
function startDrag() {
  keyboardAdjusting.value = false
  dragging.value = true
  window.addEventListener('pointerup', finishDrag, { once: true })
  window.addEventListener('pointercancel', finishDrag, { once: true })
}
function adjustWithKey(event: KeyboardEvent) {
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) {
    keyboardAdjusting.value = true
  }
}
onBeforeUnmount(finishDrag)
</script>

<template>
  <label class="reader-slider">
    <span class="reader-slider-label"><slot name="icon" />{{ label }}</span>
    <span class="reader-slider-control">
      <span v-if="$slots.start" class="reader-slider-edge" aria-hidden="true"><slot name="start" /></span>
      <span class="reader-range" :class="{ 'is-adjusting': dragging || keyboardAdjusting }" :style="rangeStyle">
        <output aria-hidden="true">{{ format(value) }}</output>
        <input v-model.number="value" type="range" :min="min" :max="max" :step="step" :aria-label="label" :aria-valuetext="format(value)" @pointerdown="startDrag" @keydown="adjustWithKey" @blur="keyboardAdjusting = false">
      </span>
      <span v-if="$slots.end" class="reader-slider-edge" aria-hidden="true"><slot name="end" /></span>
    </span>
  </label>
</template>
