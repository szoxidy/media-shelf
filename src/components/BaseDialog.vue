<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { X } from 'lucide-vue-next'

const props = defineProps<{
  open: boolean
  title: string
  wide?: boolean
}>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
const closing = ref(false)

watch(() => props.open, value => {
  if (value) { closing.value = false; dialog.value?.showModal() }
  else dialog.value?.close()
})
onMounted(() => { if (props.open) dialog.value?.showModal() })
onBeforeUnmount(() => dialog.value?.close())

async function requestClose() {
  if (closing.value || !dialog.value?.open) return
  closing.value = true
  await nextTick()
  await Promise.all(dialog.value.getAnimations().map(animation => animation.finished.catch(() => {})))
  emit('close')
  await nextTick()
  closing.value = false
}

function backdrop(event: MouseEvent) {
  if (event.target !== dialog.value) return
  const rect = dialog.value.getBoundingClientRect()
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) void requestClose()
}
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="dialog" :class="{ 'dialog--wide': wide, 'dialog--closing': closing }" :aria-label="title" @cancel.prevent="requestClose" @click="backdrop">
      <button class="dialog-close icon-button" :aria-label="`关闭${title}`" @click="requestClose"><X :size="19" /></button>
      <div class="dialog-content"><slot /></div>
    </dialog>
  </Teleport>
</template>
