import type { NavItem } from 'epubjs/types/navigation'

/** epub.js uses "epub" for URL requests and "binary" for local ZIP bytes. */
export async function openLocalEpub<T>(book: { open: (input: ArrayBuffer, mode: string) => Promise<T> }, file: Blob): Promise<T> {
  return book.open(await file.arrayBuffer(), 'binary')
}

/** Some EPUB navigation files include the ZIP root instead of an OPF-relative href. */
export function normalizeEpubNavigation(items: NavItem[], packageDirectory: string, hasSection: (href: string) => boolean): NavItem[] {
  const root = packageDirectory.replace(/^\/+|\/+$/g, '')
  return items.map(item => {
    let decoded = item.href
    try { decoded = decodeURI(item.href) }
    catch { /* Keep an invalid URI unchanged so its chapter can still report an error. */ }
    const path = decoded.replace(/^\/+/, '')
    const relative = root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path
    const href = [item.href, decoded, relative].find(hasSection) ?? item.href
    return { ...item, href, subitems: item.subitems && normalizeEpubNavigation(item.subitems, packageDirectory, hasSection) }
  })
}
