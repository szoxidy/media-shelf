import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { Ref } from 'vue'

interface PopoverMenuOptions {
  trigger: Ref<HTMLElement | undefined>
  menu: Ref<HTMLElement | undefined>
  minWidth?: number
  closeOnScroll?: boolean
  keyOffsets: Record<string, number>
}

export function usePopoverMenu({ trigger, menu, minWidth, closeOnScroll = false, keyOffsets }: PopoverMenuOptions) {
  const opened = ref(false)

  function close() {
    if (menu.value?.matches(':popover-open')) menu.value.hidePopover()
  }

  function place() {
    if (!trigger.value || !menu.value) return
    const anchor = trigger.value.getBoundingClientRect()
    if (minWidth) {
      menu.value.style.width = `${Math.min(Math.max(anchor.width, minWidth), innerWidth - 24)}px`
    }
    const box = menu.value.getBoundingClientRect()
    const width = box.width || menu.value.offsetWidth
    const height = box.height || menu.value.offsetHeight
    const below = anchor.bottom + height + 8 <= innerHeight - 12
    menu.value.dataset.side = below ? 'bottom' : 'top'
    menu.value.style.left = `${Math.max(12, Math.min(anchor.right - width, innerWidth - width - 12))}px`
    menu.value.style.top = `${below ? anchor.bottom + 8 : Math.max(12, anchor.top - height - 8)}px`
  }

  function syncToggle(event: Event, reposition = false) {
    opened.value = (event as ToggleEvent).newState === 'open'
    if (!opened.value) return
    if (reposition) place()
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
    options[next].focus({ preventScroll: true })
  }

  function handleScroll(event: Event) {
    if (!menu.value?.contains(event.target as Node)) close()
  }

  onMounted(() => {
    window.addEventListener('resize', close)
    if (closeOnScroll) window.addEventListener('scroll', handleScroll, true)
  })
  onBeforeUnmount(() => {
    close()
    window.removeEventListener('resize', close)
    if (closeOnScroll) window.removeEventListener('scroll', handleScroll, true)
  })

  return { opened, close, place, syncToggle, handleKeydown }
}
