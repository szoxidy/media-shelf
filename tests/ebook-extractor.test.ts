import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { extractPrivateBookMetadata } from '../src/infrastructure/ebook-extractor.ts'

const rootRequire = createRequire(import.meta.url)
const epubRequire = createRequire(rootRequire.resolve('epubjs/package.json'))
const { DOMParser } = epubRequire('@xmldom/xmldom') as { DOMParser: new (source?: string, mimeType?: string) => DOMParser }

function u16(value: number) {
  const bytes = new Uint8Array(2)
  new DataView(bytes.buffer).setUint16(0, value, true)
  return bytes
}

function u32(value: number) {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value, true)
  return bytes
}

function zipEntry(name: string, data: Uint8Array, offset: number) {
  const nameBytes = new TextEncoder().encode(name)
  const local = new Uint8Array(30 + nameBytes.length + data.length)
  local.set(u32(0x04034b50), 0)
  local.set(u16(20), 4)
  local.set(u16(0x800), 6)
  local.set(u16(0), 8)
  local.set(u16(0), 10)
  local.set(u16(0), 12)
  local.set(u32(0), 14)
  local.set(u32(data.length), 18)
  local.set(u32(data.length), 22)
  local.set(u16(nameBytes.length), 26)
  local.set(u16(0), 28)
  local.set(nameBytes, 30)
  local.set(data, 30 + nameBytes.length)

  const central = new Uint8Array(46 + nameBytes.length)
  central.set(u32(0x02014b50), 0)
  central.set(u16(20), 4)
  central.set(u16(20), 6)
  central.set(u16(0x800), 8)
  central.set(u16(0), 10)
  central.set(u16(0), 12)
  central.set(u32(0), 16)
  central.set(u32(data.length), 20)
  central.set(u32(data.length), 24)
  central.set(u16(nameBytes.length), 28)
  central.set(u16(0), 30)
  central.set(u16(0), 32)
  central.set(u16(0), 34)
  central.set(u16(0), 36)
  central.set(u32(0), 38)
  central.set(u32(offset), 42)
  central.set(nameBytes, 46)
  return { local, central }
}

function createEpub(fillerSize: number) {
  const container = new TextEncoder().encode('<?xml version="1.0"?><container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>')
  const opf = new TextEncoder().encode('<?xml version="1.0"?><package><metadata><dc:title xmlns:dc="http://purl.org/dc/elements/1.1/">合成大书</dc:title><dc:creator xmlns:dc="http://purl.org/dc/elements/1.1/">合成作者</dc:creator></metadata><manifest><item id="cover" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/></manifest></package>')
  const cover = new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
  const filler = new Uint8Array(fillerSize)
  const sources = [
    ['META-INF/container.xml', container],
    ['OPS/book.opf', opf],
    ['OPS/cover.jpg', cover],
    ['large.bin', filler],
  ] as const
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0
  for (const [name, data] of sources) {
    const entry = zipEntry(name, data, offset)
    locals.push(entry.local)
    centrals.push(entry.central)
    offset += entry.local.length
  }
  const centralOffset = offset
  const centralSize = centrals.reduce((sum, item) => sum + item.length, 0)
  const end = new Uint8Array(22)
  end.set(u32(0x06054b50), 0)
  end.set(u16(0), 4)
  end.set(u16(0), 6)
  end.set(u16(sources.length), 8)
  end.set(u16(sources.length), 10)
  end.set(u32(centralSize), 12)
  end.set(u32(centralOffset), 16)
  end.set(u16(0), 20)
  return new Blob([...locals, ...centrals, end] as unknown as BlobPart[], { type: 'application/epub+zip' })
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
  globalThis.DOMParser = DOMParser
  try {
    const metadata = await extractPrivateBookMetadata(epub, 'sample.epub', 'epub', bytes)
    assert.equal(metadata.title, '合成大书')
    assert.equal(metadata.creator, '合成作者')
    assert.equal(slice.mock.callCount(), 0)
  } finally {
    globalThis.DOMParser = previousParser
  }
})
