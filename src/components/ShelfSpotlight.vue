<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { BookOpen, ChevronLeft, ChevronRight } from 'lucide-vue-next'
import CoverImage from './CoverImage.vue'
import type { MediaItem } from '../domain/library.ts'

const props = defineProps<{ items: MediaItem[] }>()
defineEmits<{ open: [item: MediaItem]; read: [item: MediaItem] }>()
const active = ref(Math.floor(props.items.length / 2))
watch(() => props.items.length, length => {
  if (!length) active.value = 0
  else if (active.value >= length) active.value = Math.floor(length / 2)
})
const current = computed(() => props.items.length ? props.items[active.value % props.items.length] : undefined)
let touchStart = { x: 0, y: 0 }

function offset(index: number) {
  const total = props.items.length
  let distance = (index - active.value + total) % total
  if (distance > total / 2) distance -= total
  return distance
}
function move(direction: number) {
  active.value = (active.value + direction + props.items.length) % props.items.length
}

function startSwipe(event: TouchEvent) {
  const touch = event.touches[0]
  touchStart = { x: touch.clientX, y: touch.clientY }
}

function finishSwipe(event: TouchEvent) {
  const touch = event.changedTouches[0]
  const dx = touch.clientX - touchStart.x
  const dy = touch.clientY - touchStart.y

  if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) {
    event.preventDefault()
    move(dx > 0 ? -1 : 1)
  }
}
</script>

<template>
  <section
    v-if="current"
    class="spotlight"
    aria-label="翻翻书架"
    @keydown.left.prevent="move(-1)"
    @keydown.right.prevent="move(1)"
  >
    <div class="spotlight-stage" @touchstart.passive="startSwipe" @touchend="finishSwipe">
      <span class="spotlight-halo" aria-hidden="true"></span>
      <button
        v-for="(item, index) in items"
        :key="item.id"
        class="spotlight-book"
        :class="{ 'is-current': index === active }"
        :style="{ '--offset': offset(index), '--distance': Math.abs(offset(index)) }"
        :aria-label="`选中《${item.title}》`"
        :aria-pressed="index === active"
        @click="active = index"
      >
        <CoverImage :item="item" eager />
        <span class="spotlight-spine" aria-hidden="true"></span>
      </button>
    </div>
    <div class="spotlight-caption">
      <button class="icon-button spotlight-arrow" aria-label="上一本" @click="move(-1)">
        <ChevronLeft :size="20" />
      </button>
      <Transition name="book-caption" mode="out-in">
        <div :key="current.id" class="spotlight-title" aria-live="polite" aria-atomic="true">
          <button @click="$emit('open', current)">{{ current.title }}</button>
          <p>{{ current.creator }}</p>
        </div>
      </Transition>
      <button class="icon-button spotlight-arrow" aria-label="下一本" @click="move(1)">
        <ChevronRight :size="20" />
      </button>
    </div>
    <div class="spotlight-bottom">
      <span class="spotlight-dots">
        <button
          v-for="(item, index) in items"
          :key="item.id"
          :class="{ active: index === active }"
          :aria-label="`翻到《${item.title}》`"
          :aria-pressed="index === active"
          @click="active = index"
        ></button>
      </span>
      <button class="spotlight-read" :aria-label="`阅读《${current.title}》`" @click="$emit('read', current)">
        <BookOpen :size="17" />阅读
      </button>
    </div>
  </section>
</template>
