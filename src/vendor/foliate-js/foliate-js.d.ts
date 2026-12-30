export interface FoliateTocItem {
  id?: number | string
  href: string
  label: string
  subitems?: FoliateTocItem[]
}

export interface FoliateSection {
  id: string | number
  linear?: string
  size?: number
  cfi?: string
  load?: () => Promise<string>
  unload?: () => void
  createDocument?: () => Promise<Document>
  resolveHref?: (href: string) => string
}

export interface FoliateBook {
  sections: FoliateSection[]
  toc?: FoliateTocItem[]
  dir?: string
  rendition?: { layout?: string; spread?: string }
  metadata?: {
    title?: string | Record<string, string>
    author?: string | Array<string | { name?: string | Record<string, string> }>
    publisher?: string | { name?: string | Record<string, string> }
    published?: string
    description?: string
    subject?: Array<string | { name?: string | Record<string, string> }>
  }
  transformTarget?: EventTarget
  resolveHref: (href: string) => { index: number; anchor?: (doc: Document) => Element | Range | number | null } | Promise<{ index: number; anchor?: (doc: Document) => Element | Range | number | null } | undefined> | null | undefined
  resolveCFI?: (cfi: string) => { index: number; anchor?: (doc: Document) => Element | Range | null }
  splitTOCHref?: (href: string) => [string | number, unknown] | [] | Promise<[string | number, unknown] | []>
  getTOCFragment?: (doc: Document, fragment: unknown) => Element | null
  isExternal?: (uri: string) => boolean
  getCover?: () => Promise<Blob | null | undefined>
  destroy?: () => void
}

export interface FoliateRelocateDetail {
  fraction?: number
  section?: { current: number; total: number }
  location?: { current: number; next: number; total: number }
  tocItem?: FoliateTocItem | null
  cfi?: string
  range?: Range | null
}

export interface FoliateRenderer extends HTMLElement {
  readonly scrolled?: boolean
  readonly page?: number
  readonly pages?: number
  readonly size?: number
  readonly viewSize?: number
  readonly start?: number
  readonly end?: number
  readonly atStart?: boolean
  readonly atEnd?: boolean
  render?: () => void
  syncLocation?: () => void
  setStyles?: (styles: string | [string, string]) => void
  getContents: () => Array<{ doc: Document; index?: number }>
  prevSection?: () => Promise<void>
  nextSection?: () => Promise<void>
  scrollToAnchor?: (anchor: number | Range | Element, select?: boolean) => Promise<void>
  goTo: (target: unknown) => Promise<void>
  prev: (distance?: number) => Promise<void>
  next: (distance?: number) => Promise<void>
  destroy: () => void
}

export interface FoliateViewElement extends HTMLElement {
  book?: FoliateBook
  renderer?: FoliateRenderer
  isFixedLayout: boolean
  lastLocation?: FoliateRelocateDetail | null
  open: (book: FoliateBook | File | Blob) => Promise<void>
  close: () => void
  init: (options: { lastLocation?: string; showTextStart?: boolean }) => Promise<void>
  goTo: (target: string | number | { fraction: number }) => Promise<unknown>
  prev: (distance?: number) => Promise<void>
  next: (distance?: number) => Promise<void>
  resolveNavigation: (target: string | number) => { index: number; anchor?: (doc: Document) => Element | Range | number | null } | undefined
  getCFI: (index: number, range?: Range | null) => string
}
