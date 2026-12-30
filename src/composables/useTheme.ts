import { ref } from 'vue'
import { siteConfig } from '../config/site.ts'
import { readStorage, storageKeys, writeStorage } from '../storage/browser-storage.ts'

const dark = ref(document.documentElement.dataset.theme === 'dark')
let initialized = false

/** Safari 切换顶栏颜色时需要新节点，回弹区域跟随同一背景。 */
export function syncBrowserThemeColor(color: string) {
  const next = document.createElement('meta')
  next.name = 'theme-color'
  next.content = color
  document.querySelector('meta[name="theme-color"]')?.remove()
  document.head.appendChild(next)
  document.documentElement.style.backgroundColor = color
  document.body.style.backgroundColor = color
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
    if (typeof window !== 'undefined') {
      window.addEventListener('shelf:synced', () => {
        const next = readStorage(storageKeys.theme)
        if (next === 'dark' || next === 'light') applyTheme(next === 'dark')
      })
    }
  }
  function toggleTheme() {
    applyTheme(!dark.value)
    writeStorage(storageKeys.theme, dark.value ? 'dark' : 'light')
  }
  return { dark, toggleTheme }
}
