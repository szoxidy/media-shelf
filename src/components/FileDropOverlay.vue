<script setup lang="ts">
import { Upload } from 'lucide-vue-next'

defineProps<{ open: boolean }>()
</script>

<template>
  <Transition name="file-drop">
    <div v-if="open" class="file-drop-overlay" role="status" aria-live="polite">
      <div class="file-drop-card">
        <Upload :size="28" aria-hidden="true" />
        <strong>松开导入 EPUB / PDF 电子书</strong>
        <small>文件仅保存在本机浏览器</small>
      </div>
    </div>
  </Transition>
</template>
