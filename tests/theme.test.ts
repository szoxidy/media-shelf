import test from 'node:test'
import assert from 'node:assert/strict'
import { effectScope, nextTick } from 'vue'

test('theme switching still updates the page after its first view is unmounted', async () => {
  const values = new Map<string, string>()
  const root = { dataset: { theme: 'light' }, style: { backgroundColor: '' } }
  const body = { style: { backgroundColor: '' } }
  const metaNodes: Array<{ name: string; content: string; remove: () => void }> = []
  const makeMeta = (name = '', content = '') => {
    const node = {
      name,
      content,
      remove() {
        const idx = metaNodes.indexOf(node)
        if (idx >= 0) metaNodes.splice(idx, 1)
      },
    }
    return node
  }
  metaNodes.push(makeMeta('theme-color', '#f8f7f1'))
  Object.assign(globalThis, {
    document: {
      documentElement: root,
      body,
      head: { appendChild: (node: ReturnType<typeof makeMeta>) => { metaNodes.push(node); return node } },
      createElement: () => makeMeta(),
      querySelector: (selector: string) => selector === 'meta[name="theme-color"]' ? metaNodes[0] ?? null : null,
    },
    localStorage: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) },
    matchMedia: () => ({ matches: false }),
  })
  const { useTheme, syncBrowserThemeColor, restoreSiteThemeColor } = await import('../src/composables/useTheme.ts')
  const { siteConfig } = await import('../src/config/site.ts')
  const firstView = effectScope()
  firstView.run(useTheme)
  firstView.stop()

  const nextView = effectScope()
  const theme = nextView.run(useTheme)!
  const initialMeta = metaNodes[0]
  theme.toggleTheme()
  await nextTick()
  assert.equal(root.dataset.theme, 'dark')
  assert.equal(values.get('shelf-theme'), 'dark')
  assert.notEqual(metaNodes[0], initialMeta)
  assert.equal(metaNodes[0]?.content, siteConfig.themeColors.dark)
  assert.equal(body.style.backgroundColor, siteConfig.themeColors.dark)

  syncBrowserThemeColor('#2a2824', '#2a2824')
  assert.equal(metaNodes[0]?.content, '#2a2824')
  assert.equal(body.style.backgroundColor, '#2a2824')
  restoreSiteThemeColor()
  assert.equal(metaNodes[0]?.content, siteConfig.themeColors.dark)

  theme.toggleTheme()
  await nextTick()
  assert.equal(root.dataset.theme, 'light')
  assert.equal(metaNodes[0]?.content, siteConfig.themeColors.light)
  nextView.stop()
})
