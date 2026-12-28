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
      // epub.js 按实时 getBoundingClientRect() 计算分页栏号，缩放动画会使位移小于整栏宽而错页。
      active = element()?.animate([
        { opacity: .12 }, { opacity: 1 },
      ], { duration: 220, easing: 'ease-out' })
    } catch (cause) {
      if (!(cause instanceof DOMException && cause.name === 'AbortError')) throw cause
    } finally { fade?.cancel() }
  }
  return { changeLayout }
}
