import type { FoliateBook, FoliateRelocateDetail, FoliateRenderer, FoliateViewElement } from './foliate-js.d.ts'

export declare class View extends HTMLElement implements FoliateViewElement {
  book?: FoliateBook
  renderer?: FoliateRenderer
  isFixedLayout: boolean
  lastLocation?: FoliateRelocateDetail | null
  open(book: FoliateBook | File | Blob): Promise<void>
  close(): void
  init(options: { lastLocation?: string; showTextStart?: boolean }): Promise<void>
  goTo(target: string | number | { fraction: number }): Promise<unknown>
  prev(distance?: number): Promise<void>
  next(distance?: number): Promise<void>
  resolveNavigation(target: string | number): { index: number; anchor?: (doc: Document) => Element | Range | number | null } | undefined
  getCFI(index: number, range?: Range | null): string
}

export declare function makeBook(
  file: Blob | File,
  opts?: { sha1?: (input: string) => Promise<Uint8Array> | Uint8Array },
): Promise<FoliateBook>
