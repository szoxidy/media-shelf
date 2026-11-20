import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope, nextTick } from 'vue'

test('theme switching still updates the page after its first view is unmounted', async () => {
  const values = new Map<string, string>()
  const root = { dataset: { theme: 'light' } }
  Object.assign(globalThis, {
    document: { documentElement: root },
    localStorage: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) },
    matchMedia: () => ({ matches: false }),
  })
  const { useTheme } = await import('../src/composables/useTheme.ts')
  const firstView = effectScope()
  firstView.run(useTheme)
  firstView.stop()

  const nextView = effectScope()
  const theme = nextView.run(useTheme)!
  theme.toggleTheme()
  await nextTick()
  assert.equal(root.dataset.theme, 'dark')
  assert.equal(values.get('shelf-theme'), 'dark')
  theme.toggleTheme()
  await nextTick()
  assert.equal(root.dataset.theme, 'light')
  nextView.stop()
})
