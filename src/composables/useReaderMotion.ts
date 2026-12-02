import { onBeforeUnmount } from 'vue'

export function useReaderMotion(element: () => HTMLElement | undefined) {
  let active: Animation | undefined
  let version = 0
  onBeforeUnmount(() => { version++; active?.cancel() })
  async function changeLayout(update: () => Promise<void>) {
    const current = ++version
    active?.cancel()
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { await update(); return }
    const fade = element()?.animate([{ opacity: 1 }, { opacity: .12 }], { duration: 110, fill: 'forwards' })
    active = fade
    try {
      if (fade) {
        await Promise.race([
          fade.finished,
          new Promise<void>(resolve => setTimeout(resolve, 800)),
        ])
      }
      if (current !== version) return
      // epub.js needs live animation frames while it lays out the new columns.
      await update()
      fade?.cancel()
      if (current !== version) return
      active = element()?.animate([
        { opacity: .12, transform: 'scale(.985)' }, { opacity: 1, transform: 'none' },
      ], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' })
    } catch (cause) {
      if (!(cause instanceof DOMException && cause.name === 'AbortError')) throw cause
    } finally { fade?.cancel() }
  }
  return { changeLayout }
}
