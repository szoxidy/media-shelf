import { cleanDescription, mergeEbookMetadata, normalizeYear, ebookMetadataVersion } from '../domain/ebook-metadata.ts'
import type { EbookFormat, PrivateBookMetadata } from '../domain/ebook-file.ts'

type ZipEntry = {
  name: string
  compressedSize: number
  size: number
  offset: number
  method: number
  flags: number
}

const ZIP_EOCD = 0x06054b50
const ZIP64_LOCATOR = 0x07064b50
const ZIP64_EOCD = 0x06064b50
const ZIP_CENTRAL = 0x02014b50
const ZIP_LOCAL = 0x04034b50
const MAX_METADATA_XML_BYTES = 8 * 1024 * 1024
const MAX_COVER_IMAGE_BYTES = 16 * 1024 * 1024

function normalizePath(value: string) {
  const parts: string[] = []
  for (const part of value.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return parts.join('/')
}

function resolvePath(base: string, href: string) {
  const decoded = decodeURIComponent(href.replace(/\\/g, '/')).split('#')[0]
  return normalizePath(`${base}/${decoded}`)
}

function firstText(document: Document, localName: string) {
  const nodes = Array.from(document.getElementsByTagName('*')).filter(node => node.localName === localName)
  return nodes[0]?.textContent?.trim() || undefined
}

function firstAttribute(document: Document, localName: string, attribute: string) {
  const node = Array.from(document.getElementsByTagName('*')).find(candidate => candidate.localName === localName)
  return node?.getAttribute(attribute) || undefined
}

function readUint64(view: DataView, offset: number) {
  const value = view.getBigUint64(offset, true)
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('ZIP 文件过大，无法读取。')
  return Number(value)
}

function findSignature(bytes: Uint8Array, signature: number) {
  for (let index = bytes.length - 4; index >= 0; index--) {
    if (new DataView(bytes.buffer, bytes.byteOffset + index, 4).getUint32(0, true) === signature) return index
  }
  return -1
}

function decodeZipName(bytes: Uint8Array, utf8: boolean) {
  return new TextDecoder(utf8 ? 'utf-8' : 'iso-8859-1').decode(bytes)
}

function zip64Values(extra: Uint8Array, compressedSize: number, size: number, offsetValue: number) {
  if (compressedSize !== 0xffffffff && size !== 0xffffffff && offsetValue !== 0xffffffff) return { compressedSize, size, offset: offsetValue }
  let offset = 0
  while (offset + 4 <= extra.length) {
    const view = new DataView(extra.buffer, extra.byteOffset + offset)
    const extraSize = view.getUint16(2, true)
    if (view.getUint16(0, true) === 0x0001) {
      const data = extra.subarray(offset + 4, offset + 4 + extraSize)
      const dataView = new DataView(data.buffer, data.byteOffset, data.byteLength)
      let cursor = 0
      const read = (needed: boolean) => {
        if (!needed) return undefined
        const value = readUint64(dataView, cursor)
        cursor += 8
        return value
      }
      const nextSize = read(size === 0xffffffff) ?? size
      const nextCompressed = read(compressedSize === 0xffffffff) ?? compressedSize
      const nextOffset = read(offsetValue === 0xffffffff) ?? offsetValue
      return {
        compressedSize: nextCompressed,
        size: nextSize,
        offset: nextOffset,
      }
    }
    offset += 4 + extraSize
  }
  throw Error('缺少 ZIP64 文件信息。')
}

type EpubSource = Blob | Uint8Array<ArrayBuffer>

async function readBlobPart(blob: EpubSource, start: number, end: number) {
  if (blob instanceof Uint8Array) return blob.subarray(start, end)
  return new Uint8Array(await blob.slice(start, end).arrayBuffer())
}

async function readZipEntries(blob: EpubSource) {
  const size = blob instanceof Uint8Array ? blob.byteLength : blob.size
  const tail = await readBlobPart(blob, Math.max(0, size - 65_557), size)
  const eocdOffset = findSignature(tail, ZIP_EOCD)
  if (eocdOffset < 0) throw Error('EPUB 缺少 ZIP 目录。')
  const eocd = new DataView(tail.buffer, tail.byteOffset + eocdOffset)
  let directorySize = eocd.getUint32(12, true)
  let directoryOffset = eocd.getUint32(16, true)
  let entryCount = eocd.getUint16(10, true)
  if (directorySize === 0xffffffff || directoryOffset === 0xffffffff || entryCount === 0xffff) {
    const locatorOffset = findSignature(tail.subarray(0, eocdOffset), ZIP64_LOCATOR)
    if (locatorOffset < 0) throw Error('EPUB 缺少 ZIP64 目录。')
    const locator = new DataView(tail.buffer, tail.byteOffset + locatorOffset)
    const zip64Offset = Number(zip64OffsetFor(locator))
    const zip64 = await readBlobPart(blob, zip64Offset, zip64Offset + 56)
    const zip64View = new DataView(zip64.buffer, zip64.byteOffset)
    if (zip64View.getUint32(0, true) !== ZIP64_EOCD) throw Error('ZIP64 目录无效。')
    entryCount = Number(readUint64(zip64View, 32))
    directorySize = Number(readUint64(zip64View, 40))
    directoryOffset = Number(readUint64(zip64View, 48))
  }
  const directory = await readBlobPart(blob, directoryOffset, directoryOffset + directorySize)
  const entries: ZipEntry[] = []
  let offset = 0
  for (let index = 0; index < entryCount && offset + 46 <= directory.length; index++) {
    const view = new DataView(directory.buffer, directory.byteOffset + offset)
    if (view.getUint32(0, true) !== ZIP_CENTRAL) break
    const flags = view.getUint16(8, true)
    const method = view.getUint16(10, true)
    const compressedSize = view.getUint32(20, true)
    const size = view.getUint32(24, true)
    const nameLength = view.getUint16(28, true)
    const extraLength = view.getUint16(30, true)
    const commentLength = view.getUint16(32, true)
    const name = decodeZipName(directory.subarray(offset + 46, offset + 46 + nameLength), Boolean(flags & 0x800))
    const extra = directory.subarray(offset + 46 + nameLength, offset + 46 + nameLength + extraLength)
    const zip64 = zip64Values(extra, compressedSize, size, view.getUint32(42, true))
    entries.push({
      name: normalizePath(name),
      compressedSize: zip64.compressedSize,
      size: zip64.size,
      offset: zip64.offset,
      method,
      flags,
    })
    offset += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

function zip64OffsetFor(locator: DataView) {
  return locator.getBigUint64(8, true)
}

async function readStreamWithLimit(stream: ReadableStream<Uint8Array>, maxBytes: number) {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw Error('电子书条目超出安全读取上限。')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const output = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return output
}

async function readZipEntry(blob: EpubSource, entry: ZipEntry, maxBytes: number) {
  if (entry.flags & 1) throw Error('加密 EPUB 暂不支持。')
  if (entry.size > maxBytes) throw Error('电子书条目超出安全读取上限。')
  const localHeader = await readBlobPart(blob, entry.offset, entry.offset + 30)
  const view = new DataView(localHeader.buffer, localHeader.byteOffset)
  if (view.getUint32(0, true) !== ZIP_LOCAL) throw Error('ZIP 文件条目无效。')
  const nameLength = view.getUint16(26, true)
  const extraLength = view.getUint16(28, true)
  const bytes = await readBlobPart(blob, entry.offset + 30 + nameLength + extraLength, entry.offset + 30 + nameLength + extraLength + entry.compressedSize)
  if (entry.method === 0) {
    if (bytes.byteLength > maxBytes) throw Error('电子书条目超出安全读取上限。')
    return bytes
  }
  if (entry.method !== 8 || typeof DecompressionStream === 'undefined') throw Error('当前浏览器无法解压 EPUB。')
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return readStreamWithLimit(stream, maxBytes)
}

async function readZipEntryByName(blob: EpubSource, entries: ZipEntry[], name: string, maxBytes: number) {
  const entry = entries.find(candidate => candidate.name === normalizePath(name))
  return entry ? readZipEntry(blob, entry, maxBytes) : undefined
}

function dataUrl(blob: Blob) {
  return new Promise<string | undefined>(resolve => {
    if (typeof FileReader === 'undefined') { resolve(undefined); return }
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : undefined)
    reader.onerror = () => resolve(undefined)
    reader.readAsDataURL(blob)
  })
}

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality: number) {
  return new Promise<Blob | undefined>(resolve => canvas.toBlob(blob => resolve(blob || undefined), type, quality))
}

async function imageDataUrl(blob: Blob) {
  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap | undefined
    try {
      bitmap = await createImageBitmap(blob, { resizeWidth: 360, resizeQuality: 'high' })
      const offscreen = typeof OffscreenCanvas === 'function'
      const canvas = offscreen ? new OffscreenCanvas(bitmap.width, bitmap.height) : document.createElement('canvas')
      if (!offscreen) {
        canvas.width = bitmap.width
        canvas.height = bitmap.height
      }
      const context = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
      if (!context) return undefined
      context.drawImage(bitmap, 0, 0)
      const compressed = 'convertToBlob' in canvas
        ? await canvas.convertToBlob({ type: 'image/jpeg', quality: .82 })
        : await canvasBlob(canvas, 'image/jpeg', .82)
      return compressed ? dataUrl(compressed) : undefined
    } catch {
      return undefined
    } finally {
      bitmap?.close()
    }
  }
  if (typeof document === 'undefined' || typeof Image === 'undefined') return undefined
  return new Promise<string | undefined>(resolve => {
    const image = new Image()
    const url = URL.createObjectURL(blob)
    image.onload = async () => {
      try {
        const ratio = Math.min(1, 360 / image.naturalWidth)
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio))
        canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio))
        const context = canvas.getContext('2d')
        if (!context) { resolve(undefined); return }
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        const compressed = await canvasBlob(canvas, 'image/jpeg', .82)
        resolve(compressed ? await dataUrl(compressed) : canvas.toDataURL('image/jpeg', .82))
      } catch {
        resolve(undefined)
      } finally {
        URL.revokeObjectURL(url)
      }
    }
    image.onerror = () => { URL.revokeObjectURL(url); resolve(undefined) }
    image.src = url
  })
}

async function extractEpub(blob: EpubSource, filename: string, strict = false): Promise<PrivateBookMetadata> {
  const entries = await readZipEntries(blob)
  const containerBytes = await readZipEntryByName(blob, entries, 'META-INF/container.xml', MAX_METADATA_XML_BYTES)
  if (!containerBytes) {
    if (strict) throw Error('无法解析 EPUB 目录结构，已保留原有信息。')
    return mergeEbookMetadata(filename)
  }
  const container = new DOMParser().parseFromString(new TextDecoder().decode(containerBytes), 'application/xml')
  const opfPath = firstAttribute(container, 'rootfile', 'full-path')
  if (!opfPath) {
    if (strict) throw Error('无法读取 EPUB 元数据索引，已保留原有信息。')
    return mergeEbookMetadata(filename)
  }
  const decodedOpfPath = decodeURIComponent(opfPath)
  const opfBytes = await readZipEntryByName(blob, entries, decodedOpfPath, MAX_METADATA_XML_BYTES)
  if (!opfBytes) {
    if (strict) throw Error('无法读取 EPUB 元数据文件，已保留原有信息。')
    return mergeEbookMetadata(filename)
  }
  const opf = new DOMParser().parseFromString(new TextDecoder().decode(opfBytes), 'application/xml')
  const opfDirectory = decodedOpfPath.split('/').slice(0, -1).join('/')
  const items = Array.from(opf.getElementsByTagName('*'))
    .filter(node => node.localName === 'item')
    .map(node => ({
      id: node.getAttribute('id') || '',
      href: node.getAttribute('href') || '',
      mediaType: node.getAttribute('media-type') || '',
      properties: node.getAttribute('properties') || '',
    }))
  const byId = new Map(items.map(item => [item.id, item]))
  const coverMeta = Array.from(opf.getElementsByTagName('*')).find(node => node.localName === 'meta' && node.getAttribute('name')?.toLowerCase() === 'cover')
  const coverItem = items.find(item => item.properties.split(/\s+/).includes('cover-image'))
    || (coverMeta?.getAttribute('content') ? byId.get(coverMeta.getAttribute('content')!) : undefined)
    || items.find(item => item.mediaType.startsWith('image/') && (/cover/i.test(item.id) || /cover/i.test(item.href)))
  let cover: string | undefined
  if (coverItem) {
    try {
      const imageBytes = await readZipEntryByName(blob, entries, resolvePath(opfDirectory, coverItem.href), MAX_COVER_IMAGE_BYTES)
      if (imageBytes) cover = await imageDataUrl(new Blob([imageBytes], { type: coverItem.mediaType }))
    } catch { /* Skip oversized or unreadable cover images without failing book metadata extraction. */ }
  }
  return mergeEbookMetadata(filename, {
    title: firstText(opf, 'title'),
    creator: firstText(opf, 'creator'),
    publisher: firstText(opf, 'publisher'),
    year: normalizeYear(firstText(opf, 'date')),
    summary: cleanDescription(firstText(opf, 'description')),
    cover,
    extractedVersion: ebookMetadataVersion,
  })
}

function usefulPdfText(value: unknown) {
  if (typeof value !== 'string') return undefined
  const clean = value.replace(/\s+/g, ' ').trim()
  if (!clean || /^(?:untitled|microsoft\s+word|adobe\s+acrobat|pdf)$/i.test(clean)) return undefined
  if (!/[\p{L}\p{N}]/u.test(clean)) return undefined
  return clean
}

async function extractPdf(blob: Blob, filename: string): Promise<PrivateBookMetadata> {
  const { openPdfDocument } = await import('./pdf-runtime.ts')
  const task = openPdfDocument(blob)
  try {
    const document = await task.promise
    const metadata = await document.getMetadata().catch(() => undefined)
    const info = metadata?.info as Record<string, unknown> | undefined
    const page = await document.getPage(1)
    try {
      const original = page.getViewport({ scale: 1 })
      const scale = Math.min(1, 360 / original.width)
      const viewport = page.getViewport({ scale })
      const canvas = typeof globalThis.document?.createElement === 'function' ? globalThis.document.createElement('canvas') : undefined
      let cover: string | undefined
      if (canvas) {
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)
        const context = canvas.getContext('2d')
        if (context) {
          await page.render({ canvas, viewport }).promise
          const compressed = await canvasBlob(canvas, 'image/jpeg', .82)
          cover = compressed ? await dataUrl(compressed) : canvas.toDataURL('image/jpeg', .82)
        }
      }
      return mergeEbookMetadata(filename, {
        title: usefulPdfText(info?.Title),
        creator: usefulPdfText(info?.Author),
        cover,
        extractedVersion: ebookMetadataVersion,
      })
    } finally {
      page.cleanup()
    }
  } finally {
    await task.destroy().catch(() => {})
  }
}

function formatMobiAuthor(author: unknown): string | undefined {
  if (typeof author === 'string') return author.trim() || undefined
  if (!Array.isArray(author)) return undefined
  const names = author
    .map(item => typeof item === 'string' ? item.trim() : typeof item === 'object' && item && 'name' in item && typeof item.name === 'string' ? item.name.trim() : '')
    .filter(Boolean)
  return names.length ? names.join(' / ') : undefined
}

async function extractMobi(blob: Blob, filename: string, strict = false): Promise<PrivateBookMetadata> {
  const { extractMobiBookMetadata } = await import('./foliate-runtime.ts')
  const { metadata, getCover } = await extractMobiBookMetadata(blob)
  let cover: string | undefined
  try {
    const coverBlob = await getCover()
    if (coverBlob && coverBlob.size > 0 && coverBlob.size <= MAX_COVER_IMAGE_BYTES) {
      cover = await imageDataUrl(coverBlob)
    }
  } catch { /* Skip unreadable MOBI cover images without failing book metadata extraction. */ }
  const title = typeof metadata.title === 'string' ? metadata.title.trim() || undefined : undefined
  const publisher = typeof metadata.publisher === 'string' ? metadata.publisher.trim() || undefined : undefined
  if (strict && !title && !metadata.author && !cover) {
    throw Error('无法解析 MOBI / AZW3 内置信息，已保留原有信息。')
  }
  return mergeEbookMetadata(filename, {
    title,
    creator: formatMobiAuthor(metadata.author),
    publisher,
    year: normalizeYear(metadata.published),
    summary: cleanDescription(metadata.description),
    cover,
    extractedVersion: ebookMetadataVersion,
  })
}

export async function extractPrivateBookMetadata(
  blob: Blob,
  filename: string,
  format: EbookFormat,
  bytes?: ArrayBuffer,
  options?: { strict?: boolean },
) {
  const strict = Boolean(options?.strict)
  const fallback = mergeEbookMetadata(filename)
  try {
    if (format === 'pdf') return await extractPdf(blob, filename)
    if (format === 'mobi') return await extractMobi(blob, filename, strict)
    return await extractEpub(bytes ? new Uint8Array(bytes) : blob, filename, strict)
  } catch (cause) {
    if (strict) {
      throw cause instanceof Error && /已保留原有信息|超出安全读取上限|加密/.test(cause.message)
        ? cause
        : Error('无法解析该电子书的内置信息，已保留原有资料。')
    }
    return fallback
  }
}
