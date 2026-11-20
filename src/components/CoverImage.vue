<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { BookOpen, Clapperboard } from 'lucide-vue-next'
import { safePublicUrl } from '../domain/library.ts'
import type { MediaItem } from '../domain/library.ts'
import { coverFrames } from '../domain/cover-framing.ts'
const props = defineProps<{ item: MediaItem; eager?: boolean }>()
const frame = computed(() => coverFrames[props.item.id])
const failed = ref(false)
watch(() => props.item.cover, () => { failed.value = false })
</script>
<template>
  <div class="cover-art" :class="{ 'cover-art--fallback': !safePublicUrl(item.cover) || failed }">
    <template v-if="safePublicUrl(item.cover) && !failed">
      <svg v-if="frame?.crop" class="cover-crop" :viewBox="frame.crop.join(' ')" preserveAspectRatio="xMidYMid slice" role="img" :aria-label="`《${item.title}》封面`"><image :href="safePublicUrl(item.cover)" :width="frame.source![0]" :height="frame.source![1]" @error="failed = true" /></svg>
      <img v-else :src="safePublicUrl(item.cover)" :alt="`《${item.title}》封面`" :style="{ objectPosition: frame?.position }" :loading="eager ? 'eager' : 'lazy'" decoding="async" @error="failed = true">
    </template>
    <template v-else><BookOpen v-if="item.kind === 'book'" :size="27" /><Clapperboard v-else :size="27" /><span>{{ item.title }}</span><small>封面待补充</small></template>
  </div>
</template>
