import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import 'fake-indexeddb/auto'
import {
  backfillPrivateBookMetadata,
  getPrivateBook,
  importPrivateBook,
  listPrivateBookMetadata,
  reextractPrivateBookMetadata,
  setTrashed,
  updatePrivateBookMetadata,
} from '../src/storage/private-books.ts'
import { openDatabase, runStoreRequest, runStoreTransaction } from '../src/storage/database.ts'
import { createUserEntry, mergeShelfCollection } from '../src/domain/library.ts'
import { createBookCatalog } from '../src/domain/book-display.ts'

const rootRequire = createRequire(import.meta.url)
const epubRequire = createRequire(rootRequire.resolve('epubjs/package.json'))
const JSZip = epubRequire('jszip')
const { DOMParser: XmlDOMParser } = epubRequire('@xmldom/xmldom') as { DOMParser: typeof DOMParser }

async function buildEpubFile(
  filename: string,
  meta: { title: string; creator: string; publisher?: string; description?: string },
) {
  const zip = new JSZip()
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' })
  zip.file(
    'META-INF/container.xml',
    '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  )
  zip.file(
    'content.opf',
    `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${meta.title}</dc:title><dc:creator>${meta.creator}</dc:creator>${meta.publisher ? `<dc:publisher>${meta.publisher}</dc:publisher>` : ''}${meta.description ? `<dc:description>${meta.description}</dc:description>` : ''}</metadata><manifest/><spine/></package>`,
  )
  const buffer = await zip.generateAsync({ type: 'uint8array', compression: 'STORE' })
  return new File([buffer], filename, { type: 'application/epub+zip' })
}

test('旧标签页移出或恢复只改移出标记，保留其他标签页更新的文件名和关联', async () => {
  const file = new File(['%PDF-1.4\n旧标签页回归'], '初次导入.pdf')
  const { item: snapshot } = await importPrivateBook(file, 'old-entry')
  const renamed = new File([file], '重新关联.pdf')
  await importPrivateBook(renamed, 'new-entry')
  for (const trashed of [true, false]) {
    await setTrashed(snapshot.id, trashed)
    const current = await getPrivateBook(snapshot.id)
    assert.equal(current?.entryId, 'new-entry')
    assert.equal(current.filename, renamed.name)
    assert.equal(current.addedAt, snapshot.addedAt)
    assert.equal(current.trashed, trashed)
    assert.equal(await current.blob.text(), await file.text())
  }
})

test('移出不存在的文件不会写出残缺记录', async () => {
  await assert.rejects(setTrashed('absent-file', true), /不在本机书架/)
  assert.equal(await getPrivateBook('absent-file'), undefined)
})

test('列表元数据不携带原电子书 Blob，下载时再读取完整文件', async () => {
  const file = new File(['%PDF-1.4\n按需读取'], '按需读取.pdf')
  const { item } = await importPrivateBook(file, 'metadata-entry')
  const metadata = (await listPrivateBookMetadata()).find(book => book.id === item.id)
  assert.equal(metadata?.filename, file.name)
  assert.equal(metadata?.size, file.size)
  assert.equal((await getPrivateBook(item.id))?.blob.size, file.size)
  assert.equal(metadata?.blob.size, 0)
})

test('同时导入相同文件只有一次新增，普通导入保留显式关联', async () => {
  const file = new File(['%PDF-1.4\n同时导入回归'], '同一个文件.pdf')
  const imports = await Promise.all([importPrivateBook(file, 'linked-entry'), importPrivateBook(file)])
  assert.equal(imports.filter(result => !result.duplicate).length, 1)
  assert.equal(imports[0].item.id, imports[1].item.id)
  assert.equal(imports[0].item.addedAt, imports[1].item.addedAt)
  assert.equal((await getPrivateBook(imports[0].item.id))?.entryId, 'linked-entry')
})

test('作品信息编辑会写回 IndexedDB 元数据，并保留原电子书 Blob', async () => {
  const file = new File(['%PDF-1.4\n元数据编辑回归'], '编辑前文件.pdf')
  const { item } = await importPrivateBook(file)
  await updatePrivateBookMetadata(item.id, {
    title: '编辑后的合成标题',
    subtitle: '副标题',
    creator: '合成作者',
    publisher: '合成出版社',
    year: '2024',
    tags: ['阅读', '回归'],
    summary: '一段合成简介',
  })
  const current = await getPrivateBook(item.id)
  assert.equal(current?.metadata?.title, '编辑后的合成标题')
  assert.deepEqual(current?.metadata?.tags, ['阅读', '回归'])
  assert.equal(await current?.blob.text(), await file.text())
})

test('书架元数据操作不碰 bookFiles 事务，完好重复导入只读校验长度不重写大文件', async t => {
  const database = await openDatabase()
  const originalTransaction = database.transaction.bind(database)
  const bookFileTxModes: IDBTransactionMode[] = []
  Object.defineProperty(database, 'transaction', {
    configurable: true,
    value: (...args: Parameters<IDBDatabase['transaction']>) => {
      const names = Array.isArray(args[0]) ? args[0] : [args[0]]
      if (names.includes('bookFiles')) bookFileTxModes.push(args[1] ?? 'readonly')
      return originalTransaction(...args)
    },
  })
  t.after(() => Object.defineProperty(database, 'transaction', { configurable: true, value: originalTransaction }))

  const file = new File(['%PDF-1.4\nbookFiles 事务计数'], 'bookFiles-transaction-count.pdf')
  const first = await importPrivateBook(file)
  bookFileTxModes.length = 0

  await listPrivateBookMetadata()
  await setTrashed(first.item.id, true)
  await updatePrivateBookMetadata(first.item.id, { title: '只改元数据' })
  assert.deepEqual(bookFileTxModes, [])

  const duplicate = await importPrivateBook(file)
  assert.equal(duplicate.duplicate, true)
  assert.equal(duplicate.repaired, false)
  assert.deepEqual(bookFileTxModes, ['readonly'])
})

test('bookFiles 以 ArrayBuffer 落盘兼容 WebKit，并兼容旧 Blob 记录读取', async () => {
  const file = new File(['%PDF-1.4\nWebKit ArrayBuffer 存储'], 'webkit-arraybuffer.pdf')
  const { item } = await importPrivateBook(file)
  const stored = await runStoreRequest<{ id: string; data?: ArrayBuffer; type?: string; blob?: Blob } | undefined>(
    'bookFiles',
    'readonly',
    store => store.get(item.id),
  )
  assert.ok(stored?.data instanceof ArrayBuffer)
  assert.equal(stored?.type, 'application/pdf')
  assert.equal(stored?.blob, undefined)
  assert.equal(await (await getPrivateBook(item.id))?.blob.text(), await file.text())

  // 模拟旧版只存 blob 的记录，确认平滑回读
  await runStoreTransaction('books', 'readwrite', store => {
    store.put({
      id: 'legacy-blob-book',
      filename: 'legacy.pdf',
      format: 'pdf',
      size: 16,
      addedAt: '2026-01-01T00:00:00.000Z',
      entryId: null,
      trashed: false,
    })
  })
  await runStoreTransaction('bookFiles', 'readwrite', store => {
    store.put({ id: 'legacy-blob-book', blob: new Blob(['%PDF-1.4\nlegacy'], { type: 'application/pdf' }) })
  })
  const legacy = await getPrivateBook('legacy-blob-book')
  assert.equal(await legacy?.blob.text(), '%PDF-1.4\nlegacy')
})

test('旧版迁移失败仅剩 books.blob 时，重复导入安全迁入 bookFiles 不丢失原件', async () => {
  const content = '%PDF-1.4\n旧版未迁移原件回归'
  const file = new File([content], 'legacy-unmigrated.pdf', { type: 'application/pdf' })
  const first = await importPrivateBook(file)
  // 模拟升级到 v5 时 bookFiles 写入失败：bookFiles 缺行，唯一原件仍保留在 books.blob
  await runStoreTransaction('bookFiles', 'readwrite', store => { store.delete(first.item.id) })
  await runStoreTransaction('books', 'readwrite', store => {
    const req = store.get(first.item.id)
    req.onsuccess = () => { store.put({ ...req.result, blob: new Blob([content], { type: 'application/pdf' }) }) }
  })
  assert.equal(await (await getPrivateBook(first.item.id))?.blob.text(), content)

  const dup = await importPrivateBook(file)
  assert.equal(dup.duplicate, true)
  assert.equal(dup.repaired, false)

  const after = await getPrivateBook(first.item.id)
  assert.equal(await after?.blob.text(), content)
  const storedFile = await runStoreRequest<{ data?: ArrayBuffer } | undefined>('bookFiles', 'readonly', s => s.get(first.item.id))
  assert.ok(storedFile?.data instanceof ArrayBuffer)
  const storedBook = await runStoreRequest<{ blob?: Blob } | undefined>('books', 'readonly', s => s.get(first.item.id))
  assert.equal(storedBook?.blob, undefined)
})

test('异常 bookFiles（0 字节 ArrayBuffer / 空 Blob / 1 字节残片与完整旧 blob 共存）不丢原件且重导可修复', async () => {
  // 1) 0 字节 ArrayBuffer：读取报错，重导修复后可读
  const fileA = new File(['%PDF-1.4\n' + 'A'.repeat(690)], 'zero-ab.pdf', { type: 'application/pdf' })
  const a = await importPrivateBook(fileA)
  await runStoreTransaction('bookFiles', 'readwrite', store => {
    store.put({ id: a.item.id, data: new ArrayBuffer(0), type: 'application/pdf' })
  })
  await assert.rejects(getPrivateBook(a.item.id), /缺少该电子书原件/)
  const repairedA = await importPrivateBook(fileA)
  assert.equal(repairedA.repaired, true)
  assert.equal(repairedA.duplicate, false)
  assert.equal((await getPrivateBook(a.item.id))?.blob.size, fileA.size)

  // 2) 空 Blob：读取报错，重导修复后可读
  const fileB = new File(['%PDF-1.4\n' + 'B'.repeat(690)], 'zero-blob.pdf', { type: 'application/pdf' })
  const b = await importPrivateBook(fileB)
  await runStoreTransaction('bookFiles', 'readwrite', store => {
    store.put({ id: b.item.id, blob: new Blob([], { type: 'application/pdf' }) })
  })
  await assert.rejects(getPrivateBook(b.item.id), /缺少该电子书原件/)
  const repairedB = await importPrivateBook(fileB)
  assert.equal(repairedB.repaired, true)
  assert.equal(repairedB.duplicate, false)
  assert.equal((await getPrivateBook(b.item.id))?.blob.size, fileB.size)

  // 3) 旧版 books.blob 存有完整 699 字节原件，而 bookFiles 仅剩 1 字节损坏记录
  const contentC = '%PDF-1.4\n' + 'C'.repeat(690)
  const fileC = new File([contentC], 'corrupt-1b-with-legacy.pdf', { type: 'application/pdf' })
  const c = await importPrivateBook(fileC)
  await runStoreTransaction('books', 'readwrite', store => {
    const req = store.get(c.item.id)
    req.onsuccess = () => { store.put({ ...req.result, blob: new Blob([contentC], { type: 'application/pdf' }) }) }
  })
  await runStoreTransaction('bookFiles', 'readwrite', store => {
    store.put({ id: c.item.id, data: new Uint8Array([1]).buffer, type: 'application/pdf' })
  })
  // 重导前读取应优先保护完整的 699 字节旧原件
  assert.equal((await getPrivateBook(c.item.id))?.blob.size, 699)
  // 重导后应先把完整 699 字节写入 bookFiles 再清旧 blob，绝不残留 1 字节残片
  await importPrivateBook(fileC)
  const restoredC = await getPrivateBook(c.item.id)
  assert.equal(restoredC?.blob.size, 699)
  assert.equal(await restoredC?.blob.text(), contentC)
  const storedFileC = await runStoreRequest<{ data?: ArrayBuffer } | undefined>('bookFiles', 'readonly', s => s.get(c.item.id))
  assert.equal(storedFileC?.data?.byteLength, 699)
  const storedBookC = await runStoreRequest<{ blob?: Blob } | undefined>('books', 'readonly', s => s.get(c.item.id))
  assert.equal(storedBookC?.blob, undefined)

  // 4) 旧版 books.blob 存有完整 737 字节原件，而 bookFiles 存在同长度 737 字节的损坏副本
  const contentD = '%PDF-1.4\n' + 'D'.repeat(728)
  const fileD = new File([contentD], 'same-len-corrupt.pdf', { type: 'application/pdf' })
  const d = await importPrivateBook(fileD)
  await runStoreTransaction('books', 'readwrite', store => {
    const req = store.get(d.item.id)
    req.onsuccess = () => { store.put({ ...req.result, blob: new Blob([contentD], { type: 'application/pdf' }) }) }
  })
  await runStoreTransaction('bookFiles', 'readwrite', store => {
    store.put({ id: d.item.id, data: new Uint8Array(fileD.size).fill(0x21).buffer, type: 'application/pdf' })
  })
  await importPrivateBook(fileD)
  const restoredD = await getPrivateBook(d.item.id)
  assert.equal(await restoredD?.blob.text(), contentD)
  const storedBookD = await runStoreRequest<{ blob?: Blob } | undefined>('books', 'readonly', s => s.get(d.item.id))
  assert.equal(storedBookD?.blob, undefined)
})

test('bookFiles 缺失时读取明确报错，重导同一文件自动修复原件并保留手动元数据', async () => {
  const file = new File(['%PDF-1.4\n缺件修复回归测试'], 'repair-book.pdf')
  const { item } = await importPrivateBook(file, 'linked-repair')
  await updatePrivateBookMetadata(item.id, {
    title: '手工精修书名',
    tags: ['心理学', '精读'],
    summary: '手工补充的简介',
  })
  // 模拟 bookFiles 行缺失而 books 元数据仍在
  await runStoreTransaction('bookFiles', 'readwrite', store => { store.delete(item.id) })
  await assert.rejects(getPrivateBook(item.id), /缺少该电子书原件/)

  // 重导相同文件应补回 bookFiles 且不覆盖手工元数据与关联
  const reimported = await importPrivateBook(file)
  assert.equal(reimported.repaired, true)
  assert.equal(reimported.duplicate, false)
  const restored = await getPrivateBook(item.id)
  assert.equal(await restored?.blob.text(), await file.text())
  assert.equal(restored?.entryId, 'linked-repair')
  assert.equal(restored?.metadata?.title, '手工精修书名')
  assert.deepEqual(restored?.metadata?.tags, ['心理学', '精读'])
  assert.equal(restored?.metadata?.summary, '手工补充的简介')
})

test('重新识别失败时明确报错且不覆盖已有人工编辑信息', async () => {
  const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8])
  const file = new File([bytes], 'broken-book.epub', { type: 'application/epub+zip' })
  const { item } = await importPrivateBook(file)
  await updatePrivateBookMetadata(item.id, {
    title: '人工修订标题',
    creator: '人工修订作者',
    tags: ['自建标签'],
    summary: '绝不能被覆盖的简介',
  })
  await assert.rejects(reextractPrivateBookMetadata(item.id), /保留原有/)
  const after = await getPrivateBook(item.id)
  assert.equal(after?.metadata?.title, '人工修订标题')
  assert.equal(after?.metadata?.creator, '人工修订作者')
  assert.deepEqual(after?.metadata?.tags, ['自建标签'])
  assert.equal(after?.metadata?.summary, '绝不能被覆盖的简介')
})

test('有效 EPUB 重新识别与后台补全保护新版手改字段及旧版无标记手工资料', async t => {
  const prevDOMParser = globalThis.DOMParser
  globalThis.DOMParser = XmlDOMParser
  t.after(() => { globalThis.DOMParser = prevDOMParser })

  // 1) 新版导入后手改部分字段、清空出版社：重识保留手改并补回清空字段
  const file = await buildEpubFile('valid-manual-preserve.epub', {
    title: 'EPUB 内置标题',
    creator: 'EPUB 内置作者',
    publisher: '内置出版社',
    description: '内置简介内容',
  })
  const { item } = await importPrivateBook(file)
  await updatePrivateBookMetadata(item.id, {
    title: '用户手填书名',
    creator: '用户手填作者',
    publisher: '',
    tags: ['自定义标签'],
  })
  await reextractPrivateBookMetadata(item.id)
  const after = await getPrivateBook(item.id)
  assert.equal(after?.metadata?.title, '用户手填书名')
  assert.equal(after?.metadata?.creator, '用户手填作者')
  assert.deepEqual(after?.metadata?.tags, ['自定义标签'])
  assert.equal(after?.metadata?.publisher, '内置出版社')
  assert.equal(after?.metadata?.summary, '内置简介内容')

  // 2) 旧版历史记录无 manualFields（且无 extractedVersion）：无论重新识别还是后台自动补全，都不覆盖已有书名和作者
  const legacyFile = await buildEpubFile('legacy-manual-preserve.epub', {
    title: '内置旧书标题',
    creator: '内置旧书作者',
    publisher: '旧书出版社',
    description: '旧书内置简介',
  })
  const { item: legacyItem } = await importPrivateBook(legacyFile)
  await runStoreTransaction('books', 'readwrite', store => {
    const req = store.get(legacyItem.id)
    req.onsuccess = () => {
      store.put({
        ...req.result,
        metadata: { title: '旧版手填书名', creator: '旧版手填作者' },
      })
    }
  })

  const backfilled: string[] = []
  await backfillPrivateBookMetadata(await listPrivateBookMetadata(), book => backfilled.push(book.id))
  assert.ok(backfilled.includes(legacyItem.id))
  const afterBackfill = await getPrivateBook(legacyItem.id)
  assert.equal(afterBackfill?.metadata?.title, '旧版手填书名')
  assert.equal(afterBackfill?.metadata?.creator, '旧版手填作者')
  assert.equal(afterBackfill?.metadata?.publisher, '旧书出版社')
  assert.equal(afterBackfill?.metadata?.summary, '旧书内置简介')

  // 再次手动点击重新识别仍保留历史手填资料
  await reextractPrivateBookMetadata(legacyItem.id)
  const afterReextract = await getPrivateBook(legacyItem.id)
  assert.equal(afterReextract?.metadata?.title, '旧版手填书名')
  assert.equal(afterReextract?.metadata?.creator, '旧版手填作者')
  assert.equal(afterReextract?.metadata?.manualFields, undefined)
})

test('关联自建书目的旧版电子书在重新识别与后台补全后不覆盖自建资料，各入口解析一致', async t => {
  const prevDOMParser = globalThis.DOMParser
  globalThis.DOMParser = XmlDOMParser
  t.after(() => { globalThis.DOMParser = prevDOMParser })

  const userEntry = createUserEntry({ kind: 'book', title: 'Custom', creator: 'CustomAuthor', tags: ['精读'] })
  const file = await buildEpubFile('linked-legacy.epub', {
    title: 'Embedded',
    creator: 'EmbeddedAuthor',
    publisher: 'EmbeddedPub',
    description: 'EmbeddedSummary',
  })
  const { item } = await importPrivateBook(file, userEntry.id)
  // 模拟无 manualFields 的旧版电子书元数据
  await runStoreTransaction('books', 'readwrite', store => {
    const req = store.get(item.id)
    req.onsuccess = () => { store.put({ ...req.result, metadata: { title: 'Embedded', creator: 'EmbeddedAuthor' } }) }
  })

  const checkConsistent = (book: Awaited<ReturnType<typeof getPrivateBook>>, expectBackfilled: boolean) => {
    const shelfItem = mergeShelfCollection([], [userEntry], [book!], {}).items[0]
    const catalogEdition = createBookCatalog([], [userEntry]).describe(book!)
    assert.equal(shelfItem.title, 'Custom')
    assert.equal(shelfItem.creator, 'CustomAuthor')
    assert.equal(catalogEdition.title, 'Custom')
    assert.equal(catalogEdition.item?.creator, 'CustomAuthor')
    if (expectBackfilled) {
      assert.equal(shelfItem.publisher, 'EmbeddedPub')
      assert.equal(shelfItem.summary, 'EmbeddedSummary')
      assert.equal(catalogEdition.item?.publisher, 'EmbeddedPub')
      assert.equal(catalogEdition.item?.summary, 'EmbeddedSummary')
    }
  }

  checkConsistent(await getPrivateBook(item.id), false)
  await backfillPrivateBookMetadata(await listPrivateBookMetadata(), () => {})
  checkConsistent(await getPrivateBook(item.id), true)
  const reextracted = await reextractPrivateBookMetadata(item.id)
  assert.equal(reextracted.metadata?.manualFields, undefined)
  checkConsistent(await getPrivateBook(item.id), true)
})

test('按字段差异更新关联公开书目：仅改简介不污染其他字段，主动改为内嵌书名立即生效，空提交不写库', async t => {
  const prevDOMParser = globalThis.DOMParser
  globalThis.DOMParser = XmlDOMParser
  t.after(() => { globalThis.DOMParser = prevDOMParser })

  const publicBook = {
    id: 'public-courage',
    kind: 'book' as const,
    status: 'unmarked' as const,
    title: '被讨厌的勇气',
    creator: '岸见一郎、古贺史健',
    year: '2015',
    summary: '公开目录简介',
    tags: ['心理学', '关系与沟通'],
  }
  const file = await buildEpubFile('courage-diff.epub', {
    title: 'Embedded',
    creator: 'EmbeddedAuthor',
    publisher: 'EmbeddedPub',
    description: 'EmbeddedSummary',
  })
  const { item } = await importPrivateBook(file, publicBook.id)
  const catalog = createBookCatalog([publicBook])

  // 1) 仅修改 summary：manualFields 只有 summary，其余字段不误标，各入口书名仍为公开书名
  await updatePrivateBookMetadata(item.id, { summary: '我的自定义简介' })
  const afterSummary = (await getPrivateBook(item.id))!
  assert.deepEqual(afterSummary.metadata?.manualFields, ['summary'])
  assert.equal(catalog.describe(afterSummary).title, '被讨厌的勇气')
  assert.equal(mergeShelfCollection([publicBook], [], [afterSummary], {}, b => catalog.describe(b as typeof afterSummary)).items[0].summary, '我的自定义简介')

  // 2) 主动将书名改回与 EPUB 内嵌标题相同的 "Embedded"：仍记入 manualFields 且覆盖公开书名
  await updatePrivateBookMetadata(item.id, { title: 'Embedded' })
  const afterTitle = (await getPrivateBook(item.id))!
  assert.deepEqual(afterTitle.metadata?.manualFields?.slice().sort(), ['summary', 'title'])
  assert.equal(catalog.describe(afterTitle).title, 'Embedded')
  assert.equal(mergeShelfCollection([publicBook], [], [afterTitle], {}, b => catalog.describe(b as typeof afterTitle)).items[0].title, 'Embedded')

  // 3) 显式清空 summary：仅移除 summary，保留 title 手改标记与原件完整性
  await updatePrivateBookMetadata(item.id, { summary: undefined })
  const afterClear = (await getPrivateBook(item.id))!
  assert.deepEqual(afterClear.metadata?.manualFields, ['title'])
  assert.equal(afterClear.blob.size, file.size)

  // 4) 空提交不改变已有字段和 manualFields
  await updatePrivateBookMetadata(item.id, {})
  const afterNoop = (await getPrivateBook(item.id))!
  assert.deepEqual(afterNoop.metadata?.manualFields, ['title'])
  assert.equal(catalog.describe(afterNoop).title, 'Embedded')
})
