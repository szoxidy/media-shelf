<script setup lang="ts">
import { RouterView } from 'vue-router'
import { useTheme } from './composables/useTheme.ts'
import GlobalTooltip from './components/GlobalTooltip.vue'

useTheme()
</script>

<template>
  <RouterView v-slot="{ Component, route }">
    <component :is="Component" :key="route.path" />
  </RouterView>
  <GlobalTooltip />
</template>
