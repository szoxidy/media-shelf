import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createServer } from 'vite'
import type { ViteDevServer } from 'vite'
import type { MediaItem } from '../src/domain/library.ts'
import type * as ReaderPreferences from '../src/domain/reader-preferences.ts'

let server: ViteDevServer
let cacheDir: string
before(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'shelf-vue-test-'))
  server = await createServer({
    cacheDir,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  })
})
after(async () => {
  try { await server?.close() }
  finally { if (cacheDir) await rm(cacheDir, { recursive: true, force: true }) }
})

test('无效阅读配置逐项恢复，合法值、跟随系统和设备默认值均能读回', async () => {
  const { defaultReaderPreferences, restoreReaderPreferences } =
    await server.ssrLoadModule('/src/domain/reader-preferences.ts') as typeof ReaderPreferences
  const defaults = defaultReaderPreferences(390, true)
  for (const raw of [null, '', '{', 'null', '[]', '"night"']) {
    assert.deepEqual(restoreReaderPreferences(raw, defaults), defaults)
  }
  const invalid = JSON.stringify({
    font: 'constructor', theme: 'old-theme', fontSize: 25, lineHeight: '1.9',
    margin: 999, pages: 'old-layout', flow: {}, indent: false, spacing: 'false', tracking: false,
  })
  assert.deepEqual(restoreReaderPreferences(invalid, defaults), {
    ...defaults, fontSize: 25, margin: 40, indent: false, lineHeight: 1.9,
  })
  const valid = { ...defaults, font: 'sourceSans', fontWeight: 300, theme: 'system', pages: 'single',
    flow: 'scrolled-doc', spacing: false, punctuation: true, margin: 12, lineHeight: 1.65 }
  assert.deepEqual(restoreReaderPreferences(JSON.stringify(valid), defaults), valid)
  const desktop = defaultReaderPreferences(1440, false)
  assert.deepEqual(restoreReaderPreferences('{"fontSize":"NaN","lineHeight":false,"theme":"toString"}', desktop), desktop)
})
test('卡片与详情都把剧透正文放在默认收起的披露控件内，普通感想直接可读', async () => {
  const item: MediaItem = { id: 'sample', kind: 'book', status: 'done', title: '样书', tags: [], review: '仅展开后可读的剧情', spoiler: true }
  for (const name of ['MediaCard', 'MediaDetail']) {
    const { default: component } = await server.ssrLoadModule(`/src/components/${name}.vue`)
    async function render(spoiler: boolean) {
      const context: { teleports?: Record<string, string> } = {}
      const html = await renderToString(h(component, { item: { ...item, spoiler }, ...(name === 'MediaCard' ? { view: 'list' } : {}) }), context)
      return html + (context.teleports?.body ?? '')
    }
    const hidden = await render(true)
    const details = hidden.match(/<details\b([^>]*)>([\s\S]*?)<\/details>/)
    assert.ok(details, name)
    assert.doesNotMatch(details[1], /\bopen\b/)
    assert.ok(details[2].includes(item.review!) && !hidden.replace(details[0], '').includes(item.review!), name)
    const visible = await render(false)
    assert.ok(visible.includes(item.review!) && !visible.includes('<details'), name)
  }
})
test('详情与封面回退不向访客暴露内部元数据来源或待补充占位文案', async () => {
  const item: MediaItem = {
    id: 'sample-clean',
    kind: 'book',
    status: 'unmarked',
    title: '无作者无封面样书',
    tags: [],
    metadataSource: '用户提供的电子书内嵌元数据；简介为本站导读整理',
  }
  const { default: MediaDetail } = await server.ssrLoadModule('/src/components/MediaDetail.vue')
  const context: { teleports?: Record<string, string> } = {}
  const html = await renderToString(h(MediaDetail, { item }), context) + (context.teleports?.body ?? '')
  assert.doesNotMatch(html, /用户提供|内嵌元数据|导读整理|待补充|暂无简介/)
})
