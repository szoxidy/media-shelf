import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createServer } from 'vite'
import type { ViteDevServer } from 'vite'
import { normalizeMedia } from '../src/domain/library.ts'
import type { MediaItem } from '../src/domain/library.ts'
import type * as ReaderPreferences from '../src/domain/reader-preferences.ts'
import examples from '../data/examples.json' with { type: 'json' }
import publicCatalog from '../data/public-catalog.json' with { type: 'json' }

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
    ...defaults, fontSize: 25, margin: 84, indent: false, lineHeight: 1.9,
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

test('所有示例都有独立的站内封面，不进入通用占位分支', async () => {
  const { default: CoverImage } = await server.ssrLoadModule('/src/components/CoverImage.vue')
  const sources = new Set<string>()
  for (const item of normalizeMedia({ items: examples })) {
    const html = await renderToString(h(CoverImage, { item }))
    assert.doesNotMatch(html, /cover-art--fallback/)
    const cover = html.match(/<img\b[^>]*\bsrc="([^"]+)"/)
    assert.ok(cover, item.id)
    assert.match(cover[1], /example-covers\//)
    sources.add(cover[1])
  }
  assert.equal(sources.size, examples.length)
})

test('全部公开书影音条目都使用本地原始封面，无封面影视仍回退文字封面', async () => {
  const { default: CoverImage } = await server.ssrLoadModule('/src/components/CoverImage.vue')
  const items = normalizeMedia(publicCatalog)
  for (const item of items) {
    const html = await renderToString(h(CoverImage, { item }))
    assert.doesNotMatch(html, /cover-art--fallback/)
    assert.doesNotMatch(html, /cover-art--textual/)
    assert.match(html, /public-covers\//, item.id)
  }
  const customMovie: MediaItem = { id: 'user-no-cover', kind: 'movie', status: 'done', title: '无封面影片', creator: '导演', year: '2024', tags: ['剧情'] }
  const fallbackHtml = await renderToString(h(CoverImage, { item: customMovie }))
  assert.match(fallbackHtml, /cover-art--textual/)
  assert.match(fallbackHtml, /无封面影片/)
})

test('下拉菜单在窄屏靠边对齐，在横屏缩短滚动区并让开触发按钮', async () => {
  const { popoverPlacement } = await server.ssrLoadModule('/src/composables/usePopoverMenu.ts')
  assert.deepEqual(
    popoverPlacement({ top: 80, bottom: 124, right: 312 }, { width: 156, height: 180 }, { width: 320, height: 568 }),
    { side: 'bottom', maxHeight: 424, left: 152, top: 132 },
  )
  assert.deepEqual(
    popoverPlacement({ top: 167, bottom: 211, right: 633 }, { width: 320, height: 290 }, { width: 667, height: 375 }),
    { side: 'top', maxHeight: 147, left: 313, top: 12 },
  )
})

test('顶部推荐区点两侧封面切换居中，点当前居中封面直接触发详情打开', async () => {
  const items: MediaItem[] = [
    { id: 'book-a', kind: 'book', status: 'unmarked', title: '甲书', tags: [] },
    { id: 'book-b', kind: 'book', status: 'unmarked', title: '乙书', tags: [] },
    { id: 'book-c', kind: 'book', status: 'unmarked', title: '丙书', tags: [] },
  ]
  const { resolveSpotlightBookClick } = await server.ssrLoadModule('/src/domain/spotlight.ts')
  const { default: ShelfSpotlight } = await server.ssrLoadModule('/src/components/ShelfSpotlight.vue')
  assert.equal(resolveSpotlightBookClick(1, 1), 'open')
  assert.equal(resolveSpotlightBookClick(1, 0), 0)
  assert.equal(resolveSpotlightBookClick(0, 0), 'open')

  const html = await renderToString(h(ShelfSpotlight, { items }))
  assert.match(html, /class="[^"]*is-current[^"]*spotlight-book[^"]*"[^>]*aria-label="查看《乙书》"[^>]*aria-pressed="true"/)
  assert.match(html, /spotlight-book"[^>]*aria-label="选中《甲书》"[^>]*aria-pressed="false"/)
  assert.match(html, /spotlight-book"[^>]*aria-label="选中《丙书》"[^>]*aria-pressed="false"/)

  const singleHtml = await renderToString(h(ShelfSpotlight, { items: [items[0]] }))
  assert.doesNotMatch(singleHtml, /spotlight-arrow/)
  assert.doesNotMatch(singleHtml, /spotlight-dots/)
})
