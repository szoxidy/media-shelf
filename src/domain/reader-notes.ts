/** Resolve inside the EPUB only; external links keep their original behavior. */
export function noteTarget(href: string, chapter: string) {
  if (!href.includes('#') || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) return null
  try {
    const target = new URL(href, `https://epub.invalid/${chapter}`)
    if (!target.hash) return null
    return { path: decodeURIComponent(target.pathname.slice(1)), id: decodeURIComponent(target.hash.slice(1)) }
  } catch { return null }
}

export function noteLabel(text: string, fallback: number) {
  const visible = text.normalize('NFKC').replace(/[\s\[\]【】()（）]/g, '').replace(/^注释?/, '')
  if (/^(?:\d{1,4}|[*†‡§])$/.test(visible)) return visible
  return String(fallback)
}

export function prepareNoteReferences(document: Document, chapter: string) {
  const labels = new Map<string, string>()
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const href = link.getAttribute('href')!
    const type = link.getAttributeNS('http://www.idpf.org/2007/ops', 'type') || link.getAttribute('epub:type') || ''
    const backlink = /\bbacklink\b/.test(type) || link.getAttribute('role') === 'doc-backlink'
      || /#(?:footnote|note|fn)[-_]?(?:ref|back)/i.test(href)
      || /^notef\d+$/i.test(link.id) && /#note\d+$/i.test(href)
    if (backlink) continue
    const explicit = /\bnoteref\b/.test(type) || link.matches('.footnote, .noteref, [role="doc-noteref"]')
    if (!explicit && !/#(?:footnote|note|fn)[\w-]*\d/i.test(href)) continue
    const target = noteTarget(href, chapter)
    if (!target) continue
    const text = link.textContent?.trim() || link.querySelector('img')?.getAttribute('alt') || ''
    // A backlink or a link to a whole notes section is not an inline marker.
    if (!explicit && !link.querySelector('img') && text.length > 12) continue
    const key = `${target.path}#${target.id}`
    const label = labels.get(key) || noteLabel(text, labels.size + 1)
    labels.set(key, label)
    link.classList.add('reader-noteref')
    if (link.parentElement?.matches('sup')) link.parentElement.classList.add('reader-noteref-sup')
    link.dataset.noteLabel = label
    link.setAttribute('aria-label', `注释 ${link.dataset.noteLabel}`)
    link.setAttribute('aria-haspopup', 'dialog')
  }
}

export function noteText(target: Element, referenceId: string) {
  const container = target.matches('a, span, sup') ? target.closest('p, li, aside, [role="doc-footnote"]') || target : target
  const content = container.cloneNode(true) as Element
  // Some EPUBs put an empty named anchor before one or more note paragraphs.
  if (container === target && !target.textContent?.trim()) {
    for (let sibling = target.nextSibling; sibling; sibling = sibling.nextSibling) {
      if (sibling.nodeType === 1 && (sibling as Element).matches('a[id], [role="doc-footnote"], aside')) break
      content.append(sibling.cloneNode(true))
    }
  }
  for (const link of content.querySelectorAll('a')) {
    const type = link.getAttributeNS('http://www.idpf.org/2007/ops', 'type') || link.getAttribute('epub:type') || ''
    const backToReference = referenceId && link.getAttribute('href')?.split('#')[1] === referenceId
    if (backToReference || /\bbacklink\b/.test(type) || link.getAttribute('role') === 'doc-backlink' || /^[↩↵↑]+$/.test(link.textContent!.trim())) link.remove()
  }
  for (const line of content.querySelectorAll('br')) line.replaceWith('\n')
  for (const paragraph of content.querySelectorAll('p, li')) paragraph.append('\n\n')
  return content.textContent!.replace(/[\t ]+/g, ' ').replace(/\n\s*\n/g, '\n\n').trim()
}

export function notePosition(anchor: { left: number; top: number; bottom: number }, panel: { width: number; height: number }, viewport: { width: number; height: number }) {
  const gap = 10
  const below = anchor.bottom + gap
  const top = below + panel.height <= viewport.height - gap ? below : anchor.top - panel.height - gap
  return {
    left: Math.max(gap, Math.min(anchor.left, viewport.width - panel.width - gap)),
    top: Math.max(gap, Math.min(top, viewport.height - panel.height - gap)),
  }
}
