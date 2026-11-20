interface CoverFrame {
  source?: [number, number]
  crop?: [number, number, number, number]
  position?: string
}

/** Display viewports in original pixels. The source covers remain unchanged. */
export const coverFrames: Record<string, CoverFrame> = {
  'book-4c4748f2a46c8e': { source: [396, 612], crop: [0, 26, 396, 560] },
  'book-7900673ffd69b8': { source: [536, 850], crop: [0, 0, 536, 825] },
  'book-f40e7838fc1eb1': { source: [600, 418], crop: [306, 0, 294, 418] },
  'book-5d02da4f05420a': { source: [600, 600], crop: [195, 240, 255, 338] },
  'book-d9012b98af31e2': { source: [600, 600], crop: [224, 40, 357, 523] },
  'book-8c8a83cd8f32c3': { position: 'right top' },
  'book-ed2efb5b6f39e3': { source: [600, 600], crop: [101, 28, 448, 544] },
}
