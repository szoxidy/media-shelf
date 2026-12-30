import test from 'node:test'
import assert from 'node:assert/strict'
import { DOMParser } from '@xmldom/xmldom'
import { extractPrivateBookMetadata } from '../src/infrastructure/ebook-extractor.ts'
import { createTestEpubBytes, createTestMobiBytes } from './helpers/ebook-fixtures.ts'

function createEpub(fillerSize: number) {
  const bytes = createTestEpubBytes({
    title: '合成大书',
    creator: '合成作者',
    coverBytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    fillerSize,
  })
  return new Blob([bytes], { type: 'application/epub+zip' })
}

test('原生 EPUB 读取器只读取目录和目标条目', async () => {
  const previousParser = globalThis.DOMParser
  globalThis.DOMParser = DOMParser as unknown as typeof globalThis.DOMParser
  const originalSlice = Blob.prototype.slice
  let sliceBytes = 0
  Blob.prototype.slice = function (start?: number, end?: number, contentType?: string) {
    const from = start ?? 0
    const to = end === undefined ? this.size : Math.min(end, this.size)
    sliceBytes += Math.max(0, to - from)
    return originalSlice.call(this, start, end, contentType)
  }
  try {
    const epub = createEpub(50 * 1024 * 1024)
    const started = performance.now()
    const metadata = await extractPrivateBookMetadata(epub, '合成大书.epub', 'epub')
    const elapsed = performance.now() - started
    assert.equal(metadata.title, '合成大书')
    assert.equal(metadata.creator, '合成作者')
    assert.ok(sliceBytes < 256 * 1024, `Blob.slice 读取了 ${sliceBytes} bytes`)
    assert.ok(elapsed < 50, `解析耗时 ${elapsed.toFixed(1)} ms`)
  } finally {
    Blob.prototype.slice = originalSlice
    globalThis.DOMParser = previousParser
  }
})

test('导入复用哈希阶段读取的字节，提取元数据时不再向 WebKit 请求 Blob 分片', async t => {
  const epub = createEpub(1024)
  const bytes = await epub.arrayBuffer()
  const slice = t.mock.method(epub, 'slice')
  const previousParser = globalThis.DOMParser
  globalThis.DOMParser = DOMParser as unknown as typeof globalThis.DOMParser
  try {
    const metadata = await extractPrivateBookMetadata(epub, 'sample.epub', 'epub', bytes)
    assert.equal(metadata.title, '合成大书')
    assert.equal(metadata.creator, '合成作者')
    assert.equal(slice.mock.callCount(), 0)
  } finally {
    globalThis.DOMParser = previousParser
  }
})

test('MOBI / AZW3 读取器从头部与 EXTH 提取元数据且不解压整书正文', async () => {
  const bytes = createTestMobiBytes({
    title: '银河系漫游指南',
    creator: '道格拉斯·亚当斯',
    publisher: '四川科学技术出版社',
    description: '不要恐慌。',
    published: '2011-05-01',
  })
  const mobi = new Blob([bytes], { type: 'application/x-mobipocket-ebook' })
  const metadata = await extractPrivateBookMetadata(mobi, 'hitchhiker.azw3', 'mobi')
  assert.equal(metadata.title, '银河系漫游指南')
  assert.equal(metadata.creator, '道格拉斯·亚当斯')
  assert.equal(metadata.publisher, '四川科学技术出版社')
  assert.equal(metadata.year, '2011')
  assert.equal(metadata.summary, '不要恐慌。')
})
