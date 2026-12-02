import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { Ref } from 'vue'

interface PopoverMenuOptions {
  trigger: Ref<HTMLElement | undefined>
  menu: Ref<HTMLElement | undefined>
  minWidth?: number
  closeOnScroll?: boolean
  keyOffsets: Record<string, number>
}

export function popoverPlacement(
  anchor: Pick<DOMRectReadOnly, 'top' | 'bottom' | 'right'>,
  panel: { width: number; height: number },
  viewport: { width: number; height: number },
) {
  const inset = 12
  const gap = 8
  const below = viewport.height - Math.max(inset, anchor.bottom + gap) - inset
  const above = Math.min(viewport.height - inset, anchor.top - gap) - inset
  const opensBelow = panel.height <= below || below >= above
  const maxHeight = Math.max(0, opensBelow ? below : above)
  return {
    side: opensBelow ? 'bottom' : 'top',
    maxHeight,
    left: Math.max(inset, Math.min(anchor.right - panel.width, viewport.width - panel.width - inset)),
    top: opensBelow
      ? Math.max(inset, anchor.bottom + gap)
      : Math.max(inset, anchor.top - gap - Math.min(panel.height, maxHeight)),
  }
}

export function usePopoverMenu({ trigger, menu, minWidth, closeOnScroll = false, keyOffsets }: PopoverMenuOptions) {
  const opened = ref(false)

  function close() {
    if (menu.value?.matches(':popover-open')) menu.value.hidePopover()
  }

  function place() {
    const anchorElement = trigger.value
    const panel = menu.value
    if (!anchorElement || !panel?.matches(':popover-open')) return
    const anchor = anchorElement.getBoundingClientRect()
    const viewport = { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight }
    if (minWidth) {
      panel.style.width = `${Math.min(Math.max(anchor.width, minWidth), viewport.width - 24)}px`
    }
    panel.style.removeProperty('--popover-space')
    const position = popoverPlacement(anchor, { width: panel.offsetWidth, height: panel.offsetHeight }, viewport)
    panel.style.setProperty('--popover-space', `${position.maxHeight}px`)
    panel.dataset.side = position.side
    panel.style.left = `${position.left}px`
    panel.style.top = `${position.top}px`
  }

  function syncToggle(event: Event) {
    opened.value = (event as ToggleEvent).newState === 'open'
    if (!opened.value) return
    place()
    menu.value?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true })
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
      trigger.value?.focus({ preventScroll: true })
      return
    }
    if (!(event.key in keyOffsets) && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    const options = [...(menu.value?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])]
    if (!options.length) return
    const current = options.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? options.length - 1
        : (current + keyOffsets[event.key] + options.length) % options.length
    const option = options[next]
    option.focus({ preventScroll: true })
    const panel = menu.value!
    const box = panel.getBoundingClientRect()
    const row = option.getBoundingClientRect()
    if (row.top < box.top || row.bottom > box.bottom) {
      panel.scrollTop += row.top < box.top ? row.top - box.top : row.bottom - box.bottom
    }
  }

  function handleScroll(event: Event) {
    if (!opened.value || !menu.value?.matches(':popover-open') || menu.value.contains(event.target as Node)) return
    place()
    const anchor = trigger.value
    const rect = anchor?.getBoundingClientRect()
    if (!rect || !anchor?.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))) close()
  }

  function settleAnchor(event: TransitionEvent) {
    if (opened.value && trigger.value && event.propertyName === 'transform'
      && event.target instanceof Element && event.target.contains(trigger.value)) place()
  }

  onMounted(() => {
    window.addEventListener('resize', close)
    window.addEventListener('transitionend', settleAnchor, true)
    if (closeOnScroll) window.addEventListener('scroll', handleScroll, true)
  })
  onBeforeUnmount(() => {
    close()
    window.removeEventListener('resize', close)
    window.removeEventListener('transitionend', settleAnchor, true)
    if (closeOnScroll) window.removeEventListener('scroll', handleScroll, true)
  })

  return { opened, close, place, syncToggle, handleKeydown }
}
