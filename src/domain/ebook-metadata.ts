import type { PrivateBookMetadata } from './ebook-file.ts'

export const ebookMetadataVersion = 1
const editionKeywords = /第\s*\d+\s*版|插图版|经典版|全新升级版|完整全译本|修订版|增订版|套装|全\s*\d+\s*册|上下册|上册|下册|1\s*-\s*\d+\s*全套/i
const bracketPattern = /\(([^()]*)\)|（([^（）]*)）|【([^【】]*)】/g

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
    .replace(/[•．]/g, '·')
    .replace(/(^|\s)(?:著者|编著|编者|译者|译|著|编|校注)(?=\s|$)/g, ' ')
    .replace(/\betc\.?\b/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/\[([^\]]+)\]\s*/g, '[$1] ')
    .replace(/\s*([,，、/])\s*/g, '$1 ')
    .trim()
  return clean || undefined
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
  const cleaned = removeMarketingBrackets(removeDownloadSuffix(value.trim()))
  return splitSubtitle(cleaned)
}

function looksLikeCreator(value: string) {
  return !editionKeywords.test(value) && (/^\[[^\]]+\]/.test(value) || /(?:著|译|编|校注)/.test(value) || /^[\p{L}\p{M}·.' -]{2,45}$/u.test(value))
}

function takeCreator(value: string) {
  const bracket = value.match(/\s*[（(]([^（）()]*)[）)]\s*$/)
  if (!bracket || !looksLikeCreator(bracket[1])) return { value, creator: undefined }
  const before = value.slice(0, bracket.index).trim()
  return { value: before, creator: normalizeCreator(bracket[1]) }
}

function deduplicateCreator(value: string | undefined) {
  if (!value) return undefined
  const clean = normalizeCreator(value)
  if (!clean) return undefined
  const repeated = clean.match(/^(.+?)\s+\1$/u)
  if (repeated) return repeated[1]
  const parts = clean.split(/\s*[,，、/]\s*|\s{2,}/).map(part => part.trim()).filter(Boolean)
  const unique = parts.filter((part, index) => parts.findIndex(candidate => candidate === part) === index)
  return unique.join('，') || clean
}

export function cleanEbookFilename(filename: string): Pick<PrivateBookMetadata, 'title' | 'subtitle' | 'creator'> {
  let value = filename.replace(/\.(?:epub|pdf)$/i, '').trim()
  value = removeDownloadSuffix(value)
  value = removeMarketingBrackets(value)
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

  const parenthesizedEdition = value.match(/\s*[（(]([^（）()]*(?:版|译本|套装|全\s*\d+\s*册)[^（）()]*)[）)]\s*$/)
  if (parenthesizedEdition && editionKeywords.test(parenthesizedEdition[1])) {
    value = `${value.slice(0, parenthesizedEdition.index).trim()}（${parenthesizedEdition[1]}）`
  }
  const bracketCreator = value.match(/\s*[（(]([^（）()]*\b(?:著|译|编|校注)\b[^（）()]*)[）)]\s*$/)
  if (bracketCreator) {
    value = value.slice(0, bracketCreator.index).trim()
    creator ||= normalizeCreator(bracketCreator[1])
  }

  const underscored = value.match(/^(.+?)_([^_]+)$/)
  if (underscored && /^\s/.test(underscored[2])) {
    value = `${underscored[1]} = ${underscored[2].trim()}`
  } else if (underscored) {
    value = underscored[1]
    creator ||= normalizeCreator(underscored[2])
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
    creator: normalizeCreator(fields.creator) || fromFilename.creator,
    publisher: normalizePublisher(fields.publisher),
    year: normalizeYear(fields.year),
    summary: cleanDescription(fields.summary),
    cover: fields.cover,
    tags: fields.tags?.map(tag => tag.trim()).filter(Boolean),
    extractedVersion: fields.extractedVersion ?? ebookMetadataVersion,
  }
}
