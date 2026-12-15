import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Ref } from 'vue'
import { recordReadingTime } from '../storage/reading-log.ts'
import { ReadingClock } from '../domain/reading.ts'
import { ReadingSessionBuffer } from '../domain/reading-session.ts'

const SAVE_INTERVAL = 10_000

/** The display ticks every second; contiguous intervals are persisted in ten-second batches. */
export function useReadingSession(bookId: Ref<string | null>, ready: Ref<boolean>) {
  const elapsed = ref(0)
  const paused = ref(false)
  const error = ref('')
  const clock = new ReadingClock(Date.now())
  const pending = new ReadingSessionBuffer()
  let tracked: string | null = null
  let flushing: Promise<void> | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let retryAt = 0
  let flushedAt = Date.now()
  let lastActivity = 0
  let ticker: ReturnType<typeof setInterval> | undefined
  let unmounted = false

  function scheduleRetry() {
    if (unmounted || retryTimer || !pending.size) return
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      void flush()
    }, Math.max(0, retryAt - Date.now()))
  }
  function flush() {
    if (flushing) return flushing
    const now = Date.now()
    if (now < retryAt) {
      scheduleRetry()
      return Promise.resolve()
    }
    const write = pending.take()
    if (!write) return Promise.resolve()
    flushedAt = now
    retryAt = 0
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = undefined
    }
    let succeeded = false
    flushing = recordReadingTime(write.bookId, write.interval)
      .then(() => { succeeded = true; error.value = '' })
      .catch(cause => {
        pending.restore(write)
        retryAt = Date.now() + SAVE_INTERVAL
        error.value = cause instanceof Error ? cause.message : '阅读时长未能保存'
      })
      .finally(() => {
        flushing = undefined
        if (succeeded && pending.size) void flush()
        else if (pending.size) scheduleRetry()
      })
    return flushing
  }
  function collect(interval: { start: number; end: number } | null) {
    if (!interval || !tracked) return
    elapsed.value += interval.end - interval.start
    pending.enqueue(tracked, interval)
  }
  function sync() {
    const now = Date.now()
    const active = !!tracked && ready.value && !paused.value && document.visibilityState === 'visible' && document.hasFocus()
    collect(clock.transition(active, now))
    if (pending.size && (!active || now - flushedAt >= SAVE_INTERVAL)) void flush()
  }
  function activity() {
    const now = Date.now()
    if (now - lastActivity < 1000) return
    lastActivity = now
    collect(clock.activity(now))
    sync()
  }
  function pageHide() {
    collect(clock.transition(false, Date.now()))
    void flush()
  }
  watch(bookId, id => {
    collect(clock.transition(false, Date.now()))
    void flush()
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
    window.addEventListener('pagehide', pageHide)
    ticker = setInterval(sync, 1000)
  })
  onBeforeUnmount(() => {
    unmounted = true
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = undefined
    }
    collect(clock.transition(false, Date.now()))
    void flush()
    clearInterval(ticker)
    window.removeEventListener('focus', activity)
    window.removeEventListener('blur', sync)
    document.removeEventListener('visibilitychange', sync)
    window.removeEventListener('pagehide', pageHide)
  })
  return { elapsed, paused, error, activity }
}
