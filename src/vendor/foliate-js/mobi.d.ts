import type { FoliateBook } from './foliate-js.d.ts'

export declare function isMOBI(file: Blob): Promise<boolean>

export declare class MOBI {
  constructor(opts: { unzlib: (data: Uint8Array) => Uint8Array })
  open(file: Blob): Promise<FoliateBook>
  openMetadata(file: Blob): Promise<{
    metadata: NonNullable<FoliateBook['metadata']>
    getCover: () => Promise<Blob | undefined>
  }>
}
