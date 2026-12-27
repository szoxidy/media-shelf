import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { getPrivateBook, importPrivateBook, listPrivateBookMetadata, setTrashed, updatePrivateBookMetadata } from '../src/storage/private-books.ts'
import { openDatabase, runStoreRequest, runStoreTransaction } from '../src/storage/database.ts'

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

test('书架元数据操作和重复导入不会开启 bookFiles 事务', async () => {
  const database = await openDatabase()
  const originalTransaction = database.transaction.bind(database)
  let bookFileTransactions = 0
  Object.defineProperty(database, 'transaction', {
    configurable: true,
    value: (...args: Parameters<IDBDatabase['transaction']>) => {
      const names = args[0]
      if (Array.isArray(names) && names.includes('bookFiles')) bookFileTransactions++
      return originalTransaction(...args)
    },
  })
  const file = new File(['%PDF-1.4\nbookFiles 事务计数'], 'bookFiles-transaction-count.pdf')
  const first = await importPrivateBook(file)
  bookFileTransactions = 0
  await listPrivateBookMetadata()
  await setTrashed(first.item.id, true)
  await updatePrivateBookMetadata(first.item.id, { title: '只改元数据' })
  const duplicate = await importPrivateBook(file)
  assert.equal(duplicate.duplicate, true)
  assert.equal(bookFileTransactions, 0)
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
