import { getDocument, GlobalWorkerOptions, PDFDataRangeTransport, PDFWorker } from 'pdfjs-dist'
import type { PDFDocumentLoadingTask } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

const cmaps = import.meta.glob<string>('/node_modules/pdfjs-dist/cmaps/*.bcmap', {
  eager: true,
  query: '?url',
  import: 'default',
})
const standardFonts = import.meta.glob<string>('/node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}', {
  eager: true,
  query: '?url',
  import: 'default',
})
const decoders = import.meta.glob<string>('/node_modules/pdfjs-dist/wasm/*.{wasm,js}', {
  eager: true,
  query: '?url',
  import: 'default',
})

GlobalWorkerOptions.workerSrc = workerUrl

let sharedWorker: PDFWorker | undefined

function getSharedWorker() {
  sharedWorker ||= new PDFWorker()
  return sharedWorker
}

export class BlobRangeTransport extends PDFDataRangeTransport {
  private aborted = false

  constructor(private readonly blob: Blob) {
    super(blob.size, null, false)
  }

  override requestDataRange(begin: number, end: number) {
    if (this.aborted) return
    const finish = async () => {
      const chunk = new Uint8Array(await this.blob.slice(begin, end).arrayBuffer())
      if (!this.aborted) this.onDataRange(begin, chunk)
    }
    void finish()
  }

  override abort() {
    this.aborted = true
  }
}

function assetDirectory(files: Record<string, string>) {
  const first = Object.values(files)[0]
  return first ? new URL('.', new URL(first, location.href)).href : undefined
}

export function openPdfDocument(source: Blob | Uint8Array): PDFDocumentLoadingTask {
  const blob = source instanceof Blob ? source : undefined
  const range = blob ? new BlobRangeTransport(blob) : undefined
  return getDocument({
    ...(range ? { range, length: (source as Blob).size, rangeChunkSize: 65_536 } : { data: source as Uint8Array }),
    worker: getSharedWorker(),
    cMapUrl: assetDirectory(cmaps),
    cMapPacked: true,
    standardFontDataUrl: assetDirectory(standardFonts),
    wasmUrl: assetDirectory(decoders),
    useSystemFonts: true,
  })
}
