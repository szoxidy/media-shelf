import type { NavItem } from 'epubjs/types/navigation'
import { readerFontFamily, readerTypographyWeight } from './reader-fonts.ts'
import type { ReaderFontKey } from './reader-fonts.ts'

export const EPUB_CONTENT_SECURITY_POLICY =
  "default-src 'none'; script-src 'none'; img-src blob: data:; style-src 'unsafe-inline' blob:; font-src blob: data:; media-src blob: data:; connect-src 'none'; form-action 'none'; base-uri 'none'"

// 必须在任何书内标记之前生效，包括缺少 head 的章节。
export function prependEpubPolicy(_source: string, section: { output: string }) {
  section.output = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${EPUB_CONTENT_SECURITY_POLICY}">${section.output}`
}

export interface FlatNavItem extends NavItem {
  depth: number
}

export interface EpubTypographyOptions {
  font: ReaderFontKey
  fontSize: number
  lineHeight: number
  fontWeight: number
  indent: boolean
  flow?: 'paginated' | 'scrolled-doc'
  margin?: number
  face?: { family: string; source: string; weight: string }
}

export type ResolvedEpubLink =
  | { kind: 'external'; href: string }
  | { kind: 'internal'; target: string }
  | { kind: 'invalid' }

function decodeUriSafe(value: string, component = false) {
  try { return component ? decodeURIComponent(value) : decodeURI(value) }
  catch { return value }
}

function matchSectionHref(
  path: string,
  packageDirectory: string,
  hasSection: (href: string) => boolean,
) {
  const root = packageDirectory.replace(/^\/+|\/+$/g, '')
  const raw = path.replace(/^\/+/, '')
  const decoded = decodeUriSafe(raw)
  const relativeRaw = root && raw.startsWith(`${root}/`) ? raw.slice(root.length + 1) : raw
  const relativeDecoded = root && decoded.startsWith(`${root}/`) ? decoded.slice(root.length + 1) : decoded
  return [raw, decoded, relativeDecoded, relativeRaw].find(candidate => candidate && hasSection(candidate))
}

export function resolveEpubSectionHref(
  path: string,
  packageDirectory: string,
  hasSection: (href: string) => boolean,
) {
  return matchSectionHref(path, packageDirectory, hasSection)
}

/** Resolve links inside EPUB content without relying on `<base>` or sandboxed scripts. */
export function resolveEpubLinkTarget(
  rawHref: string,
  currentSectionHref: string,
  packageDirectory: string,
  hasSection: (href: string) => boolean,
): ResolvedEpubLink {
  const href = rawHref.trim()
  if (!href || href === '#') return { kind: 'invalid' }
  if (/^https?:\/\//i.test(href)) return { kind: 'external', href }
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) return { kind: 'invalid' }
  try {
    const base = `https://epub.invalid/${currentSectionHref.replace(/^\/+/, '')}`
    const resolved = new URL(href, base)
    if (resolved.origin !== 'https://epub.invalid') return { kind: 'invalid' }
    const matched = href.startsWith('#')
      ? (hasSection(currentSectionHref) ? currentSectionHref : matchSectionHref(currentSectionHref, packageDirectory, hasSection))
      : matchSectionHref(resolved.pathname, packageDirectory, hasSection)
    if (!matched) return { kind: 'invalid' }
    const fragment = resolved.hash.length > 1 ? decodeUriSafe(resolved.hash.slice(1), true) : ''
    return { kind: 'internal', target: fragment ? `${matched}#${fragment}` : matched }
  } catch {
    return { kind: 'invalid' }
  }
}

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

export function flattenEpubToc(entries: NavItem[], depth = 0): FlatNavItem[] {
  return entries.flatMap(entry => [{ ...entry, depth }, ...flattenEpubToc(entry.subitems || [], depth + 1)])
}

export function ensureUsableEpubToc(toc: NavItem[], spineHrefs: readonly string[]): NavItem[] {
  if (toc.length > 1 || spineHrefs.length <= 1) return toc
  const items = spineHrefs.filter(Boolean)
  if (items.length <= 1) return toc
  const frontPattern = /(?:^|\/)(?:cover|titlepage|title|colophon|copyright)[^/]*$/i
  let part = 0
  return items.map((href, index) => ({
    id: `spine-${index}`,
    href,
    label: index === 0 && frontPattern.test(href) ? '封面' : `第 ${++part} 部分`,
    subitems: [],
  }))
}

export function resolveActiveChapterHref(
  flatToc: FlatNavItem[],
  currentSectionHref: string,
  getSectionIndex: (href: string) => number | undefined,
  isHeadingReached?: (fragment: string) => boolean,
): string | undefined {
  const entries = flatToc.filter(entry => entry.href.split('#')[0] === currentSectionHref)
  const sectionIndex = getSectionIndex(currentSectionHref)
  const preceding = sectionIndex === undefined
    ? undefined
    : flatToc.filter(entry => {
      const index = getSectionIndex(entry.href)
      return index !== undefined && index <= sectionIndex
    }).at(-1)
  let current = entries[0]?.href || preceding?.href
  if (!isHeadingReached) return current
  for (const entry of entries) {
    const fragment = entry.href.split('#')[1]
    if (fragment && isHeadingReached(fragment)) current = entry.href
  }
  return current
}

export function buildEpubTypographyStyles({
  font,
  fontSize,
  lineHeight,
  fontWeight,
  indent,
  flow = 'paginated',
  margin = 48,
  face,
}: EpubTypographyOptions): Record<string, Record<string, string>> {
  const family = readerFontFamily(font)
  const { weight, stroke, boldWeight, boldStroke } = readerTypographyWeight(font, fontWeight)
  const math = ':is(math, .math, .formula, .equation, .katex, .MathJax, [role="math"])'
  const prose = `:not(${math}, ${math} *)`
  const scrolled = flow === 'scrolled-doc'
  const safeMargin = Math.max(0, Math.round(margin))
  const bodyRules: Record<string, string> = scrolled
    ? {
        width: 'auto !important',
        'max-width': '100% !important',
        'box-sizing': 'border-box !important',
        'overflow-x': 'hidden !important',
        'line-height': `${lineHeight} !important`,
        'padding-top': '12px !important',
        'padding-bottom': '8px !important',
        'padding-left': `${safeMargin}px !important`,
        'padding-right': `${safeMargin}px !important`,
        'overflow-wrap': 'break-word',
      }
    : {
        'line-height': `${lineHeight} !important`,
        'padding-top': '4px !important',
        'padding-bottom': '4px !important',
        'overflow-wrap': 'break-word',
        'touch-action': 'pan-y pinch-zoom',
      }
  return {
    ...(face ? { '@font-face': { 'font-family': `"${face.family}"`, src: face.source, 'font-weight': face.weight, 'font-style': 'normal' } } : {}),
    html: {
      'scrollbar-width': 'thin',
      'scrollbar-color': '#858b9466 transparent',
      ...(!scrolled ? { 'touch-action': 'pan-y pinch-zoom' } : {}),
    },
    '::-webkit-scrollbar': { width: '6px', height: '6px' },
    '::-webkit-scrollbar-thumb': { background: '#858b9466', 'border-radius': '8px' },
    '::-webkit-scrollbar-track': { background: 'transparent' },
    body: bodyRules,
    [`:root body :where(p, li, dd, dt, blockquote, td, th, div, span, font, section, article, b, strong, em, i)${prose}`]: {
      'line-height': `${lineHeight} !important`,
      'font-family': `${family} !important`,
      'font-weight': `${weight} !important`,
      'font-variation-settings': 'normal !important',
      '-webkit-text-stroke': `${stroke} !important`,
      'font-synthesis': 'style !important',
      'font-variant-numeric': 'lining-nums proportional-nums !important',
    },
    [`:root body :where(p, li, dd, dt, blockquote, td, th, div, section, article)${prose}`]: { 'font-size': `${fontSize}px !important` },
    [`:root body :where(span, font, b, strong, em, i)${prose}`]: { 'font-size': 'inherit !important' },
    [`:root body :is(b, strong, h1, h2, h3, h4, h5, h6)${prose}, :root body :is(b, strong, h1, h2, h3, h4, h5, h6) *${prose}`]: {
      'font-family': `${family} !important`,
      'font-weight': `${boldWeight} !important`,
      '-webkit-text-stroke': `${boldStroke} !important`,
      'font-variant-numeric': 'lining-nums proportional-nums !important',
    },
    [`:root body :is(p, li, dd, dt, blockquote, td, th) :is(b, strong)${prose}, :root body :is(p, li, dd, dt, blockquote, td, th) :is(b, strong) *${prose}`]: {
      'font-family': `${family} !important`,
      'font-size': `${fontSize}px !important`,
    },
    'p.reader-paragraph': {
      'text-indent': `${indent ? 2 : 0}em !important`,
      'margin-top': '0 !important',
      'margin-bottom': '.7em !important',
      'margin-left': '0 !important',
      'margin-right': '0 !important',
      'text-align': 'justify !important',
    },
    'p.reader-aligned-paragraph': {
      'margin-top': '0 !important',
      'margin-bottom': '.75em !important',
    },
    ':root body h1': { 'font-size': `${fontSize * 1.35}px !important`, 'margin-top': '.8em !important', 'margin-bottom': '.85em !important', 'padding-top': '0 !important', 'padding-bottom': '0 !important', 'line-height': '1.4 !important' },
    ':root body h2, :root body h3': { 'font-size': `${fontSize * 1.15}px !important`, 'margin-top': '1em !important', 'margin-bottom': '.6em !important', 'padding-top': '0 !important', 'padding-bottom': '0 !important', 'line-height': '1.45 !important' },
    ':root body .reader-initial, :root body p.reader-paragraph::first-letter': {
      float: 'none !important', display: 'inline !important', position: 'static !important',
      'font-size': `${fontSize}px !important`, 'line-height': 'inherit !important', 'vertical-align': 'baseline !important',
      'initial-letter': 'normal !important', margin: '0 !important', padding: '0 !important', 'text-indent': '0 !important',
    },
    '.reader-flow-heading': { position: 'static !important', inset: 'auto !important', width: 'auto !important', 'margin-top': '2em !important' },
    ':root body img': {
      'max-width': '100% !important',
      ...(scrolled
        ? { 'max-height': 'none !important', height: 'auto !important' }
        : { width: 'auto !important', 'max-height': 'calc(100vh - 24px) !important', height: 'auto !important', 'margin-inline': 'auto' }),
      'object-fit': 'contain',
      '-webkit-user-drag': 'none',
      'user-select': 'none',
    },
    ':root body svg': {
      'max-width': '100% !important',
      ...(!scrolled ? { 'max-height': 'calc(100vh - 24px) !important', 'margin-inline': 'auto' } : {}),
      '-webkit-user-drag': 'none',
    },
    table: { 'max-width': '100% !important' },
    pre: { 'white-space': 'pre-wrap !important', 'overflow-wrap': 'anywhere' },
    ':root body a.reader-dead-link, :root body a.reader-dead-link *': { color: 'inherit !important', 'text-decoration': 'none !important', cursor: 'default !important' },
    'sup.reader-noteref-sup': { 'vertical-align': 'baseline !important', 'font-size': 'inherit !important', 'line-height': 'inherit !important', position: 'static !important' },
    ':root body a.reader-noteref': {
      position: 'relative', display: 'inline-block', 'vertical-align': 'baseline !important', 'text-decoration': 'none !important',
      'font-size': '0 !important', 'text-indent': '0 !important', 'line-height': '0 !important', color: 'inherit !important',
      background: 'transparent !important', border: '0 !important', margin: '0 !important', padding: '0 !important', 'border-radius': '0 !important',
    },
    ':root body a.reader-noteref *': { display: 'none !important' },
    ':root body a.reader-noteref::before': { content: '""', position: 'absolute', inset: '-20px -5px -4px' },
    ':root body a.reader-noteref::after': {
      content: 'attr(data-note-label)', display: 'inline-block', position: 'relative', top: `${-fontSize * .4}px`,
      'font-family': 'ui-serif, "Times New Roman", serif !important', 'font-size': `${Math.min(13, Math.max(11, fontSize * .65))}px !important`,
      'font-variant-numeric': 'lining-nums !important',
      'font-weight': '400 !important', 'line-height': '0 !important', 'margin-inline': '.2em', opacity: '.8', transition: 'opacity .15s',
    },
    ':root body a.reader-noteref:hover::after': { opacity: '1', 'text-decoration': 'underline', 'text-underline-offset': '3px' },
    ':root body a.reader-noteref:focus-visible': { outline: 'none' },
    ':root body a.reader-noteref:focus-visible::after': { outline: '1px solid currentColor', 'outline-offset': '6px', 'border-radius': '2px' },
    ':root body :is(aside[type="footnote"], aside[epub\\:type~="footnote"], aside[role="doc-footnote"], aside.duokan-footnote-content)': {
      display: 'none !important',
    },
    ':root body :is(math, .math, .formula, .equation)': {
      'font-family': '"Cambria Math", "STIX Two Math", "Noto Sans Math", math !important',
      'font-variant-numeric': 'normal !important', 'font-synthesis': 'none !important',
    },
  }
}

export function serializeEpubCssRules(rules: Record<string, Record<string, string | undefined>>) {
  return Object.entries(rules)
    .map(([selector, declarations]) => {
      const body = Object.entries(declarations)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
        .map(([property, value]) => `${property}:${value}`)
        .join(';')
      return `${selector}{${body}}`
    })
    .join('\n')
}
