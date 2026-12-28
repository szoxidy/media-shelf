export type PageLayout = 'auto' | 'single' | 'double'

export function scrollProgress({ scrollHeight, clientHeight, scrollTop }: Pick<HTMLElement, 'scrollHeight' | 'clientHeight' | 'scrollTop'>) {
  const distance = scrollHeight - clientHeight
  return distance <= 0 ? 1 : Math.min(1, Math.max(0, scrollTop / distance))
}

export function scrollChapter(spine: { href: string; linear?: boolean }[], index: number) {
  const linear = spine.flatMap((item, i) => item.linear === false ? [] : [i])
  const indices = linear.length ? linear : spine.map((_, i) => i)
  const position = indices.indexOf(index)
  const before = position >= 0 ? position : indices.filter(i => i < index).length
  const prev = indices[before - 1]
  const next = indices[position >= 0 ? position + 1 : before]
  return {
    prev: prev === undefined ? undefined : spine[prev].href,
    next: next === undefined ? undefined : spine[next].href,
    position: position < 0 ? `${index + 1} / ${spine.length}` : `${position + 1} / ${indices.length}`,
  }
}

export function comfortableTypography(width: number) {
  return {
    fontSize: width <= 600 ? 18 : 20,
    lineHeight: width <= 600 ? 1.75 : 1.8,
    margin: width <= 360 ? 16 : width <= 600 ? 20 : 48,
    fontWeight: 400,
    indent: true,
  }
}

export function effectiveReaderMargin(margin: number, viewportWidth: number, doublePage: boolean) {
  const column = doublePage ? viewportWidth / 2 : viewportWidth
  const maxMargin = column > 0 ? Math.max(12, Math.floor((column - 210) * 0.2)) : margin
  return Math.max(12, Math.min(Math.round(margin), maxMargin))
}

export function epubColumnGap(margin: number, viewportWidth: number, doublePage: boolean) {
  return effectiveReaderMargin(margin, viewportWidth, doublePage) * 2
}

export function usesDoublePage(layout: PageLayout, width: number, flow: string) {
  if (flow !== 'paginated' || layout === 'single') return false
  return layout === 'double' ? width >= 640 : width >= 760
}

export function adjacentPdfPage(page: number, total: number, spread: boolean, direction: 'next' | 'prev') {
  return Math.max(1, Math.min(total, page + (direction === 'next' ? 1 : -1) * (spread ? 2 : 1)))
}

export function normalizePdfPage(value: string | null, total: number) {
  const page = Number(value)
  return Number.isFinite(page) ? Math.max(1, Math.min(total, Math.trunc(page))) : 1
}

export function formatEpubPageRange(startPage: number, endPage: number, sameSection: boolean, doublePage: boolean) {
  return doublePage && sameSection && endPage !== startPage ? `${startPage} – ${endPage}` : String(startPage)
}

export function safeChapterProgress(endPage: number, totalPages: number) {
  if (!Number.isFinite(endPage) || !Number.isFinite(totalPages) || totalPages <= 0) return 0
  return Math.max(0, Math.min(1, endPage / totalPages))
}
