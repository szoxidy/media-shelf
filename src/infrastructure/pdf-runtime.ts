import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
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

function assetDirectory(files: Record<string, string>) {
  const first = Object.values(files)[0]
  return first ? new URL('.', new URL(first, location.href)).href : undefined
}

export function openPdfDocument(data: Uint8Array): PDFDocumentLoadingTask {
  return getDocument({
    data,
    cMapUrl: assetDirectory(cmaps),
    cMapPacked: true,
    standardFontDataUrl: assetDirectory(standardFonts),
    wasmUrl: assetDirectory(decoders),
    useSystemFonts: true,
  })
}
