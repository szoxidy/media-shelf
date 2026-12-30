<script setup lang="ts">
import { ref } from 'vue'
import { RouterLink } from 'vue-router'
import { ArrowLeft, ChartNoAxesColumn, Cloud, LibraryBig, Sun, Moon } from '@lucide/vue'
import { useTheme } from '../composables/useTheme.ts'
import { siteConfig } from '../config/site.ts'
import SyncDialog from './SyncDialog.vue'

const { dark, toggleTheme } = useTheme()
const syncOpen = ref(false)
</script>

<template>
  <header class="page-topbar standalone-topbar">
    <div class="topbar-identity"><RouterLink to="/" class="icon-button" aria-label="返回书架" title="书架"><ArrowLeft :size="20" /></RouterLink><RouterLink to="/" class="wordmark">{{ siteConfig.name }}</RouterLink></div>
    <nav class="topbar-actions" aria-label="私人书架导航">
      <RouterLink to="/library" class="icon-button" aria-label="我的电子书" title="我的电子书"><LibraryBig :size="20" /></RouterLink>
      <RouterLink to="/reading" class="icon-button" aria-label="我的阅读" title="我的阅读"><ChartNoAxesColumn :size="20" /></RouterLink>
      <button class="icon-button" aria-label="备份与同步" title="备份与同步" @click="syncOpen = true"><Cloud :size="19" /></button>
      <button class="icon-button" :aria-label="dark ? '切换到浅色模式' : '切换到深色模式'" @click="toggleTheme"><Sun v-if="dark" :size="19" /><Moon v-else :size="19" /></button>
    </nav>
  </header>
  <SyncDialog :open="syncOpen" @close="syncOpen = false" />
</template>
