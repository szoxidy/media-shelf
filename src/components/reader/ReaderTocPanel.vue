<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { X } from '@lucide/vue'
import type { FlatNavItem } from '../../domain/epub-source.ts'

const props = defineProps<{
  open: boolean
  items: FlatNavItem[]
  currentChapter?: string
  chapterProgress: number
}>()
const emit = defineEmits<{ close: []; select: [href: string] }>()
const tocScroll = ref<HTMLElement>()

watch(() => props.open, async open => {
  if (!open) return
  await nextTick()
  const container = tocScroll.value
  const active = container?.querySelector<HTMLElement>('[aria-current="location"]')
  if (!container || !active) return
  // 打开目录直接落到当前章节居中，避免每次从第一章慢慢往下滚。
  const targetTop = active.offsetTop - (container.clientHeight - active.offsetHeight) / 2
  container.scrollTop = Math.max(0, Math.round(targetTop))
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
