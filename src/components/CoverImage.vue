<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { BookOpen, Clapperboard, Tv } from 'lucide-vue-next'
import { kindLabels, safeCoverUrl } from '../domain/library.ts'
import type { MediaItem } from '../domain/library.ts'
import { coverFrames } from '../domain/cover-framing.ts'

const props = defineProps<{ item: MediaItem; eager?: boolean }>()
const publicCovers = import.meta.glob<string>('../assets/public-covers/*.webp', { eager: true, query: '?url&no-inline', import: 'default' })
const exampleCovers = import.meta.glob<string>('../assets/example-covers/*.svg', { eager: true, query: '?url&no-inline', import: 'default' })
const cover = computed(() => safeCoverUrl(props.item.cover) || publicCovers[`../assets/public-covers/${props.item.id}.webp`] || exampleCovers[`../assets/example-covers/${props.item.id}.svg`])
const textualCover = computed(() => !cover.value && props.item.kind !== 'book')
const coverIcon = { book: BookOpen, movie: Clapperboard, tv: Tv }
const frame = computed(() => import.meta.env.DEV ? coverFrames[props.item.id] : undefined)
const failed = ref(false)
watch(cover, () => { failed.value = false })
</script>
<template>
  <div class="cover-art" :class="{ 'cover-art--fallback': (!cover || failed) && !textualCover, 'cover-art--textual': textualCover, [`cover-art--textual-${item.kind}`]: textualCover }">
    <template v-if="cover && !failed">
      <svg v-if="frame?.crop" class="cover-crop" :viewBox="frame.crop.join(' ')" preserveAspectRatio="xMidYMid slice" role="img" :aria-label="`《${item.title}》封面`"><image :href="cover" :width="frame.source![0]" :height="frame.source![1]" @error="failed = true" /></svg>
      <img v-else :src="cover" :alt="`《${item.title}》封面`" :style="{ objectPosition: frame?.position }" :loading="eager ? 'eager' : 'lazy'" decoding="async" @error="failed = true">
    </template>
    <template v-else-if="textualCover">
      <span class="cover-text-cover__type">{{ kindLabels[item.kind] }}</span>
      <strong class="cover-text-cover__title">{{ item.title }}</strong>
      <div class="cover-text-cover__meta"><span>{{ item.year }}</span><span>{{ item.creator }}</span></div>
      <div class="cover-text-cover__tags">{{ item.tags.slice(0, 3).join(' / ') }}</div>
    </template>
    <template v-else><component :is="coverIcon[item.kind]" :size="27" aria-hidden="true" /><strong class="cover-fallback-title">{{ item.title }}</strong><span v-if="item.creator" class="cover-fallback-author">{{ item.creator }}</span></template>
  </div>
</template>
