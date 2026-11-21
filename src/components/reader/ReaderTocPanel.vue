<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { X } from 'lucide-vue-next'
import type { FlatNavItem } from '../../domain/epub-source.ts'

const props = defineProps<{
  open: boolean
  items: FlatNavItem[]
  currentChapter?: string
  chapterProgress: number
}>()
const emit = defineEmits<{ close: []; select: [href: string] }>()
const tocScroll = ref<HTMLElement>()

watch([() => props.open, () => props.currentChapter], async ([open]) => {
  if (!open) return
  await nextTick()
  tocScroll.value?.querySelector('[aria-current="location"]')?.scrollIntoView({
    block: 'center',
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
  })
})
</script>

<template>
  <Transition name="reader-panel">
    <nav v-if="open" class="reader-toc" aria-label="章节目录">
      <div class="reader-panel-heading">
        <h3>目录</h3>
        <button class="icon-button" aria-label="收起目录" @click="emit('close')"><X :size="18" /></button>
      </div>
      <div ref="tocScroll" class="reader-toc-scroll">
        <button
          v-for="(entry, index) in items"
          :key="`${entry.href}-${index}`"
          class="reader-chapter"
          :class="{ 'reader-chapter--section': entry.subitems?.length }"
          :style="{ paddingLeft: `${12 + entry.depth * 14}px`, '--chapter-progress': `${chapterProgress * 100}%` }"
          :aria-current="entry.href === currentChapter ? 'location' : undefined"
          @click="emit('select', entry.href)"
        >
          <span>{{ entry.label }}</span>
          <small v-if="entry.href === currentChapter">{{ Math.round(chapterProgress * 100) }}%</small>
        </button>
      </div>
    </nav>
  </Transition>
</template>
