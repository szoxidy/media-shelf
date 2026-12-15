<script setup lang="ts">
import { Star, ArrowUpRight, MessageSquareText } from 'lucide-vue-next'
import { statusIcons } from './status-icons.ts'
import CoverImage from './CoverImage.vue'
import ReviewText from './ReviewText.vue'
import { statusLabel } from '../domain/library.ts'
import type { MediaItem } from '../domain/library.ts'

defineProps<{ item: MediaItem; view: 'grid' | 'list' }>()
defineEmits<{ open: [item: MediaItem] }>()
</script>

<template>
  <article class="media-card" :class="{ 'media-card--list': view === 'list' }">
    <button class="card-cover-button" :aria-label="`查看《${item.title}》`" @click="$emit('open', item)">
      <CoverImage :item="item" />
      <span class="cover-open" aria-hidden="true"><ArrowUpRight :size="19" /></span>
    </button>
    <div class="card-copy">
      <div class="card-title-line"><button class="card-title" :title="item.subtitle" @click="$emit('open', item)">{{ item.title }}</button><span v-if="item.score !== undefined" class="card-score"><Star :size="12" fill="currentColor" />{{ item.score.toFixed(1) }}</span></div>
      <p v-if="view === 'grid' && item.year" class="card-year">{{ item.year }}</p>
      <template v-if="view === 'list'">
        <p v-if="item.subtitle" class="card-subtitle">{{ item.subtitle }}</p>
        <p v-if="item.creator || item.year" class="card-author">{{ [item.creator, item.year].filter(Boolean).join(' · ') }}</p>
        <ReviewText v-if="item.review" :text="item.review" :spoiler="item.spoiler" preview />
        <p v-else-if="item.summary" class="card-description">{{ item.summary }}</p>
      </template>
      <div v-if="item.status !== 'unmarked' || item.review" class="card-bottom">
        <span v-if="item.status !== 'unmarked'" class="status-label" :class="`status-label--${item.status}`" :title="statusLabel(item)"><component :is="statusIcons[item.status]" :size="item.status === 'done' ? 14 : 13" /><span v-if="view === 'list'">{{ statusLabel(item) }}</span></span>
        <MessageSquareText v-if="item.review" :size="14" aria-label="有感想" />
      </div>
    </div>
  </article>
</template>
