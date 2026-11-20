import { ref } from 'vue'

const dark = ref(document.documentElement.dataset.theme === 'dark')
let initialized = false

function applyTheme(value: boolean) {
  dark.value = value
  document.documentElement.dataset.theme = value ? 'dark' : 'light'
}

export function useTheme() {
  if (!initialized) {
    initialized = true
    try {
      const saved = localStorage.getItem('shelf-theme')
      applyTheme(saved ? saved === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches)
    } catch { applyTheme(matchMedia('(prefers-color-scheme: dark)').matches) }
  }
  function toggleTheme() {
    applyTheme(!dark.value)
    try { localStorage.setItem('shelf-theme', dark.value ? 'dark' : 'light') }
    catch { /* The current theme remains usable without browser storage. */ }
  }
  return { dark, toggleTheme }
}
