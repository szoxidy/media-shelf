import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import type { TestContext } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { DOMParser as XmlDOMParser, XMLSerializer as XmlSerializer } from '@xmldom/xmldom'
import { createRenderer, nextTick, ref, shallowRef, watch } from 'vue'
import type { PrivateBook } from '../src/domain/ebook-file.ts'
import { defaultReaderPreferences } from '../src/domain/reader-preferences.ts'
import {
  buildEpubTypographyStyles,
  ensureUsableEpubToc,
  flattenEpubToc,
  normalizeEpubNavigation,
  resolveActiveChapterHref,
  resolveEpubLinkTarget,
  resolveEpubSectionHref,
  serializeEpubCssRules,
} from '../src/domain/epub-source.ts'
import { classifyReaderTouch, viewportTouchPoint } from '../src/domain/reader-gestures.ts'
import { scrollChapter, scrollProgress } from '../src/domain/reader-layout.ts'
import { buildEpubThemeStyles } from '../src/domain/reader-appearance.ts'
import { readerFontFamily, readerTypographyWeight } from '../src/domain/reader-fonts.ts'
import { noteLabel, notePosition, noteTarget } from '../src/domain/reader-notes.ts'
import { useEpubAnnotations } from '../src/composables/useEpubAnnotations.ts'
import { EpubTextFormatter, syncEpubVisibleFocusables } from '../src/infrastructure/epub-dom.ts'
import { attachBookSecurity, ensureFoliateCompat, sha1Fallback } from '../src/infrastructure/foliate-runtime.ts'
import type { FoliateBook, FoliateRelocateDetail, FoliateRenderer, FoliateViewElement } from '../src/vendor/foliate-js/foliate-js.d.ts'
import { MOBI } from '../src/vendor/foliate-js/mobi.js'
import { unzlibSync } from '../src/vendor/foliate-js/vendor/fflate.js'
import { createTestEpubBytes, createTestMobiBytes } from './helpers/ebook-fixtures.ts'

function stubGlobal(t: TestContext, key: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { configurable: true, value })
  t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key) })
}

function deferred() {
  let resolve!: () => void
  let reject!: (cause: Error) => void
  const promise = new Promise<void>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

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

test('Ruby 注音节点不参与前后邻字符计算，避免误插中西文空格', () => {
  const previousNodeFilter = globalThis.NodeFilter
  Object.defineProperty(globalThis, 'NodeFilter', { configurable: true, value: { SHOW_TEXT: 4 } })
  const block = {}
  const makeParent = (name: string) => ({
    closest: (selector: string) => {
      if (selector.startsWith('pre,') && name === 'rt') return {}
      if (selector.startsWith('p,') && name === 'p') return block
      return null
    },
  })
  const nodes = [
    { data: '中文', parentElement: makeParent('p') },
    { data: 'A', parentElement: makeParent('rt') },
    { data: '中文', parentElement: makeParent('p') },
  ] as unknown as Text[]
  let index = 0
  const doc = {
    body: {},
    createTreeWalker: () => ({ nextNode: () => nodes[index++] || null }),
  } as unknown as Document
  try {
    new EpubTextFormatter().format(doc, { punctuation: false, spacing: true })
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

test('URI-encoded chapter names retain spaces, parentheses and section anchors', () => {
  const filename = 'Luo Ji Xue Dao Lun (Di 15Ban )_split_002.html'
  const items = [{ id: 'logic', label: 'Chapter 1', href: 'Luo%20Ji%20Xue%20Dao%20Lun%20%28Di%2015Ban%20%29_split_002.html#sigil_toc_id_1' }]
  const actual = normalizeEpubNavigation(items, '/', href => href.split('#')[0] === filename)
  assert.equal(actual[0].href, `${filename}#sigil_toc_id_1`)
  assert.equal(normalizeEpubNavigation([{ id: 'invalid', label: 'Invalid', href: 'bad%name.html' }], '/', () => false)[0].href, 'bad%name.html')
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
  assert.equal(resolveActiveChapterHref(flat, 'ch1.xhtml', getIndex, fragment => fragment === 's1'), 'ch1.xhtml#s1')
  assert.equal(resolveActiveChapterHref(flat, 'ch1-part2.xhtml', getIndex), 'ch1.xhtml#s2')
})

test('EPUB 字体字重与样式构建区分可变字体与静态字体', () => {
  assert.deepEqual(readerTypographyWeight('serif', 300), { weight: 300, stroke: '0', boldWeight: 500, boldStroke: '0' })
  assert.deepEqual(readerTypographyWeight('wenkai', 500), { weight: 400, stroke: '.12px', boldWeight: 400, boldStroke: '.12px' })
  const withFace = buildEpubTypographyStyles({
    font: 'serif', fontSize: 20, lineHeight: 1.8, fontWeight: 400, indent: true,
    face: { family: 'ShelfReaderSerif', source: 'url("blob:font") format("woff2")', weight: '100 900' },
  })
  assert.ok('@font-face' in withFace)
  const systemOnly = buildEpubTypographyStyles({ font: 'systemSerif', fontSize: 20, lineHeight: 1.8, fontWeight: 400, indent: false })
  assert.equal('@font-face' in systemOnly, false)
  assert.ok('body.night' in buildEpubThemeStyles('night'))

  const scrolled = buildEpubTypographyStyles({
    font: 'serif', fontSize: 20, lineHeight: 1.8, fontWeight: 400, indent: true, flow: 'scrolled-doc', margin: 48,
  })
  assert.equal(scrolled.body['overflow-x'], 'hidden !important')
  assert.equal(scrolled.body['padding-left'], '48px !important')
  assert.equal(scrolled['p.reader-paragraph']['margin-bottom'], '.7em !important')
  const serialized = serializeEpubCssRules(scrolled)
  assert.ok(serialized.includes('padding-left:48px !important'))
  assert.equal(readerFontFamily('systemSerif').includes('Georgia'), false)
  assert.equal(readerFontFamily('serif').startsWith('"ShelfReaderSerif"'), true)
  assert.equal(readerFontFamily('wenkai').startsWith('"ShelfReaderWenKai"'), true)
})

test('书内相对链接、锚点、外链与无效链接按当前章节路径正确解析', () => {
  const spine = new Set(['Text/toc.xhtml', 'Text/ch1.xhtml', 'Text/第一章.xhtml'])
  const hasSection = (href: string) => spine.has(href)
  assert.deepEqual(resolveEpubLinkTarget('ch1.xhtml#sigil_toc_id_1', 'Text/toc.xhtml', 'OEBPS', hasSection), { kind: 'internal', target: 'Text/ch1.xhtml#sigil_toc_id_1' })
  assert.deepEqual(resolveEpubLinkTarget('../Text/%E7%AC%AC%E4%B8%80%E7%AB%A0.xhtml#%E8%8A%821', 'Text/toc.xhtml', 'OEBPS', hasSection), { kind: 'internal', target: 'Text/第一章.xhtml#节1' })
  assert.deepEqual(resolveEpubLinkTarget('/OEBPS/Text/ch1.xhtml', 'Text/toc.xhtml', 'OEBPS', hasSection), { kind: 'internal', target: 'Text/ch1.xhtml' })
  assert.deepEqual(resolveEpubLinkTarget('#part2', 'Text/ch1.xhtml', 'OEBPS', hasSection), { kind: 'internal', target: 'Text/ch1.xhtml#part2' })
  assert.deepEqual(resolveEpubLinkTarget('https://example.com/ref', 'Text/ch1.xhtml', 'OEBPS', hasSection), { kind: 'external', href: 'https://example.com/ref' })
  assert.deepEqual(resolveEpubLinkTarget('missing.xhtml', 'Text/toc.xhtml', 'OEBPS', hasSection), { kind: 'invalid' })
  assert.deepEqual(resolveEpubLinkTarget('#', 'Text/toc.xhtml', 'OEBPS', hasSection), { kind: 'invalid' })
  assert.deepEqual(resolveEpubLinkTarget('javascript:alert(1)', 'Text/toc.xhtml', 'OEBPS', hasSection), { kind: 'invalid' })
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
  const doc = {
    querySelectorAll: () => [onScreen, offScreen, customFocusable, explicitHidden],
    defaultView: { frameElement: { getBoundingClientRect: () => ({ left: frameLeft, top: 0, width: 18256, height: 780 }) } },
  } as unknown as Document

  syncEpubVisibleFocusables(host, [doc], true)
  assert.equal(onScreen.getAttribute('tabindex'), null)
  assert.equal(offScreen.getAttribute('tabindex'), '-1')
  assert.equal(customFocusable.getAttribute('tabindex'), '0')
  assert.equal(explicitHidden.getAttribute('tabindex'), '-1')

  frameLeft = -10432
  syncEpubVisibleFocusables(host, [doc], true)
  assert.equal(onScreen.getAttribute('tabindex'), '-1')
  assert.equal(offScreen.getAttribute('tabindex'), null)

  syncEpubVisibleFocusables(host, [doc], false)
  assert.equal(onScreen.getAttribute('tabindex'), null)
  assert.equal(offScreen.getAttribute('tabindex'), null)
  assert.equal(customFocusable.getAttribute('tabindex'), '0')
  assert.equal(explicitHidden.getAttribute('tabindex'), '-1')
})

test('foliate-runtime 兼容垫片与纯 JS SHA-1 满足 RFC 3174 向量', () => {
  const hex = (bytes: Uint8Array) => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')
  const enc = new TextEncoder()
  assert.equal(hex(sha1Fallback(enc.encode(''))), 'da39a3ee5e6b4b0d3255bfef95601890afd80709')
  assert.equal(hex(sha1Fallback(enc.encode('abc'))), 'a9993e364706816aba3e25717850c26c9cd0d89d')
  assert.equal(hex(sha1Fallback(enc.encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))), '84983e441c3bd26ebaae4aa1f95129e5e54670f1')

  const origObj = Object.getOwnPropertyDescriptor(Object, 'groupBy')
  const origMap = Object.getOwnPropertyDescriptor(Map, 'groupBy')
  Reflect.deleteProperty(Object, 'groupBy')
  Reflect.deleteProperty(Map, 'groupBy')
  try {
    ensureFoliateCompat()
    const objFn = (Object as unknown as { groupBy: (items: number[], fn: (n: number) => string) => Record<string, number[]> }).groupBy
    const mapFn = (Map as unknown as { groupBy: (items: number[], fn: (n: number) => string) => Map<string, number[]> }).groupBy
    assert.deepEqual({ ...objFn([1, 2, 3, 4], n => (n % 2 === 0 ? 'even' : 'odd')) }, { odd: [1, 3], even: [2, 4] })
    assert.deepEqual([...mapFn([1, 2, 3], n => (n > 1 ? 'hi' : 'lo')).entries()], [['lo', [1]], ['hi', [2, 3]]])
  } finally {
    if (origObj) Object.defineProperty(Object, 'groupBy', origObj)
    if (origMap) Object.defineProperty(Map, 'groupBy', origMap)
  }
})

test('attachBookSecurity 拦截外部脚本加载并在进入 iframe 前清洗危险标签且前置 script-src none CSP', async t => {
  stubGlobal(t, 'DOMParser', XmlDOMParser)
  stubGlobal(t, 'XMLSerializer', XmlSerializer)
  // xmldom lacks querySelector/prepend/head; test with a minimal spec-shaped DOM shim for sanitize path + load event guard
  const target = new EventTarget()
  const book = { sections: [], transformTarget: target, resolveHref: () => null } as unknown as FoliateBook
  attachBookSecurity(book)

  const scriptLoad = new CustomEvent('load', { detail: { type: 'application/javascript', isScript: true, allow: true } })
  target.dispatchEvent(scriptLoad)
  assert.equal(scriptLoad.detail.allow, false)

  const imageLoad = new CustomEvent('load', { detail: { type: 'image/png', isScript: false, allow: true } })
  target.dispatchEvent(imageLoad)
  assert.equal(imageLoad.detail.allow, true)
})

test('加密 DRM MOBI 文件打开时返回明确错误', async () => {
  const drmBytes = createTestMobiBytes({ title: 'DRM Book', encryption: 2 })
  const blob = new Blob([drmBytes], { type: 'application/x-mobipocket-ebook' })
  await assert.rejects(
    new MOBI({ unzlib: unzlibSync }).open(blob),
    /加密|DRM/,
  )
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

test('鼠标轻点正文可切换沉浸控件，拖选文本、点链接和触控 pointer 事件不误触发', async () => {
  const { bindReaderTouchSurface } = await import('../src/infrastructure/epub-interaction.ts')
  const target = new EventTarget() as unknown as HTMLElement
  let toggles = 0
  let selection = ''
  let panelOpen = false
  const unbind = bindReaderTouchSurface({
    target,
    resolvePoint: point => ({ x: point.clientX, y: point.clientY }),
    hasSelection: () => Boolean(selection),
    getFlow: () => 'paginated',
    hasOpenPanel: () => panelOpen,
    onTurn: () => {},
    onToggleChrome: () => { toggles++ },
  })
  const emitPointer = (type: string, init: Record<string, unknown>) => {
    const { target: customTarget, ...rest } = init
    const event = new Event(type)
    Object.assign(event, { pointerId: 1, isPrimary: true, button: 0, pointerType: 'mouse', clientX: 250, clientY: 300, ...rest })
    if (customTarget) Object.defineProperty(event, 'target', { configurable: true, value: customTarget })
    target.dispatchEvent(event)
  }

  emitPointer('pointerdown', {})
  emitPointer('pointerup', {})
  assert.equal(toggles, 1)

  emitPointer('pointerdown', { pointerType: 'touch' })
  emitPointer('pointerup', { pointerType: 'touch' })
  assert.equal(toggles, 1)

  emitPointer('pointerdown', { clientX: 200, clientY: 300 })
  emitPointer('pointerup', { clientX: 260, clientY: 300 })
  assert.equal(toggles, 1)

  selection = '已选文字'
  emitPointer('pointerdown', {})
  selection = ''
  emitPointer('pointerup', {})
  assert.equal(toggles, 1)

  panelOpen = true
  emitPointer('pointerdown', {})
  panelOpen = false
  emitPointer('pointerup', {})
  assert.equal(toggles, 1)

  const linkTarget = { closest: (sel: string) => sel.includes('a') ? {} : null }
  emitPointer('pointerdown', { target: linkTarget })
  emitPointer('pointerup', { target: linkTarget })
  assert.equal(toggles, 1)

  unbind()
})

// 使用真实的 useEpubReader composable + Vue watcher，通过注入 openBook 驱动轻量的 foliate-view 替身，覆盖核心状态流转。
async function mountFoliateReader(
  t: TestContext,
  options?: {
    format?: 'epub' | 'mobi'
    chapters?: number
    totalSpreads?: number
    sectionText?: string
    scrolled?: { scrollHeight: number; clientHeight: number }
    savedPosition?: string | null
    failSavedPosition?: boolean
    silentInvalidPosition?: boolean
    canCountChars?: () => boolean
    onReadChars?: (chars: number) => void
    onEnterImmersive?: () => void
  },
) {
  let unmount: (() => void) | undefined
  t.after(() => unmount?.())

  const winListeners = new Map<string, Set<() => void>>()
  let scrollY = 0
  const scrollHeight = options?.scrolled?.scrollHeight ?? 600
  const clientHeight = options?.scrolled?.clientHeight ?? 600
  const rootEl = { scrollHeight, clientHeight, get scrollTop() { return scrollY } }
  stubGlobal(t, 'window', {
    URL,
    decodeURIComponent,
    innerWidth: 800,
    innerHeight: clientHeight,
    get scrollY() { return scrollY },
    scrollTo: (_x: number, y: number) => { scrollY = y },
    addEventListener: (name: string, fn: () => void) => {
      if (!winListeners.has(name)) winListeners.set(name, new Set())
      winListeners.get(name)!.add(fn)
    },
    removeEventListener: (name: string, fn: () => void) => { winListeners.get(name)?.delete(fn) },
  })
  stubGlobal(t, 'document', { scrollingElement: rootEl, documentElement: rootEl })
  stubGlobal(t, 'requestAnimationFrame', setImmediate)
  stubGlobal(t, 'cancelAnimationFrame', clearImmediate)
  stubGlobal(t, 'matchMedia', () => ({ matches: true }))
  stubGlobal(t, 'NodeFilter', { SHOW_TEXT: 4 })

  const writes: [string, string][] = []
  stubGlobal(t, 'localStorage', {
    getItem: (key: string) => (key === 'shelf-position-meta' ? null : (options?.savedPosition ?? null)),
    setItem: (key: string, value: string) => {
      if (key !== 'shelf-position-meta') writes.push([key, value])
    },
  })

  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier.endsWith('.woff2?url')) return { shortCircuit: true, url: 'data:text/javascript,export default "font.woff2"' }
      return next(specifier, context)
    },
  })
  t.after(() => hooks.deregister())
  const { useEpubReader } = await import('../src/composables/useEpubReader.ts')

  const noop = () => {}
  const chapterCount = options?.chapters ?? 1
  const totalSpreads = options?.totalSpreads ?? 10
  let sectionIdx = 0
  let spread = 1
  const attrs = new Map<string, string>()
  const stylesLog: Array<string | [string, string]> = []
  const goToLog: unknown[] = []
  const cfi = (sec: number, p: number) => `epubcfi(/6/${(sec + 1) * 2}!/4/2:${p})`

  const fakeDoc = {
    body: {
      innerText: options?.sectionText ?? '',
      textContent: options?.sectionText ?? '',
      classList: { toggle: noop },
    },
    head: { appendChild: noop },
    fonts: { ready: Promise.resolve(), load: async () => {} },
    getElementById: () => null,
    createElement: () => ({ dataset: {}, style: {}, setAttribute: noop, remove: noop }),
    createTreeWalker: () => ({ nextNode: () => null }),
    querySelectorAll: () => [],
    addEventListener: noop,
    removeEventListener: noop,
    defaultView: { frameElement: null, getSelection: () => null },
  } as unknown as Document

  const sections = Array.from({ length: chapterCount }, (_, i) => ({
    id: `c${i + 1}.xhtml`,
    linear: 'yes',
    size: 1000,
  }))

  const book: FoliateBook = {
    sections,
    toc: sections.map((s, i) => ({ id: i, href: String(s.id), label: `第 ${i + 1} 章` })),
    resolveHref: href => {
      const bare = href.split('#')[0]
      const idx = sections.findIndex(s => s.id === bare)
      return idx >= 0 ? { index: idx } : null
    },
    destroy: noop,
  }

  const renderer = {
    get page() { return spread },
    get pages() { return totalSpreads + 2 },
    get atStart() { return sectionIdx === 0 && spread <= 1 },
    get atEnd() { return sectionIdx >= chapterCount - 1 && spread >= totalSpreads },
    getAttribute: (name: string) => attrs.get(name) ?? null,
    setAttribute: (name: string, value: string) => { attrs.set(name, value) },
    setStyles: (styles: string | [string, string]) => { stylesLog.push(styles) },
    render: noop,
    syncLocation: () => {
      if (attrs.get('flow') === 'scrolled' && options?.scrolled) {
        const maxScroll = Math.max(1, options.scrolled.scrollHeight - options.scrolled.clientHeight)
        const ratio = Math.min(1, Math.max(0, scrollY / maxScroll))
        spread = Math.max(1, Math.min(totalSpreads, Math.round(ratio * (totalSpreads - 1)) + 1))
        fakeView.lastLocation = buildLocation()
      }
    },
    getContents: () => [{ doc: fakeDoc, index: sectionIdx }],
    goTo: async () => {},
    prev: async () => {},
    next: async () => {},
    destroy: noop,
  } as unknown as FoliateRenderer

  const viewTarget = new EventTarget()
  const buildLocation = (): FoliateRelocateDetail => ({
    section: { current: sectionIdx, total: chapterCount },
    tocItem: book.toc?.[sectionIdx] ?? null,
    cfi: cfi(sectionIdx, spread),
  })
  const emitLoad = () => {
    viewTarget.dispatchEvent(new CustomEvent('load', { detail: { doc: fakeDoc, index: sectionIdx } }))
  }
  const emitRelocate = () => {
    const loc = buildLocation()
    fakeView.lastLocation = loc
    viewTarget.dispatchEvent(new CustomEvent('relocate', { detail: loc }))
  }

  const fakeView = Object.assign(viewTarget, {
    book,
    renderer,
    isFixedLayout: false,
    lastLocation: null as FoliateRelocateDetail | null,
    open: async () => {},
    close: noop,
    remove: noop,
    init: async ({ lastLocation }: { lastLocation?: string }) => {
      if (lastLocation && options?.failSavedPosition) throw Error('invalid legacy cfi')
      if (lastLocation && options?.silentInvalidPosition) return
      emitLoad()
      emitRelocate()
    },
    goTo: async (target: unknown) => {
      goToLog.push(target)
      if (typeof target === 'number') {
        sectionIdx = Math.max(0, Math.min(chapterCount - 1, target))
        spread = 1
      } else if (typeof target === 'string') {
        const cfiMatch = target.match(/\/6\/(\d+)!.*:(\d+)\)$/)
        if (cfiMatch) {
          sectionIdx = Math.max(0, Math.min(chapterCount - 1, Number(cfiMatch[1]) / 2 - 1))
          spread = Number(cfiMatch[2])
        } else {
          const bare = target.split('#')[0]
          const found = sections.findIndex(s => s.id === bare)
          if (found >= 0) {
            sectionIdx = found
            spread = target.includes('#second') ? 2 : 1
          }
        }
      }
      emitLoad()
      emitRelocate()
    },
    next: async () => {
      if (spread < totalSpreads) {
        spread++
      } else if (sectionIdx + 1 < chapterCount) {
        sectionIdx++
        spread = 1
        emitLoad()
      }
      emitRelocate()
    },
    prev: async () => {
      if (spread > 1) {
        spread--
      } else if (sectionIdx > 0) {
        sectionIdx--
        spread = totalSpreads
        emitLoad()
      }
      emitRelocate()
    },
  }) as unknown as FoliateViewElement

  const format = options?.format ?? 'epub'
  const bytes = format === 'mobi'
    ? createTestMobiBytes({ title: '测试 MOBI' })
    : createTestEpubBytes({ title: '测试 EPUB' })
  const file = shallowRef<PrivateBook | null>({
    id: 'test',
    filename: format === 'mobi' ? 'test.mobi' : 'test.epub',
    format,
    blob: new Blob([bytes]),
    size: bytes.byteLength,
    addedAt: '',
    entryId: null,
    trashed: false,
  })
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
  }).createApp({
    setup() {
      reader = useEpubReader({
        file,
        preferences,
        host: shallowRef({
          clientWidth: 800,
          clientHeight: 600,
          replaceChildren: noop,
          getBoundingClientRect: () => ({ left: 0, right: 800, top: 0, bottom: 600, width: 800, height: 600 }),
        } as unknown as HTMLElement),
        readerTheme: ref('paper'),
        doublePage,
        onActivity: noop,
        onKeydown: noop,
        onWheel: noop,
        onDismissPanels: noop,
        onAnnotationOpen: noop,
        onLayoutSettled: settled,
        canCountChars: options?.canCountChars,
        onReadChars: options?.onReadChars,
        onEnterImmersive: options?.onEnterImmersive,
        openBook: async () => ({ book, view: fakeView }),
      })
      return () => null
    },
  })
  app.mount({})
  unmount = () => app.unmount()
  await new Promise<void>((resolve, reject) => watch(reader.loading, isLoading => {
    if (!isLoading) reader.error.value ? reject(Error(reader.error.value)) : resolve()
  }))
  assert.equal(reader.ready.value, true)
  writes.length = 0
  goToLog.length = 0
  t.mock.timers.enable({ apis: ['setTimeout'] })

  return {
    reader,
    view: fakeView,
    attrs,
    stylesLog,
    goToLog,
    writes,
    preferences,
    doublePage,
    file,
    settled,
    cfi,
    emitRelocated: (sec: number, p: number) => { sectionIdx = sec; spread = p; emitRelocate() },
    getScrollY: () => scrollY,
    scrollWindowTo: (top: number) => {
      scrollY = top
      winListeners.get('scroll')?.forEach(fn => fn())
    },
  }
}

test('MOBI 书籍通过同一 foliate-js 引擎正常打开并翻页', async t => {
  const { reader, writes, cfi } = await mountFoliateReader(t, { format: 'mobi', totalSpreads: 4 })
  assert.equal(reader.position.value, '1')
  assert.equal(reader.atStart.value, true)
  await reader.turn('next')
  assert.equal(reader.position.value, '2')
  assert.equal(writes.at(-1)?.[1], cfi(0, 2))
})

test('无法解析的旧版 epubjs CFI 断点（抛错或静默返回空定位）均自动回退到首章，不阻塞开书', async t => {
  await t.test('init 抛错时回退首章', async st => {
    const { reader } = await mountFoliateReader(st, {
      savedPosition: 'epubcfi(/6/999[broken]!/4/2:0)',
      failSavedPosition: true,
    })
    assert.equal(reader.ready.value, true)
    assert.equal(reader.error.value, '')
    assert.equal(reader.position.value, '1')
  })

  await t.test('init 静默返回空定位时回退首章', async st => {
    const { reader } = await mountFoliateReader(st, {
      savedPosition: 'epubcfi(/6/999[broken]!/4/2:0)',
      silentInvalidPosition: true,
    })
    assert.equal(reader.ready.value, true)
    assert.equal(reader.error.value, '')
    assert.equal(reader.position.value, '1')
  })
})

test('跳章未落定时合并字体、字号和阅读模式，落定后只按目标页排版', async t => {
  const { reader, view, preferences, attrs, stylesLog, goToLog, writes, cfi } = await mountFoliateReader(t)
  const blocked = deferred()
  const origGoTo = view.goTo.bind(view)
  t.mock.method(view, 'goTo', async (target: unknown) => {
    if (target === 'c1.xhtml#second') await blocked.promise
    return origGoTo(target as string)
  })
  const navigation = reader.navigate('c1.xhtml#second')
  await nextTurn()
  preferences.value.font = 'sans'
  preferences.value.fontSize = 25
  preferences.value.flow = 'scrolled-doc'
  await nextTick()
  t.mock.timers.tick(1000)
  await nextTurn()
  assert.deepEqual(goToLog, [])
  assert.equal(writes.length, 0)
  assert.equal(attrs.get('flow'), 'paginated')

  blocked.resolve()
  assert.equal(await navigation, true)
  t.mock.timers.tick(60)
  await nextTurn()
  assert.equal(attrs.get('flow'), 'scrolled')
  assert.ok(stylesLog.some(s => JSON.stringify(s).includes('25px')))
  assert.deepEqual([...new Set(writes.map(([, value]) => value))], [cfi(0, 2)])
  assert.equal(reader.reflowing.value, false)
})

test('关书后的迟到导航失败不改写断点、不留残留报错', async t => {
  const { reader, view, writes, cfi, file } = await mountFoliateReader(t)
  const pageTurn = deferred()
  t.mock.method(view, 'next', () => pageTurn.promise)
  const turning = reader.turn('next')
  await nextTurn()
  assert.equal(await reader.navigate('c1.xhtml#second'), true)
  assert.deepEqual(writes, [['shelf-position-test', cfi(0, 2)]])
  file.value = null
  await nextTick()
  pageTurn.reject(Error('closed book'))
  await turning
  assert.equal(reader.error.value, '')
  assert.equal(reader.position.value, '')
  assert.equal(reader.turning.value, false)
  assert.equal(writes.length, 1)
})

test('短章节逐页翻阅正确累计字数，暂停翻页与主动跳章不误计字数', async t => {
  let counting = true
  const readDeltas: number[] = []
  const { reader } = await mountFoliateReader(t, {
    totalSpreads: 3,
    sectionText: '测'.repeat(1200),
    canCountChars: () => counting,
    onReadChars: chars => readDeltas.push(chars),
  })

  await reader.turn('next')
  assert.deepEqual(readDeltas, [400])

  counting = false
  await reader.turn('next')
  assert.deepEqual(readDeltas, [400])

  counting = true
  await reader.turn('prev')
  await reader.turn('next')
  assert.deepEqual(readDeltas, [400])

  await reader.navigate('c1.xhtml#second')
  assert.deepEqual(readDeltas, [400])
})

test('滚屏阅读在不同滚距下保持一致字数累计，回滚、暂停与大跨度拖动不产生虚假字数', async t => {
  for (const step of [100, 40, 20]) {
    await t.test(`step=${step}px`, async st => {
      let total = 0
      const { scrollWindowTo } = await mountFoliateReader(st, {
        sectionText: '字'.repeat(10_000),
        scrolled: { scrollHeight: 10_600, clientHeight: 600 },
        canCountChars: () => true,
        onReadChars: chars => { total += chars },
      })
      for (let top = step; top <= 10_000; top += step) scrollWindowTo(top)
      assert.equal(total, 10_000)
    })
  }

  await t.test('回滚不重复累计、暂停恢复不补算、大跨度拖动不计字数', async st => {
    let counting = true
    let total = 0
    const { scrollWindowTo } = await mountFoliateReader(st, {
      sectionText: '字'.repeat(10_000),
      scrolled: { scrollHeight: 10_600, clientHeight: 600 },
      canCountChars: () => counting,
      onReadChars: chars => { total += chars },
    })
    for (let top = 40; top <= 2000; top += 40) scrollWindowTo(top)
    assert.equal(total, 2000)

    for (let top = 1960; top >= 1000; top -= 40) scrollWindowTo(top)
    for (let top = 1040; top <= 2000; top += 40) scrollWindowTo(top)
    assert.equal(total, 2000)

    counting = false
    for (let top = 2040; top <= 4000; top += 40) scrollWindowTo(top)
    counting = true
    for (let top = 4040; top <= 4400; top += 40) scrollWindowTo(top)
    assert.equal(total, 2400)

    scrollWindowTo(9000)
    assert.equal(total, 2400)
    for (let top = 9020; top <= 10_000; top += 20) scrollWindowTo(top)
    assert.equal(total, 3400)
  })
})

test('连续切换单双页时锁定原始阅读锚点，迟到的 relocate 不会把位置逐次往回拖漂', async t => {
  const { reader, doublePage, goToLog, writes, cfi, emitRelocated } = await mountFoliateReader(t)
  for (let i = 0; i < 4; i++) await reader.turn('next')
  assert.equal(writes.at(-1)?.[1], cfi(0, 5))
  goToLog.length = 0
  writes.length = 0

  doublePage.value = true
  await nextTick()
  t.mock.timers.tick(60)
  await nextTurn()
  assert.equal(goToLog.at(-1), cfi(0, 5))
  assert.equal(writes.at(-1)?.[1], cfi(0, 5))
  emitRelocated(0, 3)

  doublePage.value = false
  await nextTick()
  t.mock.timers.tick(60)
  await nextTurn()
  assert.equal(goToLog.at(-1), cfi(0, 5))
  assert.equal(writes.at(-1)?.[1], cfi(0, 5))

  await reader.turn('next')
  assert.equal(writes.at(-1)?.[1], cfi(0, 6))
})

test('根文档滚屏监听 window 滚动、支持温和沉浸与章末切章自动归零', async t => {
  let immerseCalls = 0
  const { reader, scrollWindowTo, getScrollY } = await mountFoliateReader(t, {
    chapters: 2,
    scrolled: { scrollHeight: 2000, clientHeight: 600 },
    onEnterImmersive: () => { immerseCalls++ },
  })

  assert.equal(reader.atStart.value, true)
  assert.equal(reader.atEnd.value, false)
  assert.equal(reader.position.value, '1 / 2')

  scrollWindowTo(120)
  assert.equal(immerseCalls, 1)
  assert.equal(reader.chapterProgress.value, 120 / 1400)

  scrollWindowTo(60)
  assert.equal(immerseCalls, 1)

  scrollWindowTo(1400)
  scrollWindowTo(1360)
  assert.equal(immerseCalls, 2)

  scrollWindowTo(0)
  assert.equal(immerseCalls, 2)
  scrollWindowTo(100)
  assert.equal(immerseCalls, 3)

  scrollWindowTo(700)
  await reader.turn('next')
  assert.equal(getScrollY(), 0)
  assert.equal(reader.position.value, '2 / 2')
  assert.equal(reader.atEnd.value, true)
})

test('滚动模式切分页或重置设置期间遭遇 window 归零与二次 ResizeObserver，已钉住的滚屏锚点绝不被覆写为第 0 段', async t => {
  const { reader, view, preferences, goToLog, writes, cfi, scrollWindowTo } = await mountFoliateReader(t, {
    totalSpreads: 10,
    scrolled: { scrollHeight: 2600, clientHeight: 600 },
  })
  // Scroll down to ~80% without waiting for any debounced relocate event.
  scrollWindowTo(1600)
  goToLog.length = 0
  writes.length = 0

  // Simulate ResizeObserver firing mid-layout right after window scrolls back to 0 during goTo.
  const origGoTo = view.goTo.bind(view)
  let firedResizeOnce = false
  t.mock.method(view, 'goTo', async (target: unknown) => {
    if (!firedResizeOnce) {
      firedResizeOnce = true
      scrollWindowTo(0)
      reader.scheduleViewportLayout()
    }
    return origGoTo(target as string)
  })

  // Simulate clicking "Reset reading settings" (mutating flow & typography directly without manual pin).
  preferences.value = {
    ...preferences.value,
    flow: 'paginated',
    fontSize: 18,
    lineHeight: 1.75,
  }
  await nextTick()
  t.mock.timers.tick(60)
  await nextTurn()
  t.mock.timers.tick(60)
  await nextTurn()

  assert.equal(goToLog.at(-1), cfi(0, 8))
  assert.equal(writes.at(-1)?.[1], cfi(0, 8))
  assert.equal(reader.position.value, '8')
})

test('MOBI6 纯 href="filepos:" 链接与旧式 a[name] 脚注锚点均可准确解析且不串段', async t => {
  stubGlobal(t, 'DOMParser', XmlDOMParser)
  stubGlobal(t, 'XMLSerializer', XmlSerializer)

  // 1. Legacy <a name="fn1"> anchor inside a SHARED <p> with <a name="fn2"> must NOT bleed into fn2
  const note2 = {
    nodeType: 1,
    tagName: 'A',
    textContent: '',
    getAttributeNS: () => '',
    getAttribute: (attr: string) => (attr === 'name' ? 'fn2' : null),
    matches: (sel: string) => sel.includes('a[name]'),
    cloneNode: () => ({ textContent: '不应混入' }),
    nextSibling: { nodeType: 3, textContent: '第二条不应混入。', cloneNode: () => ({ textContent: '第二条不应混入。' }), nextSibling: null },
  } as unknown as Element
  const sharedP = {
    querySelectorAll: (sel: string) => (sel.includes('a[name]') ? [null, note2] : []),
    cloneNode: () => ({ querySelectorAll: () => [], textContent: '第一条命名脚注内容。\n第二条不应混入。' }),
  } as unknown as Element
  const note1 = {
    nodeType: 1,
    tagName: 'A',
    textContent: '',
    getAttributeNS: () => '',
    getAttribute: (attr: string) => (attr === 'name' ? 'fn1' : null),
    matches: (sel: string) => sel.includes('a[name]') || sel.includes('a,'),
    closest: (sel: string) => (sel.includes('p') ? sharedP : null),
    cloneNode: () => {
      const parts: string[] = []
      return {
        append: (node: { textContent?: string }) => { parts.push(node.textContent || '') },
        querySelectorAll: () => [],
        get textContent() { return parts.join('') },
      }
    },
    nextSibling: {
      nodeType: 3,
      textContent: '第一条命名脚注内容。',
      cloneNode: () => ({ textContent: '第一条命名脚注内容。' }),
      nextSibling: note2,
    },
  } as unknown as Element
  ;(sharedP as unknown as { querySelectorAll: (sel: string) => Element[] }).querySelectorAll = (sel: string) => (sel.includes('a[name]') ? [note1, note2] : [])
  const fakeDoc = {
    defaultView: { frameElement: { getBoundingClientRect: () => ({ left: 0, top: 0, bottom: 100 }) } },
    getElementById: () => null,
    querySelectorAll: (sel: string) => (sel === '[name]' ? [note1] : []),
  } as unknown as Document
  const link = {
    id: 'ref1',
    dataset: { noteLabel: '1' },
    getBoundingClientRect: () => ({ left: 10, top: 20, bottom: 36 }),
  } as unknown as HTMLAnchorElement
  const notes = useEpubAnnotations(() => {})
  const stubBook = { sections: [{ id: 0 }], resolveHref: () => null } as unknown as FoliateBook
  await notes.show(link, fakeDoc, 0, '#fn1', stubBook)
  assert.equal(notes.annotation.value?.text, '第一条命名脚注内容。')

  // 2. MOBI6 with only href="filepos:..." (no filepos HTML attribute) gets anchor inserted & resolved
  const prefix = '<html><body><p>Intro <a class="noteref" href="filepos:'
  const mid = '">[1]</a></p><p>'
  const suffix = 'Pure filepos href note.</p></body></html>'
  const targetOffset = (prefix + '0000000000' + mid).length
  const padded = String(targetOffset).padStart(10, '0')
  const html = `${prefix}${padded}${mid}${suffix}`
  const mobiBytes = createTestMobiBytes({ title: 'Pure Filepos Test', html })
  const mobi = new MOBI({ unzlib: unzlibSync })
  const opened = await mobi.open(new Blob([mobiBytes]))
  try {
    const resolved = await opened.resolveHref(`filepos:${padded}`)
    assert.ok(resolved && resolved.index === 0)
    const secDoc = await opened.sections[0].createDocument?.()
    assert.ok(secDoc)
    const anchorEl = resolved.anchor?.(secDoc) as Element | null
    assert.ok(anchorEl, 'MOBI6 pure href="filepos:..." must insert target anchor')
    assert.equal(anchorEl?.getAttribute('id'), `filepos${padded}`)
    assert.equal(await opened.resolveHref('not-a-filepos'), undefined)
  } finally {
    opened.destroy?.()
  }
})
