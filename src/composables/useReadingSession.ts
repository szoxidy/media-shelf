import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { recordReadingTime } from '../storage/reading-log.ts'
import { ReadingClock } from '../domain/reading.ts'
import type { ReadingInterval } from '../domain/reading.ts'

/** The display ticks every second; contiguous intervals are persisted in ten-second batches. */
export function useReadingSession(bookId: Ref<string | null>, ready: Ref<boolean>) {
  const elapsed = ref(0)
  const paused = ref(false)
  const error = ref('')
  const clock = new ReadingClock(Date.now())
  let tracked: string | null = null
  let pending: ReadingInterval | null = null
  let flushedAt = Date.now()
  let lastActivity = 0
  let ticker: ReturnType<typeof setInterval> | undefined

  function flush() {
    const interval = pending
    const id = tracked
    pending = null
    flushedAt = Date.now()
    if (interval && id) {
      void recordReadingTime(id, interval)
        .then(() => { error.value = '' })
        .catch(cause => { error.value = cause instanceof Error ? cause.message : '阅读时长未能保存' })
    }
  }
  function collect(interval: ReadingInterval | null) {
    if (!interval || !tracked) return
    elapsed.value += interval.end - interval.start
    if (pending && pending.end === interval.start) pending.end = interval.end
    else { flush(); pending = { ...interval } }
  }
  function sync() {
    const now = Date.now()
    const active = !!tracked && ready.value && !paused.value && document.visibilityState === 'visible' && document.hasFocus()
    collect(clock.transition(active, now))
    if (!active || now - flushedAt >= 10_000) flush()
  }
  function activity() {
    const now = Date.now()
    if (now - lastActivity < 1000) return
    lastActivity = now
    collect(clock.activity(now))
    sync()
  }
  watch(bookId, id => {
    collect(clock.transition(false, Date.now()))
    flush()
    tracked = id
    elapsed.value = 0
    error.value = ''
    sync()
  }, { immediate: true })
  watch([ready, paused], sync)
  onMounted(() => {
    window.addEventListener('focus', activity)
    window.addEventListener('blur', sync)
    document.addEventListener('visibilitychange', sync)
    ticker = setInterval(sync, 1000)
  })
  onBeforeUnmount(() => {
    collect(clock.transition(false, Date.now()))
    flush()
    clearInterval(ticker)
    window.removeEventListener('focus', activity)
    window.removeEventListener('blur', sync)
    document.removeEventListener('visibilitychange', sync)
  })
  return { elapsed, paused, error, activity }
}
