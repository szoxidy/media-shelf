import type { FoliateBook, FoliateViewElement } from '../vendor/foliate-js/foliate-js.d.ts'
import { sanitizeEpubDocument } from './epub-dom.ts'

/** Conditional polyfill for iOS 16 Safari / older WebViews that lack Object/Map.groupBy. */
export function ensureFoliateCompat() {
  const objectCtor = Object as typeof Object & {
    groupBy?: <T, K extends PropertyKey>(items: Iterable<T>, keyFn: (item: T, index: number) => K) => Record<PropertyKey, T[]>
  }
  if (typeof objectCtor.groupBy !== 'function') {
    Object.defineProperty(Object, 'groupBy', {
      configurable: true,
      writable: true,
      value<T, K extends PropertyKey>(items: Iterable<T>, keyFn: (item: T, index: number) => K) {
        const result: Record<PropertyKey, T[]> = Object.create(null)
        let index = 0
        for (const item of items) {
          const key = keyFn(item, index++)
          ;(result[key] ??= []).push(item)
        }
        return result
      },
    })
  }
  const mapCtor = Map as typeof Map & {
    groupBy?: <T, K>(items: Iterable<T>, keyFn: (item: T, index: number) => K) => Map<K, T[]>
  }
  if (typeof mapCtor.groupBy !== 'function') {
    Object.defineProperty(Map, 'groupBy', {
      configurable: true,
      writable: true,
      value<T, K>(items: Iterable<T>, keyFn: (item: T, index: number) => K) {
        const result = new Map<K, T[]>()
        let index = 0
        for (const item of items) {
          const key = keyFn(item, index++)
          const bucket = result.get(key)
          if (bucket) bucket.push(item)
          else result.set(key, [item])
        }
        return result
      },
    })
  }
}

/** Pure-JS SHA-1 fallback for IDPF font deobfuscation when crypto.subtle is absent on non-HTTPS origins. */
export function sha1Fallback(bytes: Uint8Array): Uint8Array {
  const bitLen = bytes.length * 8
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLen)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)

  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0
  const w = new Uint32Array(80)
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false)
    for (let i = 16; i < 80; i++) {
      const n = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]
      w[i] = (n << 1) | (n >>> 31)
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4
    for (let i = 0; i < 80; i++) {
      const f = i < 20 ? ((b & c) | (~b & d)) : i < 40 ? (b ^ c ^ d) : i < 60 ? ((b & c) | (b & d) | (c & d)) : (b ^ c ^ d)
      const k = i < 20 ? 0x5a827999 : i < 40 ? 0x6ed9eba1 : i < 60 ? 0x8f1bbcdc : 0xca62c1d6
      const temp = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) >>> 0
      e = d; d = c; c = ((b << 30) | (b >>> 2)) >>> 0; b = a; a = temp
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0
  }
  const out = new Uint8Array(20)
  const outView = new DataView(out.buffer)
  outView.setUint32(0, h0, false); outView.setUint32(4, h1, false); outView.setUint32(8, h2, false)
  outView.setUint32(12, h3, false); outView.setUint32(16, h4, false)
  return out
}

export async function sha1Digest(input: string): Promise<Uint8Array> {
  const data = new TextEncoder().encode(input)
  if (globalThis.crypto?.subtle?.digest) {
    return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-1', data))
  }
  return sha1Fallback(data)
}

const MARKUP_TYPES = new Set(['text/html', 'application/xhtml+xml', 'image/svg+xml'])

export function sanitizeBookMarkup(markup: string, mimeType: string): { data: string; type: string } {
  if (!MARKUP_TYPES.has(mimeType)) return { data: markup, type: mimeType }
  const parser = new DOMParser()
  let type = mimeType as DOMParserSupportedType
  let doc = parser.parseFromString(markup, type)
  if (type === 'application/xhtml+xml' && (doc.querySelector('parsererror') || !doc.documentElement?.namespaceURI)) {
    type = 'text/html'
    doc = parser.parseFromString(markup, type)
  }
  sanitizeEpubDocument(doc)
  if (type === 'text/html') {
    return { data: `<!doctype html>${doc.documentElement.outerHTML}`, type }
  }
  return { data: new XMLSerializer().serializeToString(doc), type }
}

export function attachBookSecurity(book: FoliateBook) {
  const target = book.transformTarget
  if (!target) return
  target.addEventListener('load', (event: Event) => {
    const detail = (event as CustomEvent<{ isScript?: boolean; allow: boolean }>).detail
    if (detail?.isScript) detail.allow = false
  })
  target.addEventListener('data', (event: Event) => {
    const detail = (event as CustomEvent<{ data: unknown; type: string }>).detail
    if (!detail || !MARKUP_TYPES.has(detail.type)) return
    const type = detail.type
    const pending = Promise.resolve(detail.data).then(raw => {
      if (typeof raw !== 'string') return { data: raw, type }
      return sanitizeBookMarkup(raw, type)
    })
    detail.data = pending.then(result => result.data)
    detail.type = pending.then(result => result.type) as unknown as string
  })
}

export async function openFoliateBook(blob: Blob): Promise<{ book: FoliateBook; view: FoliateViewElement }> {
  ensureFoliateCompat()
  const { makeBook } = await import('../vendor/foliate-js/view.js')
  const book = await makeBook(blob, { sha1: sha1Digest })
  attachBookSecurity(book)
  const view = document.createElement('foliate-view') as FoliateViewElement
  return { book, view }
}

export async function extractMobiBookMetadata(blob: Blob) {
  ensureFoliateCompat()
  const [{ MOBI }, { unzlibSync }] = await Promise.all([
    import('../vendor/foliate-js/mobi.js'),
    import('../vendor/foliate-js/vendor/fflate.js'),
  ])
  return new MOBI({ unzlib: unzlibSync }).openMetadata(blob)
}
