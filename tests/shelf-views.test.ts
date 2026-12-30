import { after, before, test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRenderer, createSSRApp, h, ssrContextKey, watch } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createMemoryHistory, createRouter } from 'vue-router'
import 'fake-indexeddb/auto'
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
    resolve: { alias: { '#shelf-data': join(process.cwd(), 'data/public-catalog.json') } },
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
  assert.match(html, /spotlight-bottom[\s\S]*spotlight-dots[\s\S]*spotlight-read/)

  const singleHtml = await renderToString(h(ShelfSpotlight, { items: [items[0]] }))
  assert.doesNotMatch(singleHtml, /spotlight-arrow/)
  assert.doesNotMatch(singleHtml, /spotlight-dots/)
})

test('导入书的详情将编辑操作放在标题区、阅读按钮独立成行，且优先打开本机副本', async () => {
  const { default: MediaDetail } = await server.ssrLoadModule('/src/components/MediaDetail.vue')
  const item: MediaItem = { id: 'sample', title: '样书', kind: 'book', status: 'unmarked', tags: [], readingUrl: 'https://example.org/' }
  const context: { teleports?: Record<string, string> } = {}
  await renderToString(h(MediaDetail, { item, privateBook: { id: 'sample-file' } }), context)
  const html = context.teleports?.body ?? ''
  assert.match(html, /detail-heading[\s\S]*编辑信息[\s\S]*重新识别[\s\S]*<\/header>\s*<div class="detail-actions">[\s\S]*detail-read[\s\S]*detail-body/)
  assert.doesNotMatch(html, /读原文/)
})

async function mountView(t: TestContext, name: 'ShelfView' | 'LibraryView', path: string) {
  const media = Object.assign(new EventTarget(), { matches: true })
  const matchMedia = () => media
  let unmount = () => {}
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null } })
  Object.assign(globalThis, {
    document: {
      documentElement: { dataset: {}, style: {} }, body: { style: {} },
      head: { appendChild() {} }, querySelector: () => null, createElement: () => ({}),
    },
    window: Object.assign(new EventTarget(), { matchMedia }), matchMedia,
  })
  t.after(() => {
    unmount()
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
    for (const key of ['window', 'document', 'matchMedia']) Reflect.deleteProperty(globalThis, key)
  })
  const { default: view } = await server.ssrLoadModule(`/src/views/${name}.vue`)
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { name: 'shelf', path: '/', component: {} },
    { name: 'library', path: '/library', component: {} },
    { name: 'reading', path: '/reading', component: {} },
    { name: 'reader', path: '/read/:bookId', component: {} },
  ] })
  await router.push(path)
  // Mount the real setup and lifecycle hooks without a browser, render snapshots with the same state.
  const noop = () => {}
  const node = () => ({})
  const renderer = createRenderer<object, object>({
    createElement: node, createComment: node, createText: node, parentNode: () => null, nextSibling: () => null,
    insert: noop, remove: noop, patchProp: noop, setText: noop, setElementText: noop,
  })
  const setup = () => view.setup({}, { expose: noop })
  let state!: ReturnType<typeof setup>
  const app = renderer.createApp({ setup() {
    state = setup()
    return () => null
  } }).provide(ssrContextKey, {}).use(router)
  app.mount({})
  unmount = () => app.unmount()
  const render = () => renderToString(createSSRApp({ ...view, setup: () => state }).use(router))
  return { state, router, render, media }
}

test('书架手势避开系统边缘和推荐区，取消、多指和竖滑不触发抽屉，工具菜单保留电子书导入', async t => {
  const { state, render, media } = await mountView(t, 'ShelfView', '/')
  const html = await render()
  assert.match(html, /导入电子书/)
  assert.doesNotMatch(html, /导入清单|导出清单|wordmark-dot/)
  const point = (clientX: number, clientY = 0, identifier = 1) => ({ clientX, clientY, identifier })
  const start = (x: number, selector = '') => state.onShellTouchStart({
    target: { closest: (selectors: string) => selector && selectors.includes(selector) }, touches: [point(x)],
  })
  const end = (x: number, id = 1) => state.onShellTouchEnd({ touches: [], changedTouches: [point(x, 0, id)] })
  start(12)
  end(100)
  start(30, '.spotlight-stage')
  end(120)
  start(30)
  state.cancelDrawerSwipe()
  end(120)
  start(30)
  state.onShellTouchMove({ touches: [point(32, 30)] })
  end(120)
  start(30)
  state.onShellTouchMove({ touches: [point(40), point(50, 0, 2)] })
  end(120)
  start(30)
  end(120, 2)
  assert.equal(state.sidebarOpen.value, false)
  start(36)
  media.matches = false
  end(120)
  assert.equal(state.sidebarOpen.value, false)
  media.matches = true
  start(36)
  end(120)
  assert.equal(state.sidebarOpen.value, true)
  start(200)
  end(120)
  assert.equal(state.sidebarOpen.value, false)
})

test('自建书目和公开书目用同一原生文件入口，单本关联一次，后续导入不误绑', { timeout: 8000 }, async t => {
  const { saveUserEntry } = await server.ssrLoadModule('/src/storage/user-entries.ts')
  await saveUserEntry({ id: 'user-sample', kind: 'book', title: '自建样书', status: 'unmarked', tags: [] })
  const { state, router, render } = await mountView(t, 'LibraryView', '/library')
  await new Promise<void>((resolve, reject) => {
    watch(state.loaded, () => resolve(), { once: true })
    watch(state.error, () => reject(Error(state.message.value)), { once: true })
  })
  const empty = await render()
  assert.match(empty, /<input id="library-file-input" type="file" accept="\.epub,\.mobi,\.azw,\.azw3,\.pdf,application\/epub\+zip,application\/pdf,application\/x-mobipocket-ebook" multiple/)
  assert.equal(empty.match(/for="library-file-input"/g)?.length, 2)
  const entry = normalizeMedia(publicCatalog).find(item => item.kind === 'book')!
  await router.push({ name: 'library', query: { entry: entry.id } })
  assert.equal(state.pendingBook.value.title, entry.title)
  await router.push('/library?entry=user-sample')
  const pending = await render()
  assert.match(pending, /尚未导入《自建样书》/)
  assert.match(pending, /<label for="library-file-input" class="[^"]*private-association__action/)
  const file = (name: string) => new File(['PK\x03\x04', name], name + '.epub')
  await state.importBooks([file('first')])
  assert.equal(router.currentRoute.value.query.entry, undefined)
  state.editBook(state.editions.value[0])
  assert.equal(state.editingItem.value.id, 'user-sample')
  await state.saveBookInfo({ title: '改后自建书名', creator: '改后作者', tags: ['精读'] })
  assert.equal(state.editions.value[0].title, '改后自建书名')
  assert.equal(state.userEntries.value.find((e: MediaItem) => e.id === 'user-sample')?.title, '改后自建书名')
  state.editBook(state.editions.value[0])
  await state.saveRecord({ id: state.editingItem.value.id, status: 'current', review: '样书札记', spoiler: false })
  assert.equal(state.editingItem.value.review, '样书札记')
  await state.removeRecord('user-sample')
  assert.equal(state.editingItem.value.review, undefined)
  state.editingBookId.value = null
  await state.importBooks([file('second')])
  const books = state.books.value as { id: string; entryId: string | null }[]
  assert.equal(books.filter(book => book.entryId === 'user-sample').length, 1)
  assert.equal(books.filter(book => book.entryId === null).length, 1)
  const opened = new Promise<void>(resolve => router.afterEach(to => { if (to.name === 'reader') resolve() }))
  await router.push('/library?entry=user-sample')
  await opened
  assert.equal(router.currentRoute.value.params.bookId, books.find(book => book.entryId)?.id)
})

test('批量导入在整批结束后统一刷新一次书架，非法文件以 error 语义提示', { timeout: 8000 }, async t => {
  const { openDatabase } = await server.ssrLoadModule('/src/storage/database.ts')
  const db = await openDatabase()
  const origTx = db.transaction.bind(db)
  let getAllBooksTx = 0
  Object.defineProperty(db, 'transaction', {
    configurable: true,
    value: (...args: Parameters<IDBDatabase['transaction']>) => {
      if (args[0] === 'books' && (args[1] ?? 'readonly') === 'readonly') getAllBooksTx++
      return origTx(...args)
    },
  })
  t.after(() => Object.defineProperty(db, 'transaction', { configurable: true, value: origTx }))

  const { state } = await mountView(t, 'ShelfView', '/')
  await new Promise<void>(resolve => setTimeout(resolve, 40))
  getAllBooksTx = 0
  const files = ['a', 'b', 'c'].map(name => new File(['PK\x03\x04', name], `${name}.epub`))
  await state.handleEbookDrop(files)
  // 3 本新书：每本 1 次存在性检查 + 整批结束后 1 次 listPrivateBookMetadata（共 4 次，而非每本一次全表刷新）
  assert.equal(getAllBooksTx, 4)
  assert.equal(state.toastTone.value, 'success')
  await state.handleEbookDrop([new File(['bad'], 'bad.txt')])
  assert.equal(state.toastTone.value, 'error')
})

test('书架读取 IndexedDB 失败时以 error 语义弹出提示', { timeout: 8000 }, async t => {
  const { openDatabase } = await server.ssrLoadModule('/src/storage/database.ts')
  const db = await openDatabase()
  const origTx = db.transaction.bind(db)
  Object.defineProperty(db, 'transaction', {
    configurable: true,
    value: (...args: Parameters<IDBDatabase['transaction']>) => {
      if (args[0] === 'books') throw Error('模拟书架存储读取失败')
      return origTx(...args)
    },
  })
  t.after(() => Object.defineProperty(db, 'transaction', { configurable: true, value: origTx }))

  const { state } = await mountView(t, 'ShelfView', '/')
  await new Promise<void>(resolve => setTimeout(resolve, 40))
  assert.equal(state.toastTone.value, 'error')
  assert.match(state.toast.value, /模拟书架存储读取失败/)
})

test('MediaDetail 仅提交实际变动的字段，且 ShelfView / LibraryView 均不覆盖未修改的标签与个人记录', { timeout: 8000 }, async t => {
  const { default: MediaDetail } = await server.ssrLoadModule('/src/components/MediaDetail.vue')
  const emitted: Partial<MediaItem>[] = []
  const item: MediaItem = {
    id: 'private-book-demo',
    kind: 'book',
    status: 'done',
    title: '被讨厌的勇气',
    subtitle: '自我启发之父阿德勒的哲学课',
    creator: '岸见一郎、古贺史健',
    year: '2015',
    tags: ['心理学', '关系与沟通'],
    summary: '公开简介',
    review: '保留札记',
    score: 9,
  }
  const noop = () => {}
  const node = () => ({})
  let detailState!: {
    infoEditing: { value: boolean }
    infoDraft: { value: Record<string, string> }
    toggleInfoEditing: () => void
    saveInfo: () => void
  }
  const renderer = createRenderer<object, object>({
    createElement: node, createComment: node, createText: node, parentNode: () => null, nextSibling: () => null,
    insert: noop, remove: noop, patchProp: noop, setText: noop, setElementText: noop,
  })
  const app = renderer.createApp({
    setup() {
      detailState = MediaDetail.setup(
        { item, privateBook: { id: 'book-file-1' } },
        { emit: (name: string, payload: Partial<MediaItem>) => { if (name === 'updateInfo') emitted.push(payload) }, expose: noop },
      )
      return () => null
    },
  }).provide(ssrContextKey, { modules: new Set() })
  app.mount({})
  t.after(() => app.unmount())

  // 无修改或仅首尾空格变动 -> 不触发 updateInfo
  detailState.toggleInfoEditing()
  detailState.infoDraft.value.title = '  被讨厌的勇气  '
  detailState.saveInfo()
  assert.equal(emitted.length, 0)
  assert.equal(detailState.infoEditing.value, false)

  // 取消编辑 -> 不触发 updateInfo
  detailState.toggleInfoEditing()
  detailState.infoDraft.value.summary = '临时草稿'
  detailState.toggleInfoEditing()
  assert.equal(emitted.length, 0)

  // 仅修改简介 -> 只提交 summary
  detailState.toggleInfoEditing()
  detailState.infoDraft.value.summary = '精修简介'
  detailState.saveInfo()
  assert.deepEqual(emitted.at(-1), { summary: '精修简介' })

  // 主动把书名改回内嵌值 Embedded -> 只提交 title
  detailState.toggleInfoEditing()
  detailState.infoDraft.value.title = 'Embedded'
  detailState.saveInfo()
  assert.deepEqual(emitted.at(-1), { title: 'Embedded' })

  // 显式清空副标题与标签 -> 仅提交被清空的键
  detailState.toggleInfoEditing()
  detailState.infoDraft.value.subtitle = ''
  detailState.infoDraft.value.tags = ''
  detailState.saveInfo()
  assert.deepEqual(emitted.at(-1), { subtitle: undefined, tags: [] })

  // LibraryView 入口只改简介时，不再把未修改的 tags 清成 []，且保留个人感想与自建资料
  const { saveUserEntry } = await server.ssrLoadModule('/src/storage/user-entries.ts')
  const { savePersonalRecord } = await server.ssrLoadModule('/src/storage/personal-records.ts')
  await saveUserEntry({ id: 'user-diff-book', kind: 'book', title: '自建书', creator: '自建作者', status: 'done', tags: ['保留标签'] })
  await savePersonalRecord({ id: 'user-diff-book', status: 'done', score: 8.5, review: '绝不能丢的札记', spoiler: false })
  const { state: lib } = await mountView(t, 'LibraryView', '/library?entry=user-diff-book')
  await new Promise<void>(resolve => {
    if (lib.loaded.value) resolve()
    else watch(lib.loaded, () => resolve(), { once: true })
  })
  await lib.importBooks([new File(['PK\x03\x04', 'diff-book'], 'diff-book.epub')])
  const edition = lib.editions.value.find((entry: { book: { entryId: string | null } }) => entry.book.entryId === 'user-diff-book')
  assert.ok(edition)
  lib.editBook(edition)
  await lib.saveBookInfo({ summary: '只改简介' })
  const updatedEntry = lib.userEntries.value.find((e: MediaItem) => e.id === 'user-diff-book')
  assert.deepEqual(updatedEntry?.tags, ['保留标签'])
  assert.equal(updatedEntry?.summary, '只改简介')
  assert.equal(lib.records.value['user-diff-book']?.review, '绝不能丢的札记')
})
