import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire, registerHooks } from 'node:module'
import type { TestContext } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { createRenderer, nextTick, ref, shallowRef, watch } from 'vue'
import type { PrivateBook } from '../src/domain/ebook-file.ts'
import { defaultReaderPreferences } from '../src/domain/reader-preferences.ts'
import {
  buildEpubTypographyStyles,
  ensureUsableEpubToc,
  flattenEpubToc,
  normalizeEpubNavigation,
  openLocalEpub,
  prependEpubPolicy,
  resolveActiveChapterHref,
  resolveEpubLinkTarget,
  serializeEpubCssRules,
  resolveEpubSectionHref,
} from '../src/domain/epub-source.ts'
import { classifyReaderTouch, viewportTouchPoint } from '../src/domain/reader-gestures.ts'
import { scrollChapter, scrollProgress } from '../src/domain/reader-layout.ts'
import { buildEpubThemeStyles } from '../src/domain/reader-appearance.ts'
import { readerFontFamily, readerTypographyWeight } from '../src/domain/reader-fonts.ts'
import { noteLabel, notePosition, noteTarget } from '../src/domain/reader-notes.ts'
import {
  alignEpubPaginatedScrollOffset,
  EpubTextFormatter,
  measureCfiOffsetInContents,
  syncEpubVisibleFocusables,
} from '../src/infrastructure/epub-dom.ts'

test('note references resolve same-file, sibling and encoded cross-chapter targets inside the book', () => {
  assert.deepEqual(noteTarget('#note63n', 'Text/chapter1.xhtml'), { path: 'Text/chapter1.xhtml', id: 'note63n' })
  assert.deepEqual(noteTarget('../Text/part0054.xhtml#note_1', 'Text/chapter1.xhtml'), { path: 'Text/part0054.xhtml', id: 'note_1' })
  assert.deepEqual(noteTarget('notes/%E6%B3%A8%E9%87%8A.xhtml#%E6%B3%A81', 'Text/chapter1.xhtml'), { path: 'Text/notes/注释.xhtml', id: '注1' })
  assert.equal(noteTarget('https://example.com/#note1', 'chapter.xhtml'), null)
  assert.equal(noteTarget('//example.com/#note1', 'chapter.xhtml'), null)
  assert.equal(noteTarget('javascript:alert(1)#note1', 'chapter.xhtml'), null)
  assert.equal(noteTarget('chapter2.xhtml', 'chapter.xhtml'), null)
  assert.equal(noteTarget('#%invalid', 'chapter.xhtml'), null)
})

test('尾注章节解析复用 OPF 前缀、URI 解码和相对路径候选', () => {
  const sections = new Set(['Text/notes/注释.xhtml', 'Text/chapter.xhtml'])
  const hasSection = (href: string) => sections.has(href)
  assert.equal(resolveEpubSectionHref('OEBPS/Text/notes/%E6%B3%A8%E9%87%8A.xhtml', 'OEBPS', hasSection), 'Text/notes/注释.xhtml')
  assert.equal(resolveEpubSectionHref('Text/chapter.xhtml', 'OEBPS', hasSection), 'Text/chapter.xhtml')
  assert.equal(resolveEpubSectionHref('missing.xhtml', 'OEBPS', hasSection), undefined)
})

test('notes retain printed labels and use chapter-local ordinals for unnumbered image markers', () => {
  assert.equal(noteLabel('', 1), '1')
  assert.equal(noteLabel('注', 2), '2')
  assert.equal(noteLabel('[2]', 1), '2')
  assert.equal(noteLabel('①', 4), '1')
  assert.equal(noteLabel('†', 4), '†')
  assert.equal(noteLabel('注释', 4), '4')
})

test('notes fit above or below the reference and stay on narrow and short viewports', () => {
  assert.deepEqual(notePosition({ left: 300, top: 220, bottom: 230 }, { width: 300, height: 160 }, { width: 320, height: 568 }), { left: 10, top: 240 })
  assert.deepEqual(notePosition({ left: 300, top: 520, bottom: 530 }, { width: 300, height: 160 }, { width: 320, height: 568 }), { left: 10, top: 350 })
  assert.deepEqual(notePosition({ left: -5, top: 130, bottom: 140 }, { width: 300, height: 230 }, { width: 320, height: 260 }), { left: 10, top: 10 })
})

const require = createRequire(import.meta.url)
const epubRequire = createRequire(require.resolve('epubjs/package.json'))
const JSZip = epubRequire('jszip')
const ePub = require('epubjs').default

test('CFI 格式化目标或 contents.range 出错时定位返回空值而不抛错', () => {
  const contents = { cfiBase: '/6', range: () => { throw Error('broken cfi') } } as never
  assert.equal(measureCfiOffsetInContents(contents, 'epubcfi(/6!/4/2:3)', new EpubTextFormatter()), null)
})

test('Ruby 注音节点不参与前后邻字符计算，避免误插中西文空格', () => {
  const previousNodeFilter = globalThis.NodeFilter
  Object.defineProperty(globalThis, 'NodeFilter', { configurable: true, value: { SHOW_TEXT: 4 } })
  const block = {}
  const makeParent = (name: string) => ({ closest: (selector: string) => {
    if (selector.startsWith('pre,') && name === 'rt') return {}
    if (selector.startsWith('p,') && name === 'p') return block
    return null
  } })
  const nodes = [
    { data: '中文', parentElement: makeParent('p') },
    { data: 'A', parentElement: makeParent('rt') },
    { data: '中文', parentElement: makeParent('p') },
  ] as unknown as Text[]
  let index = 0
  const contents = {
    document: {
      body: {},
      createTreeWalker: () => ({ nextNode: () => nodes[index++] || null }),
    },
  } as never
  try {
    new EpubTextFormatter().format(contents, { punctuation: false, spacing: true })
    assert.equal(nodes[2].data, '中文')
  } finally {
    if (previousNodeFilter) Object.defineProperty(globalThis, 'NodeFilter', { configurable: true, value: previousNodeFilter })
    else Reflect.deleteProperty(globalThis, 'NodeFilter')
  }
})

test('EPUB-root navigation resolves nested chapters while retaining their fragments', () => {
  const items = [{ id: 'part', label: 'Part', href: '/EPUB/Text/part.xhtml', subitems: [
    { id: 'chapter', label: 'Chapter', href: 'EPUB/Text/chapter.xhtml#section-2' },
  ] }]
  const sections = new Set(['Text/part.xhtml', 'Text/chapter.xhtml'])
  const actual = normalizeEpubNavigation(items, '/EPUB/', href => sections.has(href.split('#')[0]))
  assert.equal(actual[0].href, 'Text/part.xhtml')
  assert.equal(actual[0].subitems?.[0].href, 'Text/chapter.xhtml#section-2')
  assert.equal(items[0].subitems[0].href, 'EPUB/Text/chapter.xhtml#section-2')
})

test('navigation keeps valid and unresolved targets instead of guessing similarly named sections', () => {
  const items = [
    { id: 'valid', label: 'Valid', href: 'EPUB/chapter.xhtml' },
    { id: 'missing', label: 'Missing', href: 'EPUB/missing.xhtml' },
    { id: 'different', label: 'Different', href: 'EPUB-extra/chapter.xhtml' },
  ]
  const sections = new Set(['EPUB/chapter.xhtml', 'chapter.xhtml'])
  assert.deepEqual(normalizeEpubNavigation(items, '/EPUB/', href => sections.has(href)).map(item => item.href), items.map(item => item.href))
})

test('URI-encoded chapter names retain spaces, parentheses and section anchors', () => {
  const filename = 'Luo Ji Xue Dao Lun (Di 15Ban )_split_002.html'
  const items = [{ id: 'logic', label: 'Chapter 1', href: 'Luo%20Ji%20Xue%20Dao%20Lun%20%28Di%2015Ban%20%29_split_002.html#sigil_toc_id_1' }]
  const actual = normalizeEpubNavigation(items, '/', href => href.split('#')[0] === filename)
  assert.equal(actual[0].href, `${filename}#sigil_toc_id_1`)
  assert.equal(normalizeEpubNavigation([{ id: 'invalid', label: 'Invalid', href: 'bad%name.html' }], '/', () => false)[0].href, 'bad%name.html')
})

async function createEpubFixture() {
  const zip = new JSZip()
  zip.file('mimetype', 'application/epub+zip')
  zip.file('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
  zip.file('OEBPS/content.opf', '<?xml version="1.0"?><package version="2.0" unique-identifier="id" xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">test-ebook</dc:identifier><dc:title>Local EPUB regression fixture</dc:title><dc:language>en</dc:language></metadata><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest><spine toc="ncx"><itemref idref="chapter"/></spine></package>')
  zip.file('OEBPS/chapter.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One chapter</title></head><body><h1 id="first">Readable local book</h1></body></html>')
  zip.file('OEBPS/toc.ncx', '<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="test-ebook"/></head><docTitle><text>Local EPUB regression fixture</text></docTitle><navMap><navPoint id="chapter" playOrder="1"><navLabel><text>One chapter</text></navLabel><content src="OEBPS/chapter.xhtml#first"/></navPoint></navMap></ncx>')
  const bytes = await zip.generateAsync({ type: 'arraybuffer' })
  return new Blob([bytes], { type: 'application/epub+zip' })
}

function stubGlobal(t: TestContext, key: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { configurable: true, value })
  t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key) })
}

test('a real in-memory EPUB opens without requesting its bytes as a URL', async t => {
  stubGlobal(t, 'window', { URL, decodeURIComponent })
  let requests = 0
  const book = ePub({ requestMethod: async () => { requests++; throw Error('Local EPUB attempted a network request') } })
  try {
    await openLocalEpub(book, await createEpubFixture())
    await book.opened
    assert.equal((await book.loaded.metadata).title, 'Local EPUB regression fixture')
    assert.equal((await book.loaded.navigation).toc[0].label, 'One chapter')
    const navigation = (await book.loaded.navigation).toc
    assert.equal(book.spine.get(navigation[0].href), null)
    const normalized = normalizeEpubNavigation(navigation, book.path.resolve('.'), href => Boolean(book.spine.get(href)))
    assert.equal(normalized[0].href, 'chapter.xhtml#first')
    assert.ok(book.spine.get(normalized[0].href))
    assert.equal(requests, 0)
  } finally { book.destroy() }
})

function deferred() {
  let resolve!: () => void
  let reject!: (cause: Error) => void
  const promise = new Promise<void>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

// 运行实际 composable、Vue watcher 和内存 EPUB。仅控制渲染边界，复现指定的完成顺序。
async function mountReader(
  t: TestContext,
  options?: {
    totalPages?: number
    sectionText?: string
    scrolled?: { scrollHeight: number; clientHeight: number }
    canCountChars?: () => boolean
    onReadChars?: (chars: number) => void
  },
) {
  let unmount: (() => void) | undefined
  t.after(() => unmount?.())
  stubGlobal(t, 'window', { URL, decodeURIComponent })
  stubGlobal(t, 'requestAnimationFrame', setImmediate)
  stubGlobal(t, 'cancelAnimationFrame', clearImmediate)
  stubGlobal(t, 'matchMedia', () => ({ matches: true }))
  const writes: [string, string][] = []
  stubGlobal(t, 'localStorage', { getItem: () => null, setItem: (key: string, value: string) => writes.push([key, value]) })
  // Node 原生 TS 测试需对应 Vite 的资源 URL 和 epubjs 的 CommonJS 默认导出。
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (specifier.endsWith('.woff2?url')) return { shortCircuit: true, url: 'data:text/javascript,export default "font.woff2"' }
    if (specifier === 'epubjs') {
      const entry = next(specifier, context).url
      return { shortCircuit: true, url: `data:text/javascript,import lib from '${entry}';export default lib.default` }
    }
    return next(specifier, context)
  } })
  t.after(() => hooks.deregister())
  const { useEpubReader } = await import('../src/composables/useEpubReader.ts')
  const noop = () => {}
  const cfi = (page: number) => `epubcfi(/6/2!/4/2:${page})`
  const totalPages = options?.totalPages ?? 10
  let page = 1
  const location = () => {
    const point = { cfi: cfi(page), index: 0, displayed: { page, total: totalPages } }
    return { start: point, end: point, atStart: page === 1, atEnd: page >= totalPages }
  }
  const scrollListeners = new Map<string, () => void>()
  const container = options?.scrolled ? {
    scrollTop: 0,
    scrollHeight: options.scrolled.scrollHeight,
    clientHeight: options.scrolled.clientHeight,
    addEventListener: (name: string, fn: () => void) => { scrollListeners.set(name, fn) },
    removeEventListener: (name: string) => { scrollListeners.delete(name) },
  } : undefined
  let relocate = (_location: ReturnType<typeof location>) => {}
  let contentHook: ((contents: unknown) => void | Promise<void>) | undefined
  const displays: string[] = []
  const rendition = {
    settings: { flow: options?.scrolled ? 'scrolled-doc' : 'paginated', spread: 'none' },
    manager: container ? { container, writingMode: 'horizontal-tb', settings: { direction: 'ltr', axis: 'vertical', gap: 0 }, views: [] } : undefined,
    hooks: { content: { register: (fn: (contents: unknown) => void | Promise<void>) => { contentHook = fn } } },
    themes: { register: noop, select: noop, override: t.mock.fn(noop) },
    on: (_event: string, listener: typeof relocate) => { relocate = listener },
    q: { enqueue: async (action: () => void) => action() },
    getContents: () => [],
    currentLocation: location,
    display: async (target = '') => {
      displays.push(target)
      if (options?.sectionText && contentHook) {
        stubGlobal(t, 'NodeFilter', { SHOW_TEXT: 4 })
        const fakeDoc = {
          body: { innerText: options.sectionText, textContent: options.sectionText },
          head: { appendChild: noop },
          getElementById: () => null,
          createElement: () => ({ dataset: {}, style: {}, setAttribute: noop }),
          createTreeWalker: () => ({ nextNode: () => null }),
          querySelectorAll: () => [],
          addEventListener: noop,
        }
        await contentHook({
          sectionIndex: 0,
          document: fakeDoc,
          window: { frameElement: null, getSelection: () => null },
        })
      }
      page = target === 'chapter.xhtml#second' ? 2 : Number(target.match(/:(\d+)\)$/)?.[1] ?? 1)
      relocate(location())
    },
    next: async () => { page = Math.min(totalPages, page + 1); relocate(location()) },
    prev: async () => { page = Math.max(1, page - 1); relocate(location()) },
    flow(value: string) { this.settings.flow = value },
    spread(value: string) { this.settings.spread = value },
    reportLocation: async () => { relocate(location()) },
    destroy: noop,
  }
  t.mock.method(require('epubjs').Book.prototype, 'renderTo', () => rendition)
  const file = shallowRef<PrivateBook | null>({ id: 'test', filename: 'test.epub', format: 'epub', blob: await createEpubFixture(),
    size: 1, addedAt: '', entryId: null, trashed: false })
  const preferences = ref({
    ...defaultReaderPreferences(800, false),
    ...(options?.scrolled ? { flow: 'scrolled-doc' as const } : {}),
  })
  const doublePage = ref(false)
  let reader!: ReturnType<typeof useEpubReader>
  const settled = t.mock.fn(noop)
  const node = () => ({})
  const app = createRenderer<object, object>({
    createElement: node, createComment: node, createText: node, parentNode: () => null, nextSibling: () => null,
    insert: noop, remove: noop, patchProp: noop, setText: noop, setElementText: noop,
  }).createApp({ setup() {
    reader = useEpubReader({ file, preferences, host: shallowRef({ clientWidth: 800, clientHeight: 600,
      getBoundingClientRect: node } as HTMLElement), readerTheme: ref('paper'), doublePage,
      onActivity: noop, onKeydown: noop, onWheel: noop, onDismissPanels: noop, onAnnotationOpen: noop, onLayoutSettled: settled,
      canCountChars: options?.canCountChars, onReadChars: options?.onReadChars })
    return () => null
  } })
  app.mount({})
  unmount = () => app.unmount()
  await new Promise<void>((resolve, reject) => watch(reader.loading, loading => {
    if (!loading) reader.error.value ? reject(Error(reader.error.value)) : resolve()
  }))
  assert.equal(reader.ready.value, true)
  writes.length = 0
  displays.length = 0
  t.mock.timers.enable({ apis: ['setTimeout'] })
  return {
    reader, rendition, preferences, doublePage, file, displays, writes, cfi, settled,
    emitRelocated: (p: number) => { page = p; relocate(location()) },
    scrollTo: (top: number) => {
      if (!container) return
      container.scrollTop = top
      scrollListeners.get('scroll')?.()
    },
  }
}

test('跳章未落定时合并字体、字号和阅读模式，落定后只按目标页排版', async t => {
  const { reader, rendition, preferences, displays, writes, cfi } = await mountReader(t)
  const blocked = deferred()
  const display = rendition.display.bind(rendition)
  t.mock.method(rendition, 'display', async (target: string) => {
    if (target === 'chapter.xhtml#second') await blocked.promise
    await display(target)
  })
  const navigation = reader.navigate('chapter.xhtml#second')
  await nextTurn()
  preferences.value.font = 'sans'
  preferences.value.fontSize = 25
  preferences.value.flow = 'scrolled-doc'
  await nextTick()
  t.mock.timers.tick(1000)
  await nextTurn()
  assert.deepEqual(displays, [])
  assert.equal(writes.length, 0)
  assert.equal(rendition.settings.flow, 'paginated')
  blocked.resolve()
  assert.equal(await navigation, true)
  t.mock.timers.tick(60)
  await nextTurn()
  assert.equal(rendition.settings.flow, 'scrolled-doc')
  assert.deepEqual(displays, ['chapter.xhtml#second', cfi(2)])
  assert.ok(rendition.themes.override.mock.calls.some(call => (call.arguments as unknown[]).includes('25px')))
  assert.deepEqual([...new Set(writes.map(([, value]) => value))], [cfi(2)])
  assert.equal(reader.reflowing.value, false)
})

test('跳章中断已开始的重排，旧重排迟到的失败不能结束新排版或改写断点', async t => {
  const { reader, rendition, displays, writes, cfi, settled } = await mountReader(t)
  const blocked = deferred()
  const report = t.mock.method(rendition, 'reportLocation', () => blocked.promise)
  reader.scheduleLayout()
  t.mock.timers.tick(60)
  await nextTurn()
  assert.equal(report.mock.callCount(), 1)
  assert.equal(await reader.navigate('chapter.xhtml#second'), true)
  writes.length = 0
  const before = settled.mock.callCount()
  blocked.reject(Error('stale layout'))
  await nextTurn()
  assert.equal(reader.error.value, '')
  assert.equal(reader.reflowing.value, true)
  assert.equal(settled.mock.callCount(), before)
  assert.equal(writes.length, 0)
  report.mock.restore()
  t.mock.timers.tick(60)
  await nextTurn()
  assert.equal(displays.at(-1), cfi(2))
  assert.equal(writes.at(-1)?.[1], cfi(2))
  assert.equal(settled.mock.callCount(), before + 1)
})

test('旧字体加载晚于跳章和新字体完成时，不回退字体、不再写入旧位置', async t => {
  const { reader, rendition, preferences, writes } = await mountReader(t)
  const blocked = deferred()
  const load = t.mock.fn(() => blocked.promise)
  stubGlobal(t, 'FontFace', class { load = load })
  preferences.value.font = 'song'
  await nextTick()
  t.mock.timers.tick(60)
  await nextTurn()
  assert.equal(load.mock.callCount(), 1)
  assert.equal(await reader.navigate('chapter.xhtml#second'), true)
  preferences.value.font = 'sans'
  await nextTick()
  t.mock.timers.tick(60)
  await nextTurn()
  const overrides = rendition.themes.override.mock.callCount()
  writes.length = 0
  blocked.reject(Error('font unavailable'))
  await nextTurn()
  assert.equal(preferences.value.font, 'sans')
  assert.equal(rendition.themes.override.mock.callCount(), overrides)
  assert.equal(writes.length, 0)
  assert.equal(reader.reflowing.value, false)
})

test('旧跳章成功返回时，不再查询旧片段、写入断点或抢占新章节的排版', async t => {
  const { reader, rendition, preferences, writes, cfi } = await mountReader(t)
  const blocked = deferred()
  const display = rendition.display.bind(rendition)
  t.mock.method(rendition, 'display', (target: string) => target.endsWith('#old') ? blocked.promise : display(target))
  const stale = reader.navigate('chapter.xhtml#old')
  await nextTurn()
  assert.equal(await reader.navigate('chapter.xhtml#second'), true)
  preferences.value.flow = 'scrolled-doc'
  await nextTick()
  const contents = t.mock.method(rendition, 'getContents')
  writes.length = 0
  blocked.resolve()
  assert.equal(await stale, false)
  assert.equal(contents.mock.callCount(), 0)
  assert.equal(writes.length, 0)
  assert.equal(reader.reflowing.value, true)
  t.mock.timers.tick(60)
  await nextTurn()
  assert.equal(rendition.settings.flow, 'scrolled-doc')
  assert.equal(writes.at(-1)?.[1], cfi(2))
})

test('翻页和重复跳章只允许最新操作收尾，关书后的迟到回调不能写位置或报错', async t => {
  const { reader, rendition, writes, cfi, file } = await mountReader(t)
  const pageTurn = deferred()
  t.mock.method(rendition, 'next', () => pageTurn.promise)
  const turning = reader.turn('next')
  await nextTurn()
  const first = deferred()
  const display = rendition.display.bind(rendition)
  t.mock.method(rendition, 'display', (target: string) => target === 'first' ? first.promise : display(target))
  const stale = reader.navigate('first')
  await nextTurn()
  assert.equal(await reader.navigate('chapter.xhtml#second'), true)
  first.reject(Error('old chapter'))
  assert.equal(await stale, false)
  assert.equal(reader.error.value, '')
  assert.deepEqual(writes, [['shelf-position-test', cfi(2)]])
  file.value = null
  await nextTick()
  await rendition.reportLocation()
  pageTurn.reject(Error('closed book'))
  await turning
  assert.equal(reader.error.value, '')
  assert.equal(reader.position.value, '')
  assert.equal(reader.turning.value, false)
  assert.equal(await reader.navigate('chapter.xhtml'), false)
  assert.equal(writes.length, 1)
})

test('flattenEpubToc and resolveActiveChapterHref match fragments and split-section chapters', () => {
  const flat = flattenEpubToc([
    {
      id: 'c1',
      href: 'ch1.xhtml',
      label: '第一章',
      subitems: [
        { id: 'c1-1', href: 'ch1.xhtml#s1', label: '第一节' },
        { id: 'c1-2', href: 'ch1.xhtml#s2', label: '第二节' },
      ],
    },
    { id: 'c2', href: 'ch2.xhtml', label: '第二章' },
  ])
  assert.deepEqual(flat.map(item => [item.href, item.depth]), [
    ['ch1.xhtml', 0],
    ['ch1.xhtml#s1', 1],
    ['ch1.xhtml#s2', 1],
    ['ch2.xhtml', 0],
  ])
  const spineIndex = new Map([
    ['ch1.xhtml', 0],
    ['ch1-part2.xhtml', 1],
    ['ch2.xhtml', 2],
  ])
  const getIndex = (href: string) => spineIndex.get(href.split('#')[0])
  assert.equal(
    resolveActiveChapterHref(flat, 'ch1.xhtml', getIndex, fragment => fragment === 's1'),
    'ch1.xhtml#s1',
  )
  assert.equal(
    resolveActiveChapterHref(flat, 'ch1-part2.xhtml', getIndex),
    'ch1.xhtml#s2',
  )
})

test('EPUB 字体字重与样式构建区分可变字体与静态字体', () => {
  assert.deepEqual(readerTypographyWeight('serif', 300), {
    weight: 300,
    stroke: '0',
    boldWeight: 500,
    boldStroke: '0',
  })
  assert.deepEqual(readerTypographyWeight('wenkai', 500), {
    weight: 400,
    stroke: '.12px',
    boldWeight: 400,
    boldStroke: '.12px',
  })
  const withFace = buildEpubTypographyStyles({
    font: 'serif',
    fontSize: 20,
    lineHeight: 1.8,
    fontWeight: 400,
    indent: true,
    face: { family: 'ShelfReaderSerif', source: 'url("blob:font") format("woff2")', weight: '100 900' },
  })
  assert.ok('@font-face' in withFace)
  const systemOnly = buildEpubTypographyStyles({
    font: 'systemSerif',
    fontSize: 20,
    lineHeight: 1.8,
    fontWeight: 400,
    indent: false,
  })
  assert.equal('@font-face' in systemOnly, false)
  assert.ok('body.night' in buildEpubThemeStyles('night'))

  const scrolled = buildEpubTypographyStyles({
    font: 'serif',
    fontSize: 20,
    lineHeight: 1.8,
    fontWeight: 400,
    indent: true,
    flow: 'scrolled-doc',
    margin: 48,
  })
  assert.equal(scrolled.body['overflow-x'], 'hidden !important')
  assert.equal(scrolled.body['padding-left'], '48px !important')
  assert.equal(scrolled['p.reader-paragraph']['margin-left'], '0 !important')
  assert.equal(scrolled['p.reader-paragraph']['margin-right'], '0 !important')
  assert.equal(scrolled['p.reader-paragraph']['margin-bottom'], '.7em !important')
  assert.equal(scrolled['p.reader-aligned-paragraph']['margin-bottom'], '.75em !important')
  assert.equal(scrolled[':root body :is(aside[type="footnote"], aside[epub\\:type~="footnote"], aside[role="doc-footnote"], aside.duokan-footnote-content)'].display, 'none !important')
  assert.equal(withFace.body['touch-action'], 'pan-y pinch-zoom')
  assert.equal(scrolled[':root body img']['-webkit-user-drag'], 'none')
  const serialized = serializeEpubCssRules(scrolled)
  assert.ok(serialized.includes('padding-left:48px !important'))
  assert.ok(serialized.includes('-webkit-user-drag:none'))
  assert.equal(readerFontFamily('systemSerif').includes('Georgia'), false)
  assert.equal(readerFontFamily('serif').startsWith('"ShelfReaderSerif"'), true)
  assert.equal(readerFontFamily('wenkai').startsWith('"ShelfReaderWenKai"'), true)
  const headingKey = Object.keys(systemOnly).find(key => key.includes('h1, h2, h3'))
  assert.ok(headingKey)
  assert.equal(systemOnly[headingKey]['font-variant-numeric'], 'lining-nums proportional-nums !important')
})

test('书内相对链接、锚点、外链与无效链接按当前章节路径正确解析', () => {
  const spine = new Set(['Text/toc.xhtml', 'Text/ch1.xhtml', 'Text/第一章.xhtml'])
  const hasSection = (href: string) => spine.has(href)
  assert.deepEqual(
    resolveEpubLinkTarget('ch1.xhtml#sigil_toc_id_1', 'Text/toc.xhtml', 'OEBPS', hasSection),
    { kind: 'internal', target: 'Text/ch1.xhtml#sigil_toc_id_1' },
  )
  assert.deepEqual(
    resolveEpubLinkTarget('../Text/%E7%AC%AC%E4%B8%80%E7%AB%A0.xhtml#%E8%8A%821', 'Text/toc.xhtml', 'OEBPS', hasSection),
    { kind: 'internal', target: 'Text/第一章.xhtml#节1' },
  )
  assert.deepEqual(
    resolveEpubLinkTarget('/OEBPS/Text/ch1.xhtml', 'Text/toc.xhtml', 'OEBPS', hasSection),
    { kind: 'internal', target: 'Text/ch1.xhtml' },
  )
  assert.deepEqual(
    resolveEpubLinkTarget('#part2', 'Text/ch1.xhtml', 'OEBPS', hasSection),
    { kind: 'internal', target: 'Text/ch1.xhtml#part2' },
  )
  assert.deepEqual(
    resolveEpubLinkTarget('https://example.com/ref', 'Text/ch1.xhtml', 'OEBPS', hasSection),
    { kind: 'external', href: 'https://example.com/ref' },
  )
  assert.deepEqual(resolveEpubLinkTarget('missing.xhtml', 'Text/toc.xhtml', 'OEBPS', hasSection), { kind: 'invalid' })
  assert.deepEqual(resolveEpubLinkTarget('#', 'Text/toc.xhtml', 'OEBPS', hasSection), { kind: 'invalid' })
  assert.deepEqual(resolveEpubLinkTarget('javascript:alert(1)', 'Text/toc.xhtml', 'OEBPS', hasSection), { kind: 'invalid' })
})

test('分页模式下容器横向漂移校正回整页倍距，已对齐或贴尾时不干预', () => {
  const container = { clientWidth: 1304, scrollWidth: 18256 }
  assert.equal(alignEpubPaginatedScrollOffset(0, 1304, container), null)
  assert.equal(alignEpubPaginatedScrollOffset(2608, 1304, container), null)
  assert.equal(alignEpubPaginatedScrollOffset(16952, 1304, container), null)
  assert.equal(alignEpubPaginatedScrollOffset(10272, 1304, container), 10432)
  assert.equal(alignEpubPaginatedScrollOffset(1320, 1304, container), 1304)
})

test('分页模式仅允许当前双栏视口内的元素参与 Tab 焦点，切回滚屏后恢复原始 tabindex', () => {
  const makeLink = (rect: { left: number; right: number; top: number; bottom: number }, initialTabIndex?: string) => {
    const attrs = new Map<string, string>()
    if (initialTabIndex !== undefined) attrs.set('tabindex', initialTabIndex)
    const domRect = { ...rect, width: rect.right - rect.left, height: rect.bottom - rect.top }
    return {
      getAttribute: (name: string) => attrs.get(name) ?? null,
      setAttribute: (name: string, value: string) => { attrs.set(name, value) },
      removeAttribute: (name: string) => { attrs.delete(name) },
      getClientRects: () => [domRect],
      getBoundingClientRect: () => domRect,
    } as unknown as Element
  }

  const onScreen = makeLink({ left: 120, right: 160, top: 200, bottom: 224 })
  const offScreen = makeLink({ left: 10800, right: 10820, top: 300, bottom: 320 })
  const customFocusable = makeLink({ left: 400, right: 440, top: 100, bottom: 120 }, '0')
  const explicitHidden = makeLink({ left: 200, right: 240, top: 100, bottom: 120 }, '-1')

  let frameLeft = 0
  const host = { getBoundingClientRect: () => ({ left: 0, right: 1304, top: 0, bottom: 780, width: 1304, height: 780 }) } as HTMLElement
  const contents = {
    document: { querySelectorAll: () => [onScreen, offScreen, customFocusable, explicitHidden] },
    window: { frameElement: { getBoundingClientRect: () => ({ left: frameLeft, top: 0, width: 18256, height: 780 }) } },
  } as never

  syncEpubVisibleFocusables(host, [contents], true)
  assert.equal(onScreen.getAttribute('tabindex'), null)
  assert.equal(offScreen.getAttribute('tabindex'), '-1')
  assert.equal(customFocusable.getAttribute('tabindex'), '0')
  assert.equal(explicitHidden.getAttribute('tabindex'), '-1')

  // 翻页到包含 offScreen 的那一对页面后，原屏外链接恢复聚焦，原屏内链接移出 Tab 序
  frameLeft = -10432
  syncEpubVisibleFocusables(host, [contents], true)
  assert.equal(onScreen.getAttribute('tabindex'), '-1')
  assert.equal(offScreen.getAttribute('tabindex'), null)
  assert.equal(customFocusable.getAttribute('tabindex'), '-1')
  assert.equal(explicitHidden.getAttribute('tabindex'), '-1')

  // 切回滚屏模式后，全部恢复原始 tabindex
  syncEpubVisibleFocusables(host, [contents], false)
  assert.equal(onScreen.getAttribute('tabindex'), null)
  assert.equal(offScreen.getAttribute('tabindex'), null)
  assert.equal(customFocusable.getAttribute('tabindex'), '0')
  assert.equal(explicitHidden.getAttribute('tabindex'), '-1')
})

test('单条无效目录的 EPUB 按 spine 补全可用章节目录，多条目录保持原样', () => {
  const single = [{ id: 'start', href: 'titlepage.xhtml', label: 'Start' }]
  const fallback = ensureUsableEpubToc(single, ['titlepage.xhtml', 'part1.xhtml', 'part2.xhtml'])
  assert.deepEqual(fallback.map(item => [item.label, item.href]), [
    ['封面', 'titlepage.xhtml'],
    ['第 1 部分', 'part1.xhtml'],
    ['第 2 部分', 'part2.xhtml'],
  ])
  const normal = [
    { id: 'c1', href: 'ch1.xhtml', label: '第一章' },
    { id: 'c2', href: 'ch2.xhtml', label: '第二章' },
  ]
  assert.equal(ensureUsableEpubToc(normal, ['ch1.xhtml', 'ch2.xhtml']), normal)
})

test('滚动模式独立按章节索引计算首末边界、切章并按真实滚动比例更新进度', async t => {
  const zip = new JSZip()
  zip.file('mimetype', 'application/epub+zip')
  zip.file('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
  zip.file('OEBPS/content.opf', '<?xml version="1.0"?><package version="2.0" unique-identifier="id" xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">multi-ch</dc:identifier><dc:title>Multi Chapter</dc:title><dc:language>zh</dc:language></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest><spine toc="ncx"><itemref idref="c1"/><itemref idref="c2"/></spine></package>')
  zip.file('OEBPS/c1.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>第一章</p></body></html>')
  zip.file('OEBPS/c2.xhtml', '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>第二章</p></body></html>')
  zip.file('OEBPS/toc.ncx', '<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="multi-ch"/></head><docTitle><text>Multi Chapter</text></docTitle><navMap><navPoint id="c1" playOrder="1"><navLabel><text>一</text></navLabel><content src="c1.xhtml"/></navPoint><navPoint id="c2" playOrder="2"><navLabel><text>二</text></navLabel><content src="c2.xhtml"/></navPoint></navMap></ncx>')
  const blob = new Blob([await zip.generateAsync({ type: 'arraybuffer' })], { type: 'application/epub+zip' })

  let unmount: (() => void) | undefined
  t.after(() => unmount?.())
  stubGlobal(t, 'window', { URL, decodeURIComponent })
  stubGlobal(t, 'requestAnimationFrame', setImmediate)
  stubGlobal(t, 'cancelAnimationFrame', clearImmediate)
  stubGlobal(t, 'matchMedia', () => ({ matches: true }))
  stubGlobal(t, 'localStorage', { getItem: () => null, setItem: () => {} })
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (specifier.endsWith('.woff2?url')) return { shortCircuit: true, url: 'data:text/javascript,export default "font.woff2"' }
    if (specifier === 'epubjs') {
      const entry = next(specifier, context).url
      return { shortCircuit: true, url: `data:text/javascript,import lib from '${entry}';export default lib.default` }
    }
    return next(specifier, context)
  } })
  t.after(() => hooks.deregister())
  const { useEpubReader } = await import('../src/composables/useEpubReader.ts')
  const noop = () => {}
  const listeners = new Map<string, () => void>()
  const container = {
    scrollTop: 0,
    scrollHeight: 1600,
    clientHeight: 600,
    addEventListener: (name: string, fn: () => void) => { listeners.set(name, fn) },
    removeEventListener: (name: string) => { listeners.delete(name) },
  }
  let chapterIdx = 0
  const location = () => {
    const point = { cfi: `epubcfi(/6/${(chapterIdx + 1) * 2}!/4/2:0)`, index: chapterIdx, displayed: { page: 1, total: 1 } }
    // Simulate epub.js scrolled-doc falsely reporting atEnd=true on chapter 0
    return { start: point, end: point, atStart: true, atEnd: true }
  }
  let relocate = (_loc: ReturnType<typeof location>) => {}
  const displays: string[] = []
  let opened: Promise<unknown>
  const rect = (top: number, bottom: number) => ({ left: 0, right: 390, top, bottom, width: 390, height: bottom - top })
  const textNodes = [
    { data: '首段文字', cfi: 'epubcfi(/6/2!/4/2:0)', parentElement: { closest: () => null, getBoundingClientRect: () => rect(40, 100) }, box: rect(40, 100) },
    { data: '中段文字', cfi: 'epubcfi(/6/2!/4/6:0)', parentElement: { closest: () => null, getBoundingClientRect: () => rect(650, 710) }, box: rect(650, 710) },
  ]
  const scrolledContents = [{
    cfiBase: '/6/2',
    window: {
      frameElement: {
        isConnected: true,
        getBoundingClientRect: () => rect(-container.scrollTop, 1600 - container.scrollTop),
      },
    },
    document: {
      body: {},
      head: { appendChild: noop },
      getElementById: () => null,
      createElement: () => ({ dataset: {}, style: {}, setAttribute: noop }),
      querySelectorAll: () => [],
      createTreeWalker: () => {
        let i = 0
        return { nextNode: () => textNodes[i++] ?? null }
      },
      createRange: () => {
        let currentNode = textNodes[0]
        return {
          selectNodeContents(node: typeof textNodes[number]) { currentNode = node },
          setStart(node: typeof textNodes[number]) { currentNode = node },
          setEnd() {},
          collapse() {},
          getBoundingClientRect: () => currentNode.box,
          getClientRects: () => [currentNode.box],
          get cfi() { return currentNode.cfi },
        }
      },
    },
    cfiFromRange: (r: { cfi: string }) => r.cfi,
  }]
  stubGlobal(t, 'NodeFilter', { SHOW_TEXT: 4 })
  const rendition = {
    settings: { flow: 'scrolled-doc', spread: 'none' },
    manager: { container, writingMode: 'horizontal-tb', settings: { direction: 'ltr', axis: 'vertical', gap: 0 }, views: [] },
    hooks: { content: { register: noop } },
    themes: { register: noop, select: noop, override: noop },
    on: (_event: string, listener: typeof relocate) => { relocate = listener },
    q: { enqueue: async (action: () => void) => action() },
    getContents: () => scrolledContents,
    currentLocation: location,
    display: async (target = '') => {
      await opened
      displays.push(target)
      if (target.includes('c2.xhtml')) chapterIdx = 1
      else if (target.includes('c1.xhtml')) chapterIdx = 0
      relocate(location())
    },
    next: async () => {},
    prev: async () => {},
    flow(value: string) { this.settings.flow = value },
    reportLocation: async () => { relocate(location()) },
    destroy: noop,
  }
  t.mock.method(require('epubjs').Book.prototype, 'renderTo', function (this: { opened: Promise<unknown> }) {
    opened = this.opened
    return rendition
  })
  const file = shallowRef<PrivateBook | null>({ id: 'multi', filename: 'multi.epub', format: 'epub', blob, size: 1, addedAt: '', entryId: null, trashed: false })
  const preferences = ref({ ...defaultReaderPreferences(390, true), flow: 'scrolled-doc' as const })
  let reader!: ReturnType<typeof useEpubReader>
  const node = () => ({})
  const app = createRenderer<object, object>({
    createElement: node, createComment: node, createText: node, parentNode: () => null, nextSibling: () => null,
    insert: noop, remove: noop, patchProp: noop, setText: noop, setElementText: noop,
  }).createApp({ setup() {
    reader = useEpubReader({ file, preferences, host: shallowRef({ clientWidth: 390, clientHeight: 600, getBoundingClientRect: () => rect(0, 600) } as HTMLElement),
      readerTheme: ref('paper'), doublePage: ref(false),
      onActivity: noop, onKeydown: noop, onWheel: noop, onDismissPanels: noop, onAnnotationOpen: noop, onLayoutSettled: noop })
    return () => null
  } })
  app.mount({})
  unmount = () => app.unmount()
  await new Promise<void>((resolve, reject) => watch(reader.loading, loading => {
    if (!loading) reader.error.value ? reject(Error(reader.error.value)) : resolve()
  }))

  // Chapter 0: real scroll progress starts at 0%, NOT stuck at 100%, and atEnd is false despite epub.js bug!
  assert.equal(reader.atStart.value, true)
  assert.equal(reader.atEnd.value, false)
  assert.equal(reader.chapterProgress.value, 0)
  assert.equal(reader.position.value, '1 / 2')

  container.scrollTop = 500
  listeners.get('scroll')?.()
  assert.equal(reader.chapterProgress.value, 0.5)

  // Clicking next arrow in scrolled-doc switches cleanly to c2.xhtml and resets scrollTop to 0
  await reader.turn('next')
  assert.equal(displays.at(-1), 'c2.xhtml')
  assert.equal(container.scrollTop, 0)
  assert.equal(reader.atStart.value, false)
  assert.equal(reader.atEnd.value, true)
  assert.equal(reader.position.value, '2 / 2')

  // Clicking prev arrow switches back to c1.xhtml
  await reader.turn('prev')
  assert.equal(displays.at(-1), 'c1.xhtml')
  assert.equal(reader.atStart.value, true)
  assert.equal(reader.atEnd.value, false)

  // First user scroll without epub.js relocated must flush the exact scrolled paragraph CFI, not the stale chapter start
  const storedPositions: string[] = []
  stubGlobal(t, 'localStorage', { getItem: () => null, setItem: (_k: string, v: string) => storedPositions.push(v) })
  container.scrollTop = 620
  listeners.get('scroll')?.()
  reader.flushPosition()
  assert.equal(storedPositions.at(-1), 'epubcfi(/6/2!/4/6:0)')
})

test('短章节逐页翻阅正确累计字数，暂停翻页与主动跳章不误计字数', async t => {
  let counting = true
  const readDeltas: number[] = []
  const { reader } = await mountReader(t, {
    totalPages: 3,
    sectionText: '测'.repeat(1200),
    canCountChars: () => counting,
    onReadChars: chars => readDeltas.push(chars),
  })

  // 1200 字共 3 页：第 1 -> 2 页累计 400 字（不再因 > 25% 误判为跳读归零）
  await reader.turn('next')
  assert.deepEqual(readDeltas, [400])

  // 暂停计时期间翻到第 3 页：不计字数，但水位推进到第 3 页
  counting = false
  await reader.turn('next')
  assert.deepEqual(readDeltas, [400])

  // 恢复计时后翻回第 2 页再翻到第 3 页：不把暂停期间翻过的页补记进来
  counting = true
  await reader.turn('prev')
  await reader.turn('next')
  assert.deepEqual(readDeltas, [400])

  // 主动目录跳转同样不计字数
  await reader.navigate('chapter.xhtml#second')
  assert.deepEqual(readDeltas, [400])
})

test('滚屏阅读在不同滚距下保持一致字数累计，回滚、暂停与大跨度拖动不产生虚假字数', async t => {
  for (const step of [100, 40, 20]) {
    await t.test(`step=${step}px`, async st => {
      let total = 0
      const { scrollTo } = await mountReader(st, {
        sectionText: '字'.repeat(10_000),
        scrolled: { scrollHeight: 10_600, clientHeight: 600 },
        canCountChars: () => true,
        onReadChars: chars => { total += chars },
      })
      for (let top = step; top <= 10_000; top += step) scrollTo(top)
      assert.equal(total, 10_000)
    })
  }

  await t.test('回滚不重复累计、暂停恢复不补算、大跨度拖动不计字数', async st => {
    let counting = true
    let total = 0
    const { scrollTo } = await mountReader(st, {
      sectionText: '字'.repeat(10_000),
      scrolled: { scrollHeight: 10_600, clientHeight: 600 },
      canCountChars: () => counting,
      onReadChars: chars => { total += chars },
    })
    for (let top = 40; top <= 2000; top += 40) scrollTo(top)
    assert.equal(total, 2000)

    for (let top = 1960; top >= 1000; top -= 40) scrollTo(top)
    for (let top = 1040; top <= 2000; top += 40) scrollTo(top)
    assert.equal(total, 2000)

    counting = false
    for (let top = 2040; top <= 4000; top += 40) scrollTo(top)
    counting = true
    for (let top = 4040; top <= 4400; top += 40) scrollTo(top)
    assert.equal(total, 2400)

    scrollTo(9000)
    assert.equal(total, 2400)
    for (let top = 9020; top <= 10_000; top += 20) scrollTo(top)
    assert.equal(total, 3400)
  })
})

test('连续切换单双页时锁定原始阅读锚点，迟到的 relocated 不会把位置逐次往回拖漂', async t => {
  const { reader, doublePage, displays, writes, cfi, emitRelocated } = await mountReader(t)
  // 翻到第 5 页建立真实锚点
  for (let i = 0; i < 4; i++) await reader.turn('next')
  assert.equal(writes.at(-1)?.[1], cfi(5))
  displays.length = 0
  writes.length = 0

  // 切双页，再模拟 epub.js 迟到 relocated 报出一个更靠前的页首 CFI（page 3）
  doublePage.value = true
  await nextTick()
  t.mock.timers.tick(60)
  await nextTurn()
  assert.equal(displays.at(-1), cfi(5))
  assert.equal(writes.at(-1)?.[1], cfi(5))
  emitRelocated(3)

  // 再切回单页：仍应精确锚回 cfi(5)，不能被迟到 relocated 拖成 cfi(3)
  doublePage.value = false
  await nextTick()
  t.mock.timers.tick(60)
  await nextTurn()
  assert.equal(displays.at(-1), cfi(5))
  assert.equal(writes.at(-1)?.[1], cfi(5))

  // 用户真正翻页后解锁锚点，新位置生效
  await reader.turn('next')
  assert.equal(writes.at(-1)?.[1], cfi(6))
})

test('章节没有 head 时也在首个书内标记前注入 script-src none CSP，并保留已替换资源', () => {
  const section = { output: '<html><body><img src="blob:cover"></body></html>' }
  prependEpubPolicy('original', section)
  assert.match(section.output, /^<!doctype html><meta http-equiv="Content-Security-Policy" content="[^"]*script-src 'none'[^"]*"><html>/)
  assert.ok(section.output.includes('blob:cover'))
})

test('滚动切章跳过非线性附录，滚动进度正确处理回弹与一屏短章', () => {
  const spine = [{ href: 'a' }, { href: 'notes', linear: false }, { href: 'b' }]
  assert.equal(scrollChapter(spine, 0).prev, undefined)
  assert.equal(scrollChapter(spine, 0).next, 'b')
  assert.equal(scrollChapter(spine, 2).prev, 'a')
  assert.equal(scrollChapter(spine, 2).next, undefined)
  assert.equal(scrollChapter(spine, 1).prev, 'a')
  assert.equal(scrollChapter(spine, 1).next, 'b')
  const container = { scrollHeight: 1500, clientHeight: 500, scrollTop: 0 }
  assert.deepEqual([-5, 0, 380, 1005].map(scrollTop => scrollProgress({ ...container, scrollTop })), [0, 0, .38, 1])
  assert.equal(scrollProgress({ ...container, scrollHeight: 350 }), 1)
})

test('分页 iframe 已横移一栏时，按主视口坐标识别滑动和点击区', () => {
  const frame = { left: -380, top: 60 }
  const point = { clientX: 690, clientY: 20, screenX: 12, screenY: 400 }
  const start = viewportTouchPoint(point, frame)
  const end = viewportTouchPoint({ ...point, clientX: 560 }, frame)
  assert.deepEqual(start, { x: 310, y: 80 })
  assert.deepEqual(viewportTouchPoint(point), { x: 690, y: 20 })
  const action = (x: number, to = x) => classifyReaderTouch({
    startX: x, startY: start.y, endX: to, endY: end.y, tapX: to,
    durationMs: 100, viewportWidth: 390, flow: 'paginated',
  })
  assert.equal(action(start.x, end.x), 'next')
  assert.deepEqual([action(90), action(195), action(start.x)], ['prev', 'toggle-chrome', 'next'])
})

test('EPUB 渲染无论任何浏览器 UA 都严格禁用 allowScriptedContent', async t => {
  let unmount: (() => void) | undefined
  t.after(() => unmount?.())
  stubGlobal(t, 'window', { URL, decodeURIComponent })
  stubGlobal(t, 'navigator', { userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' })
  stubGlobal(t, 'requestAnimationFrame', setImmediate)
  stubGlobal(t, 'cancelAnimationFrame', clearImmediate)
  stubGlobal(t, 'matchMedia', () => ({ matches: true }))
  stubGlobal(t, 'localStorage', { getItem: () => null, setItem: () => {} })
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (specifier.endsWith('.woff2?url')) return { shortCircuit: true, url: 'data:text/javascript,export default "font.woff2"' }
    if (specifier === 'epubjs') {
      const entry = next(specifier, context).url
      return { shortCircuit: true, url: `data:text/javascript,import lib from '${entry}';export default lib.default` }
    }
    return next(specifier, context)
  } })
  t.after(() => hooks.deregister())
  const { useEpubReader } = await import('../src/composables/useEpubReader.ts')
  let capturedOptions: Record<string, unknown> | undefined
  const noop = () => {}
  const rendition = {
    settings: { flow: 'paginated', spread: 'none' },
    hooks: { content: { register: noop } },
    themes: { register: noop, select: noop, override: noop },
    on: noop,
    q: { enqueue: async (fn: () => void) => fn() },
    getContents: () => [],
    currentLocation: () => undefined,
    display: async () => {},
    reportLocation: async () => {},
    destroy: noop,
  }
  t.mock.method(require('epubjs').Book.prototype, 'renderTo', (_host: unknown, options: Record<string, unknown>) => {
    capturedOptions = options
    return rendition
  })
  const file = shallowRef<PrivateBook | null>({ id: 'sec', filename: 'sec.epub', format: 'epub', blob: await createEpubFixture(), size: 1, addedAt: '', entryId: null, trashed: false })
  let reader!: ReturnType<typeof useEpubReader>
  const node = () => ({})
  const app = createRenderer<object, object>({
    createElement: node, createComment: node, createText: node, parentNode: () => null, nextSibling: () => null,
    insert: noop, remove: noop, patchProp: noop, setText: noop, setElementText: noop,
  }).createApp({ setup() {
    reader = useEpubReader({
      file, preferences: ref(defaultReaderPreferences(834, true)),
      host: shallowRef({ clientWidth: 834, clientHeight: 1194, getBoundingClientRect: node } as HTMLElement),
      readerTheme: ref('paper'), doublePage: ref(true),
      onActivity: noop, onKeydown: noop, onWheel: noop, onDismissPanels: noop, onAnnotationOpen: noop, onLayoutSettled: noop,
    })
    return () => null
  } })
  app.mount({})
  unmount = () => app.unmount()
  await new Promise<void>(resolve => watch(reader.loading, loading => { if (!loading) resolve() }))
  assert.equal(capturedOptions?.allowScriptedContent, false)
})
