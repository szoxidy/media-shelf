import { ref } from 'vue'
import { siteConfig } from '../config/site.ts'
import { readStorage, storageKeys, writeStorage } from '../storage/browser-storage.ts'

const dark = ref(document.documentElement.dataset.theme === 'dark')
let initialized = false

/** Replace the theme-color meta node so iOS Safari repaints the browser chrome immediately. */
export function syncBrowserThemeColor(color: string, background = color) {
  const existing = document.querySelector?.<HTMLMetaElement>('meta[name="theme-color"]')
  if (document.head && typeof document.createElement === 'function') {
    existing?.remove()
    const next = document.createElement('meta')
    next.name = 'theme-color'
    next.content = color
    document.head.appendChild(next)
  } else {
    existing?.setAttribute('content', color)
  }
  if (document.documentElement.style) document.documentElement.style.backgroundColor = background
  if (document.body?.style) document.body.style.backgroundColor = background
}

export function restoreSiteThemeColor() {
  const color = dark.value ? siteConfig.themeColors.dark : siteConfig.themeColors.light
  syncBrowserThemeColor(color)
}

function applyTheme(value: boolean) {
  dark.value = value
  document.documentElement.dataset.theme = value ? 'dark' : 'light'
  restoreSiteThemeColor()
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
