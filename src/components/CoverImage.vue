<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { BookOpen, Clapperboard, Tv } from 'lucide-vue-next'
import { safePublicUrl } from '../domain/library.ts'
import type { MediaItem } from '../domain/library.ts'
import { coverFrames } from '../domain/cover-framing.ts'

const props = defineProps<{ item: MediaItem; eager?: boolean }>()
const exampleCovers = import.meta.glob<string>('../assets/example-covers/*.svg', { eager: true, query: '?url&no-inline', import: 'default' })
const cover = computed(() => safePublicUrl(props.item.cover) || exampleCovers[`../assets/example-covers/${props.item.id}.svg`])
const coverIcon = { book: BookOpen, movie: Clapperboard, tv: Tv }
const frame = computed(() => import.meta.env.DEV ? coverFrames[props.item.id] : undefined)
const failed = ref(false)
watch(cover, () => { failed.value = false })
</script>
<template>
  <div class="cover-art" :class="{ 'cover-art--fallback': !cover || failed, 'cover-art--public-edition': item.readingUrl }">
    <template v-if="cover && !failed">
      <svg v-if="frame?.crop" class="cover-crop" :viewBox="frame.crop.join(' ')" preserveAspectRatio="xMidYMid slice" role="img" :aria-label="`《${item.title}》封面`"><image :href="cover" :width="frame.source![0]" :height="frame.source![1]" @error="failed = true" /></svg>
      <img v-else :src="cover" :alt="`《${item.title}》封面`" :style="{ objectPosition: frame?.position }" :loading="eager ? 'eager' : 'lazy'" decoding="async" @error="failed = true">
    </template>
    <template v-else><component :is="coverIcon[item.kind]" :size="27" aria-hidden="true" /><span>{{ item.title }}</span></template>
  </div>
</template>
