import { onBeforeUnmount, ref } from 'vue'

export function useToast(durationMs = 3500) {
  const message = ref('')
  let timer: ReturnType<typeof setTimeout> | undefined

  function notify(text: string) {
    message.value = text
    clearTimeout(timer)
    timer = setTimeout(() => { message.value = '' }, durationMs)
  }

  onBeforeUnmount(() => clearTimeout(timer))
  return { message, notify }
}
