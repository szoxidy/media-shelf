<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { X } from 'lucide-vue-next'
import type { ReaderAnnotation } from '../../composables/useEpubReader.ts'
import { notePosition } from '../../domain/reader-notes.ts'

const props = defineProps<{ annotation: ReaderAnnotation | null }>()
const emit = defineEmits<{ close: [] }>()
const panel = ref<HTMLElement>()
const position = ref({ left: 16, top: 16 })

watch(() => props.annotation, async value => {
  if (!value?.text) return
  position.value = { left: value.anchor.left, top: value.anchor.bottom + 10 }
  await nextTick()
  if (!panel.value || props.annotation !== value) return
  position.value = notePosition(
    value.anchor,
    { width: panel.value.offsetWidth, height: panel.value.offsetHeight },
    { width: innerWidth, height: innerHeight },
  )
}, { immediate: true })
</script>

<template>
  <Transition name="reader-panel">
    <aside v-if="annotation?.text" ref="panel" class="reader-annotation" role="dialog" :aria-label="`注释 ${annotation.label}`" :style="{ left: `${position.left}px`, top: `${position.top}px` }">
      <div class="reader-panel-heading">
        <h3>注释 <span>{{ annotation.label }}</span></h3>
        <button class="icon-button" aria-label="收起注释" @click="emit('close')"><X :size="16" /></button>
      </div>
      <p>{{ annotation.text }}</p>
    </aside>
  </Transition>
</template>
