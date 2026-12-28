import { onBeforeUnmount, ref } from 'vue'

export type ToastTone = 'success' | 'warning' | 'error'

export function useToast(durationMs = 3500) {
  const message = ref('')
  const tone = ref<ToastTone>('success')
  const nonce = ref(0)
  let timer: ReturnType<typeof setTimeout> | undefined

  function notify(text: string, nextTone: ToastTone = 'success', customDuration?: number) {
    message.value = text
    tone.value = nextTone
    nonce.value++
    clearTimeout(timer)
    const timeout = customDuration ?? (nextTone === 'error' ? 5500 : durationMs)
    timer = setTimeout(() => { message.value = '' }, timeout)
  }

  onBeforeUnmount(() => clearTimeout(timer))
  return { message, tone, nonce, notify }
}
