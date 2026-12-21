import type { MediaItem } from './library.ts'
import type { PrivateBook } from './ebook-file.ts'
import { privateBookEntryId } from './library.ts'

export const normalizeBookText = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

export interface BookEdition {
  book: PrivateBook
  item?: MediaItem
  title: string
  edition?: { label: string; detail: string }
}

const shortSubtitle = (item: MediaItem) => item.subtitle?.replace(/ 语言版 · Release .+$/, '').trim()

export function createBookCatalog(items: MediaItem[]) {
  const books = items.filter(item => item.kind === 'book')
  const byId = new Map(books.map(item => [item.id, item]))
  const byTitle = new Map<string, MediaItem[]>()
  const names = books.map(item => {
    const group = byTitle.get(item.title)
    if (group) group.push(item)
    else byTitle.set(item.title, [item])
    return { item, title: normalizeBookText(item.title), subtitle: normalizeBookText(item.subtitle ?? '') }
  }).filter(name => name.title).sort((a, b) => b.title.length - a.title.length)

  function editionLabel(item: MediaItem, filename: string): BookEdition['edition'] {
    const others = byTitle.get(item.title)?.filter(other => other.id !== item.id)
    if (!others?.length) return
    const label = shortSubtitle(item)
    if (label && others.every(other => shortSubtitle(other) !== label)) return { label, detail: item.subtitle! }
    if (item.year && others.every(other => other.year !== item.year)) return { label: `书目年份 ${item.year}`, detail: filename }
    return { label: filename, detail: filename }
  }

  function describe(book: PrivateBook): BookEdition {
    let item = book.entryId ? byId.get(book.entryId) : undefined
    let sharedTitle: string | undefined
    if (!item) {
      const filename = normalizeBookText(book.filename)
      const matches = names.filter(name => filename.includes(name.title))
      const longestTitle = matches[0]?.title.length
      const editions = matches.filter(name => name.title.length === longestTitle)
      if (editions.length && editions.every(name => name.item.title === editions[0].item.title)) {
        sharedTitle = editions[0].item.title
      }
      // A missing explicit association must not start pointing to a different work.
      if (!book.entryId) {
        const candidates = editions.length === 1 ? editions : editions.filter(name => name.subtitle && filename.includes(name.subtitle))
        if (candidates.length === 1) item = candidates[0].item
      }
    }
    const metadata = book.metadata
    const fallbackTitle = metadata?.title || sharedTitle || book.filename.replace(/\.(epub|pdf)$/i, '').split(/[（(]/)[0].trim()
    const displayItem = metadata
      ? {
          ...(item || { id: privateBookEntryId(book.id), kind: 'book' as const, status: 'unmarked' as const, tags: [] }),
          title: metadata.title || item?.title || fallbackTitle,
          subtitle: metadata.subtitle || item?.subtitle,
          creator: metadata.creator || item?.creator,
          publisher: metadata.publisher || item?.publisher,
          year: metadata.year || item?.year,
          summary: metadata.summary || item?.summary,
          cover: metadata.cover || item?.cover,
          tags: metadata.tags || item?.tags || [],
        } satisfies MediaItem
      : item
    return {
      book, item: displayItem,
      title: displayItem?.title ?? fallbackTitle,
      edition: item && editionLabel(item, book.filename),
    }
  }
  return { find: (id: unknown) => typeof id === 'string' ? byId.get(id) : undefined, describe }
}

/** Used when opening a public work. Direct reader links always address the original file ID. */
export function preferredCopy(editions: BookEdition[], entryId: string): PrivateBook | undefined {
  const available = editions.filter(({ book, item }) => !book.trashed && item?.id === entryId)
    .map(({ book }) => book)
  const linked = available.filter(book => book.entryId === entryId)
  const candidates = linked.length ? linked : available
  return candidates.sort((a, b) => b.addedAt.localeCompare(a.addedAt) || a.id.localeCompare(b.id))[0]
}

export function filterBookEditions(editions: BookEdition[], options: { query: string; trashed: boolean }) {
  const search = normalizeBookText(options.query)
  return editions
    .filter(({ book, title }) => Boolean(book.trashed) === options.trashed && normalizeBookText(`${book.filename} ${title}`).includes(search))
    .sort((first, second) => first.title.localeCompare(second.title, 'zh-Hans-CN'))
}
