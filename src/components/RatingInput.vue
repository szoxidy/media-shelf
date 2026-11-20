<script setup lang="ts">
import { computed } from 'vue'
import { Star, X } from 'lucide-vue-next'

const value = defineModel<string>({ required: true })
const rated = computed(() => value.value !== '')
function update(event: Event) { value.value = (event.target as HTMLInputElement).value }
</script>

<template>
  <div class="rating-control" :class="{ 'is-rated': rated }" :style="{ '--rating-fill': `${Number(value) * 10}%` }">
    <Star :size="17" :fill="rated ? 'currentColor' : 'none'" />
    <input type="range" min="0" max="10" step="0.5" :value="value || 0" aria-label="我的评分" :aria-valuetext="rated ? `${value} 分，满分 10 分` : '未评分'" @input="update" @click="update" @keydown.enter.prevent="update">
    <output>{{ rated ? Number(value).toFixed(1) : '—' }}<small> / 10</small></output>
    <button class="rating-clear" type="button" aria-label="清除评分" title="清除评分" :disabled="!rated" @click="value = ''"><X :size="14" /></button>
  </div>
</template>
