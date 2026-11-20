import rawLibrary from '../data/media.json'
import { createBookCatalog } from './domain/book-display.ts'
import { normalizeMedia } from './domain/library.ts'

export const publicItems = normalizeMedia(rawLibrary)
export const bookCatalog = createBookCatalog(publicItems)
