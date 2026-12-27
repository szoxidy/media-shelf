import type { PrivateBookMetadata } from './ebook-file.ts'

export const ebookMetadataVersion = 1
const editionKeywords = /第\s*\d+\s*版|插图版|经典版|全新升级版|完整全译本|修订版|增订版|套装|全\s*\d+\s*册|上下册|上册|下册|1\s*-\s*\d+\s*全套/i
const bracketPattern = /\(([^()]*)\)|（([^（）]*)）|【([^【】]*)】/g
const junkTitlePattern = /^(?:unknown|untitled|none|null|无标题|未命名|[0-9a-f]{32}|[0-9a-f]{40})$/i
const junkCreatorPattern = /^(?:unknown|anonymous|untitled|none|null|admin|administrator|user|owner|pc|acer|asus|lenovo|dell|hp|microsoft|calibre)$/i
const exportTimestampPattern = /_(?:简体中文|繁体中文|中文版?)?_\d{4}-\d{2}-\d{2}(?:[_-]\d{2}-\d{2}-\d{2})?$/u

function decodeEntities(value: string) {
  return value
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
}

export function cleanDescription(value: string | undefined, limit = 1200) {
  if (!value) return undefined
  const clean = decodeEntities(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return clean ? clean.slice(0, limit) : undefined
}

export function normalizeCreator(value: string | undefined) {
  if (!value) return undefined
  const clean = value
    .replace(/[【（〔]([^】）〕]+)[】）〕]/g, '[$1]')
    .replace(/\((?:译|著|编|校注|审校)\)/g, ' ')
    .replace(/[•．・]/g, '·')
    .replace(/(^|\s)(?:著者|编著|编者|译者|译|著|编|校注)(?=\s|$)/g, ' ')
    .replace(/\betc\.?\b/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/\[([^\]]+)\]\s*/g, '[$1] ')
    .replace(/\s*([,，、/])\s*/g, '$1 ')
    .trim()
  if (!clean || junkCreatorPattern.test(clean)) return undefined
  return clean
}

export function normalizePublisher(value: string | undefined) {
  if (!value || /(?:https?:\/\/|www\.)\S+/i.test(value)) return undefined
  const clean = value.replace(/\s+/g, ' ').trim()
  return clean || undefined
}

export function normalizeYear(value: string | undefined) {
  const year = value?.match(/\b(19\d{2}|20\d{2}|2100)\b/)?.[1]
  return year && Number(year) >= 1900 && Number(year) <= 2100 ? year : undefined
}

function removeDownloadSuffix(value: string) {
  return value
    .replace(/\s*\(\d+\)\s*$/, '')
    .replace(/\s*\((?:z-library(?:\.sk)?(?:,\s*1lib\.sk,\s*z-lib\.sk)?|1lib\.sk,\s*z-lib\.sk)\)\s*$/i, '')
    .replace(/\s*-\s*libgen\.li\s*$/i, '')
    .replace(/\s*\([^()（）【】]{1,30}出品\)\s*$/u, '')
    .replace(/\s*（[^()（）【】]{1,30}出品）\s*$/u, '')
}

function removeMarketingBrackets(value: string) {
  return value.replace(bracketPattern, (match, round, chinese, square) => {
    const content = String(round ?? chinese ?? square ?? '').trim()
    if (content.length > 12 && !editionKeywords.test(content) && !/^\[[^\]]+\].*(?:著|译|编|校注)/.test(content)) return ''
    return match
  })
}

function unwrapTitle(value: string) {
  return value.replace(/《([^》]+)》/g, '$1')
}

function cleanTitle(value: string) {
  return unwrapTitle(value)
    .replace(exportTimestampPattern, '')
    .replace(/\s*[:：]\s*/g, '：')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s_=-]+|[\s_=-]+$/g, '')
    .trim()
}

function splitSubtitle(value: string) {
  const equal = unwrapTitle(value).split(/\s*[=＝]\s*/)
  const left = cleanTitle(equal[0] || value)
  const colon = left.match(/^(.+?)：(.+)$/)
  if (colon) return { title: cleanTitle(colon[1]), subtitle: cleanTitle(colon[2]) }
  const subtitle = equal.length > 1 ? cleanTitle(equal.slice(1).join(' = ')) : undefined
  return { title: left, subtitle }
}

export function cleanEbookTitle(value: string | undefined) {
  if (!value) return undefined
  const trimmed = value.trim()
  if (!trimmed || junkTitlePattern.test(trimmed)) return undefined
  const cleaned = removeMarketingBrackets(removeDownloadSuffix(trimmed))
  const split = splitSubtitle(cleaned)
  if (!split.title || junkTitlePattern.test(split.title)) return undefined
  return split
}

function looksLikeCreator(value: string) {
  const trimmed = value.trim()
  if (!trimmed || editionKeywords.test(trimmed) || junkCreatorPattern.test(trimmed)) return false
  if (/^\[[^\]]+\]/.test(trimmed) || /(?:著|译|编|校注)/.test(trimmed)) return true
  if (/[\u4e00-\u9fff]{9,}/.test(trimmed)) return false
  return /^[\p{L}\p{M}·.' -(),，、/[\]（）]{2,70}$/u.test(trimmed)
}

function extractTrailingBalancedParen(value: string) {
  const trimmed = value.trimEnd()
  const close = trimmed.at(-1)
  if (close !== ')' && close !== '）') return null
  let depth = 0
  for (let index = trimmed.length - 1; index >= 0; index--) {
    const ch = trimmed[index]
    if (ch === ')' || ch === '）') depth++
    else if (ch === '(' || ch === '（') {
      depth--
      if (depth === 0) {
        return {
          before: trimmed.slice(0, index).trim(),
          content: trimmed.slice(index + 1, -1).trim(),
        }
      }
    }
  }
  return null
}

function takeCreator(value: string) {
  const trailing = extractTrailingBalancedParen(value)
  if (!trailing || !looksLikeCreator(trailing.content)) return { value, creator: undefined }
  return { value: trailing.before, creator: normalizeCreator(trailing.content) }
}

function deduplicateCreator(value: string | undefined) {
  if (!value) return undefined
  const clean = normalizeCreator(value)
  if (!clean) return undefined
  const bracketedRepeat = clean.match(/^(.+?)\s*\[([^\]]+)\]$/u)
  if (bracketedRepeat && bracketedRepeat[1].trim() === bracketedRepeat[2].trim()) {
    return bracketedRepeat[1].trim()
  }
  const repeated = clean.match(/^(.+?)\s+\1$/u)
  if (repeated) return repeated[1]
  const parts = clean.split(/\s*[,，、/]\s*|\s{2,}/).map(part => part.trim()).filter(Boolean)
  const unique = parts.filter((part, index) => parts.findIndex(candidate => candidate === part) === index)
  return unique.join('，') || clean
}

export function cleanEbookFilename(filename: string): Pick<PrivateBookMetadata, 'title' | 'subtitle' | 'creator'> {
  let value = filename.replace(/\.(?:epub|pdf)$/i, '').trim()
  value = removeDownloadSuffix(value)
  value = value.replace(/[【（〔]((?:美|英|法|德|日|韩|俄|加|澳|意|西|印|瑞典|挪威|丹麦|荷兰|南非)[^】）〕]*)[】）〕]/g, '[$1]')

  let creator: string | undefined
  const prefix = value.match(/^\s*(\[[^\]]+\]\s*[^-]+?)\s+-\s+(.+)$/)
  if (prefix) {
    creator = normalizeCreator(prefix[1])
    value = prefix[2]
  }

  const postfixed = takeCreator(value)
  value = postfixed.value
  creator ||= postfixed.creator

  value = removeMarketingBrackets(value)

  if (!creator) {
    const afterMarketing = takeCreator(value)
    value = afterMarketing.value
    creator ||= afterMarketing.creator
  }

  const parenthesizedEdition = value.match(/\s*[（(]([^（）()]*(?:版|译本|套装|全\s*\d+\s*册)[^（）()]*)[）)]\s*$/)
  if (parenthesizedEdition && editionKeywords.test(parenthesizedEdition[1])) {
    value = `${value.slice(0, parenthesizedEdition.index).trim()}（${parenthesizedEdition[1]}）`
  }
  const bracketCreator = value.match(/\s*[（(]([^（）()]*\b(?:著|译|编|校注)\b[^（）()]*)[）)]\s*$/)
  if (bracketCreator) {
    value = value.slice(0, bracketCreator.index).trim()
    creator ||= normalizeCreator(bracketCreator[1])
  }

  const strippedTimestamp = value.replace(exportTimestampPattern, '')
  const underscored = strippedTimestamp.match(/^(.+?)_([^_]+)$/)
  if (underscored && /^\s/.test(underscored[2])) {
    value = `${underscored[1]} = ${underscored[2].trim()}`
  } else if (underscored) {
    value = underscored[1]
    creator ||= normalizeCreator(underscored[2])
  } else {
    value = strippedTimestamp
  }

  const split = splitSubtitle(value)
  return {
    title: split.title || filename,
    subtitle: split.subtitle,
    creator: deduplicateCreator(creator),
  }
}

export function mergeEbookMetadata(
  filename: string,
  fields: Partial<PrivateBookMetadata> = {},
): PrivateBookMetadata {
  const fromFilename = cleanEbookFilename(filename)
  const fromTitle = cleanEbookTitle(fields.title)
  return {
    title: fromTitle?.title || fromFilename.title,
    subtitle: fields.subtitle?.trim() || fromTitle?.subtitle || fromFilename.subtitle,
    creator: deduplicateCreator(fields.creator) || fromFilename.creator,
    publisher: normalizePublisher(fields.publisher),
    year: normalizeYear(fields.year),
    summary: cleanDescription(fields.summary),
    cover: fields.cover,
    tags: fields.tags?.map(tag => tag.trim()).filter(Boolean),
    extractedVersion: fields.extractedVersion ?? ebookMetadataVersion,
  }
}
