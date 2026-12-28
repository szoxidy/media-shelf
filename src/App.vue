<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import { useTheme } from './composables/useTheme.ts'
import GlobalTooltip from './components/GlobalTooltip.vue'

useTheme()

const route = useRoute()
const stage = ref<HTMLElement>()
let mounted = false

watch(() => route.path, async () => {
  if (!mounted) { mounted = true; return }
  await nextTick()
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  stage.value?.firstElementChild?.animate([
    { opacity: .78, transform: 'translateY(3px)' },
    { opacity: 1, transform: 'none' },
  ], { duration: 150, easing: 'ease-out' })
}, { immediate: true })
</script>

<template>
  <div ref="stage" class="route-stage">
    <RouterView v-slot="{ Component, route: currentRoute }">
      <component :is="Component" :key="currentRoute.path" />
    </RouterView>
  </div>
  <GlobalTooltip />
</template>
