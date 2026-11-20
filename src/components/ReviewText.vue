<script setup lang="ts">
defineProps<{ text: string; spoiler?: boolean; preview?: boolean }>()
</script>

<template>
  <details v-if="spoiler" :key="text" class="review-spoiler">
    <summary>含剧透的感想</summary>
    <p :class="preview ? 'card-description' : 'review-text'">{{ text }}</p>
  </details>
  <p v-else :class="preview ? 'card-description' : 'review-text'">{{ text }}</p>
</template>
