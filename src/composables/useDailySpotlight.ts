import { onBeforeUnmount, onMounted, ref } from 'vue'
import { nextSpotlightDelay, spotlightDate } from '../domain/spotlight.ts'

export function useDailySpotlight() {
  const day = ref(spotlightDate())
  let timer: ReturnType<typeof setTimeout> | undefined

  function refresh() {
    const now = new Date()
    day.value = spotlightDate(now)
    clearTimeout(timer)
    timer = setTimeout(refresh, nextSpotlightDelay(now))
  }

  onMounted(() => {
    window.addEventListener('focus', refresh)
    refresh()
  })
  onBeforeUnmount(() => {
    window.removeEventListener('focus', refresh)
    clearTimeout(timer)
  })

  return { day }
}
