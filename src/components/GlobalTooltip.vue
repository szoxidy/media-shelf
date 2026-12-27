<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { useRoute } from 'vue-router'

const route = useRoute()
const id = `tooltip-${useId()}`
const bubble = ref<HTMLDivElement>()
const text = ref('')
let active: HTMLElement | null = null
let timer: ReturnType<typeof setTimeout>
let restore: (() => void) | undefined

function hide() {
  clearTimeout(timer)
  if (bubble.value?.matches(':popover-open')) bubble.value.hidePopover()
  restore?.()
  restore = undefined
  active = null
}
function show(event: Event) {
  if ((event instanceof PointerEvent && event.pointerType === 'touch') || !matchMedia('(hover: hover) and (pointer: fine)').matches) return
  if (!(event.target instanceof Element)) return
  const target = event.target.closest<HTMLElement>('[data-tooltip], [title]')
  if (!target || target === active || !target.isConnected) return
  if (event.type === 'focusin' && !target.matches(':focus-visible')) return
  const message = target.dataset.tooltip || target.title
  if (!message) return
  hide()
  active = target
  const previousTitle = target.getAttribute('title')
  const description = target.getAttribute('aria-describedby')
  target.removeAttribute('title')
  target.setAttribute('aria-describedby', [description, id].filter(Boolean).join(' '))
  restore = () => {
    if (previousTitle !== null && !target.hasAttribute('title')) target.title = previousTitle
    if (description === null) target.removeAttribute('aria-describedby')
    else target.setAttribute('aria-describedby', description)
  }
  timer = setTimeout(async () => {
    text.value = message
    await nextTick()
    if (active !== target || !target.isConnected) return
    const tooltip = bubble.value!
    const reader = target.closest('.reader-view')
    if (reader) {
      const style = getComputedStyle(reader)
      tooltip.style.setProperty('--tooltip-bg', style.getPropertyValue(style.colorScheme === 'dark' ? '--reader-control' : '--reader-ink'))
      tooltip.style.setProperty('--tooltip-fg', style.getPropertyValue(style.colorScheme === 'dark' ? '--reader-ink' : '--paper'))
    } else {
      tooltip.style.removeProperty('--tooltip-bg')
      tooltip.style.removeProperty('--tooltip-fg')
    }
    tooltip.style.left = '0px'
    tooltip.style.top = '0px'
    tooltip.showPopover()
    const anchor = target.getBoundingClientRect()
    const box = tooltip.getBoundingClientRect()
    tooltip.style.left = `${Math.max(10, Math.min(anchor.left + (anchor.width - box.width) / 2, innerWidth - box.width - 10))}px`
    tooltip.style.top = `${Math.max(10, anchor.top - box.height - 8 >= 10 ? anchor.top - box.height - 8 : Math.min(innerHeight - box.height - 10, anchor.bottom + 8))}px`
  }, event.type === 'focusin' ? 0 : 180)
}
function leave(event: Event) {
  const next = (event as FocusEvent | PointerEvent).relatedTarget as Node | null
  if (active && (!next || !active.contains(next))) hide()
}
function key(event: KeyboardEvent) { if (event.key === 'Escape') hide() }
watch(() => route.fullPath, hide)
onMounted(() => {
  document.addEventListener('pointerover', show)
  document.addEventListener('pointerout', leave)
  document.addEventListener('focusin', show)
  document.addEventListener('focusout', leave)
  document.addEventListener('pointerdown', hide)
  document.addEventListener('keydown', key)
  window.addEventListener('scroll', hide, true)
  window.addEventListener('resize', hide)
})
onBeforeUnmount(() => {
  hide()
  document.removeEventListener('pointerover', show)
  document.removeEventListener('pointerout', leave)
  document.removeEventListener('focusin', show)
  document.removeEventListener('focusout', leave)
  document.removeEventListener('pointerdown', hide)
  document.removeEventListener('keydown', key)
  window.removeEventListener('scroll', hide, true)
  window.removeEventListener('resize', hide)
})
</script>

<template><div :id="id" ref="bubble" class="global-tooltip" popover="manual" role="tooltip">{{ text }}</div></template>
