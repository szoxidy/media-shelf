export type EbookFormat = 'pdf' | 'epub' | 'mobi'

export function isFoliateFormat(format?: EbookFormat | null): format is 'epub' | 'mobi' {
  return format === 'epub' || format === 'mobi'
}

export const editableBookMetadataFields = ['title', 'subtitle', 'creator', 'publisher', 'year', 'summary', 'cover', 'tags'] as const
export type EditableBookMetadataField = (typeof editableBookMetadataFields)[number]

export interface PrivateBookMetadata {
  title?: string
  subtitle?: string
  creator?: string
  publisher?: string
  year?: string
  summary?: string
  cover?: string
  tags?: string[]
  manualFields?: EditableBookMetadataField[]
  extractedVersion?: number
}

export interface PrivateBook {
  id: string
  filename: string
  format: EbookFormat
  size: number
  blob: Blob
  addedAt: string
  entryId: string | null
  trashed: boolean
  metadata?: PrivateBookMetadata
}

export const maxFileBytes = 100 * 1024 * 1024

export function validateFileHeader(name: string, bytes: ArrayBuffer): EbookFormat {
  const ext = name.split('.').pop()?.toLowerCase()
  const format: EbookFormat | undefined = ext === 'pdf'
    ? 'pdf'
    : ext === 'epub'
      ? 'epub'
      : ext === 'mobi' || ext === 'azw' || ext === 'azw3'
        ? 'mobi'
        : undefined
  if (!format) {
    throw Error('暂仅支持 EPUB、MOBI、AZW3 或 PDF 格式。')
  }
  if (!bytes.byteLength || bytes.byteLength > maxFileBytes) throw Error('文件应大于 0，且不超过 100 MB。')
  const header = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 1024))
  const valid = format === 'pdf'
    ? new TextDecoder().decode(header).includes('%PDF-')
    : format === 'epub'
      ? header[0] === 0x50 && header[1] === 0x4b && header[2] === 3 && header[3] === 4
      : header.byteLength >= 68 && new TextDecoder().decode(header.subarray(60, 68)) === 'BOOKMOBI'
  if (!valid) throw Error('文件内容与扩展名不符，请选择有效的电子书。')
  return format
}
