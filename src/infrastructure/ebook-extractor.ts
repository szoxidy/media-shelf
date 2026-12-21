import JSZip from 'jszip'
import { cleanEbookFilename, cleanDescription, mergeEbookMetadata, normalizeCreator, normalizeYear, ebookMetadataVersion } from '../domain/ebook-metadata.ts'
import type { EbookFormat, PrivateBookMetadata } from '../domain/ebook-file.ts'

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
  const nodes = [...document.getElementsByTagName('*')].filter(node => node.localName === localName)
  return nodes[0]?.textContent?.trim() || undefined
}

function firstAttribute(document: Document, localName: string, attribute: string) {
  const node = [...document.getElementsByTagName('*')].find(candidate => candidate.localName === localName)
  return node?.getAttribute(attribute) || undefined
}

function imageDataUrl(blob: Blob, maxWidth: number, quality: number) {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return Promise.resolve(undefined)
  return new Promise<string | undefined>(resolve => {
    const image = new Image()
    const url = URL.createObjectURL(blob)
    const finish = (value?: string) => { URL.revokeObjectURL(url); resolve(value) }
    image.onload = () => {
      const ratio = Math.min(1, maxWidth / image.naturalWidth)
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio))
      const context = canvas.getContext('2d')
      if (!context) { finish(); return }
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      finish(canvas.toDataURL('image/jpeg', quality))
    }
    image.onerror = () => finish()
    image.src = url
  })
}

async function extractEpub(blob: Blob, filename: string): Promise<PrivateBookMetadata> {
  const fallback = cleanEbookFilename(filename)
  const zip = await JSZip.loadAsync(await blob.arrayBuffer())
  const containerFile = zip.file('META-INF/container.xml')
  if (!containerFile) return mergeEbookMetadata(filename)
  const container = new DOMParser().parseFromString(await containerFile.async('text'), 'application/xml')
  const opfPath = firstAttribute(container, 'rootfile', 'full-path')
  if (!opfPath) return mergeEbookMetadata(filename)
  const opfFile = zip.file(decodeURIComponent(opfPath))
  if (!opfFile) return mergeEbookMetadata(filename)
  const opf = new DOMParser().parseFromString(await opfFile.async('text'), 'application/xml')
  const opfDirectory = decodeURIComponent(opfPath).split('/').slice(0, -1).join('/')
  const items = [...opf.getElementsByTagName('*')]
    .filter(node => node.localName === 'item')
    .map(node => ({
      id: node.getAttribute('id') || '',
      href: node.getAttribute('href') || '',
      mediaType: node.getAttribute('media-type') || '',
      properties: node.getAttribute('properties') || '',
    }))
  const byId = new Map(items.map(item => [item.id, item]))
  const coverMeta = [...opf.getElementsByTagName('*')].find(node => node.localName === 'meta' && node.getAttribute('name')?.toLowerCase() === 'cover')
  const coverItem = items.find(item => item.properties.split(/\s+/).includes('cover-image'))
    || (coverMeta?.getAttribute('content') ? byId.get(coverMeta.getAttribute('content')!) : undefined)
    || items.find(item => item.mediaType.startsWith('image/') && (/cover/i.test(item.id) || /cover/i.test(item.href)))
  let cover: string | undefined
  if (coverItem) {
    const image = zip.file(resolvePath(opfDirectory, coverItem.href))
    if (image) cover = await imageDataUrl(await image.async('blob'), 360, .84)
  }
  return mergeEbookMetadata(filename, {
    title: firstText(opf, 'title') || fallback.title,
    creator: firstText(opf, 'creator') || fallback.creator,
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
  const fallback = cleanEbookFilename(filename)
  const { openPdfDocument } = await import('./pdf-runtime.ts')
  const task = openPdfDocument(new Uint8Array(await blob.arrayBuffer()))
  const document = await task.promise
  try {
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
          cover = canvas.toDataURL('image/jpeg', .84)
        }
      }
      return mergeEbookMetadata(filename, {
        title: usefulPdfText(info?.Title) || fallback.title,
        creator: normalizeCreator(usefulPdfText(info?.Author)) || fallback.creator,
        cover,
        extractedVersion: ebookMetadataVersion,
      })
    } finally {
      page.cleanup()
    }
  } finally {
    const destroy = (document as unknown as { destroy?: () => Promise<void> }).destroy
    if (destroy) await destroy.call(document)
    else await task.destroy().catch(() => {})
  }
}

export async function extractPrivateBookMetadata(blob: Blob, filename: string, format: EbookFormat) {
  const fallback = mergeEbookMetadata(filename)
  try {
    return format === 'epub' ? await extractEpub(blob, filename) : await extractPdf(blob, filename)
  } catch {
    return fallback
  }
}
