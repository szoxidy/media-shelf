import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { readerThemes, readerThemeVariables } from '../domain/reader-appearance.ts'
import type { ReaderTheme } from '../domain/reader-appearance.ts'
import { readerFontFamily, readerFontWeight, readerFontWeights } from '../domain/reader-fonts.ts'
import { comfortableTypography } from '../domain/reader-layout.ts'
import { defaultReaderPreferences, restoreReaderPreferences } from '../domain/reader-preferences.ts'
import type { ReaderPreferences } from '../domain/reader-preferences.ts'
import { readStorage, storageKeys, writeStorage } from '../storage/browser-storage.ts'

export function useReaderPreferences() {
  const defaults = defaultReaderPreferences(window.innerWidth, document.documentElement.dataset.theme === 'dark')
  const preferences = ref<ReaderPreferences>(
    restoreReaderPreferences(readStorage(storageKeys.readerPreferences), defaults),
  )

  const lineHeightPercent = computed({
    get: () => Math.round(preferences.value.lineHeight * 100),
    set: (value: number) => { preferences.value.lineHeight = value / 100 },
  })

  const weightChoices = computed(() => readerFontWeights(preferences.value.font))

  watch(() => preferences.value.font, font => {
    preferences.value.fontWeight = readerFontWeight(font, preferences.value.fontWeight)
  })

  const systemTheme = matchMedia('(prefers-color-scheme: dark)')
  const systemDark = ref(systemTheme.matches)
  function syncSystemTheme(event: MediaQueryListEvent) {
    systemDark.value = event.matches
  }

  onMounted(() => { systemTheme.addEventListener('change', syncSystemTheme) })
  onBeforeUnmount(() => { systemTheme.removeEventListener('change', syncSystemTheme) })

  const readerTheme = computed<ReaderTheme>(() => (
    preferences.value.theme === 'system'
      ? (systemDark.value ? 'night' : 'paper')
      : preferences.value.theme
  ))
  const palette = computed(() => readerThemes[readerTheme.value])
  const appearance = computed(() => readerThemeVariables(readerTheme.value, readerFontFamily(preferences.value.font)))

  watch(preferences, value => {
    writeStorage(storageKeys.readerPreferences, JSON.stringify(value))
  }, { deep: true })

  function updatePreferences(patch: Partial<ReaderPreferences>) {
    Object.assign(preferences.value, patch)
  }

  function toggleTheme() {
    preferences.value.theme = palette.value.dark ? 'paper' : 'night'
  }

  function followSystem(enabled: boolean) {
    preferences.value.theme = enabled ? 'system' : readerTheme.value
  }

  function resetPreferences(stageWidth: number) {
    preferences.value = { ...defaults, ...comfortableTypography(stageWidth), theme: readerTheme.value }
  }

  function useComfortableTypography(stageWidth: number) {
    Object.assign(preferences.value, comfortableTypography(stageWidth))
  }

  return {
    preferences,
    lineHeightPercent,
    weightChoices,
    readerTheme,
    palette,
    appearance,
    updatePreferences,
    toggleTheme,
    followSystem,
    resetPreferences,
    useComfortableTypography,
  }
}
