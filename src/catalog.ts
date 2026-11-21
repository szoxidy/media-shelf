import rawLibrary from '../data/media.json'
import rawExamples from '../data/examples.json'
import { createBookCatalog } from './domain/book-display.ts'
import { normalizeMedia } from './domain/library.ts'

export const publicItems = normalizeMedia(rawLibrary)
export const exampleItems = normalizeMedia({ items: rawExamples })
export const bookCatalog = createBookCatalog(publicItems)
