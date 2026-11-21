import { ref } from 'vue'
import { siteConfig } from '../config/site.ts'
import { readStorage, storageKeys, writeStorage } from '../storage/browser-storage.ts'

const dark = ref(document.documentElement.dataset.theme === 'dark')
let initialized = false

function applyTheme(value: boolean) {
  dark.value = value
  document.documentElement.dataset.theme = value ? 'dark' : 'light'
  document.querySelector?.<HTMLMetaElement>('meta[name="theme-color"]')
    ?.setAttribute('content', value ? siteConfig.themeColors.dark : siteConfig.themeColors.light)
}

export function useTheme() {
  if (!initialized) {
    initialized = true
    const saved = readStorage(storageKeys.theme)
    applyTheme(saved ? saved === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches)
  }
  function toggleTheme() {
    applyTheme(!dark.value)
    writeStorage(storageKeys.theme, dark.value ? 'dark' : 'light')
  }
  return { dark, toggleTheme }
}
