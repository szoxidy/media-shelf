export interface ReadingTextOptions { punctuation: boolean; spacing: boolean }
export interface FormattedReadingText { text: string; offsets: Uint32Array | null }

/** Keep UTF-16 offsets tied to the original text so display cleanup preserves bookmarks. */
export function formatReadingText(source: string, options: ReadingTextOptions, neighbors: { before?: string; after?: string } = {}): FormattedReadingText {
  let text = source
  let offsets: number[] | null = null
  function replace(pattern: RegExp, replacement: (match: RegExpMatchArray) => string) {
    const edits = [...text.matchAll(pattern)].map(match => ({ start: match.index!, end: match.index! + match[0].length, value: replacement(match) }))
      .filter(edit => edit.value !== text.slice(edit.start, edit.end))
    if (!edits.length) return
    const before = offsets || Array.from({ length: text.length + 1 }, (_, index) => index)
    const parts: string[] = []
    const mapped: number[] = []
    let cursor = 0
    for (const edit of edits) {
      parts.push(text.slice(cursor, edit.start), edit.value)
      for (let index = cursor; index < edit.start; index++) mapped.push(before[index])
      for (let index = 0; index < edit.value.length; index++) {
        mapped.push(before[edit.start + Math.floor(index * (edit.end - edit.start) / edit.value.length)])
      }
      cursor = edit.end
    }
    parts.push(text.slice(cursor))
    for (let index = cursor; index <= text.length; index++) mapped.push(before[index])
    text = parts.join('')
    offsets = mapped
  }

  // Addresses and explicit TeX fragments retain their original notation.
  const protectedParts = /\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$|\$[^$\n]+\$|(?:https?:\/\/|www\.)[^\s，。；！？“”《》]+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/gu
  const protectedRanges = [...source.matchAll(protectedParts)].map(match => [match.index!, match.index! + match[0].length])
  const editable = (match: RegExpMatchArray) => {
    const position = offsets ? offsets[match.index!] : match.index!
    return !protectedRanges.some(([start, end]) => position < end && (position > start || position === start && match[0].length > 0))
  }
  if (options.punctuation) {
    const punctuation: Record<string, string> = { '，': ', ', '。': '. ', '、': ', ', '；': '; ', '：': ': ', '！': '! ', '？': '? ', '（': '(', '）': ')', '【': '[', '】': ']', '［': '[', '］': ']', '｛': '{', '｝': '}', '…': '...' }
    replace(/[，。、；：！？（）【】［］｛｝…]/gu, match => editable(match) ? punctuation[match[0]] : match[0])
    replace(/[“”‘’「」『』《》]/gu, match => {
      if (!editable(match)) return match[0]
      const quote = '‘’'.includes(match[0]) ? "'" : '"'
      const opening = '“‘「『《'.includes(match[0])
      const neighbor = opening ? text[match.index! - 1] : text[match.index! + 1]
      const gap = neighbor && /[\p{L}\p{N}]/u.test(neighbor) ? ' ' : ''
      return opening ? gap + quote : quote + gap
    })
    replace(/(?<=\d)[ \t]*[~～〜∼`－–—][ \t]*(?=\d)/gu, match => editable(match) ? ' ~ ' : match[0])
    if (/\d/u.test(neighbors.before || '')) replace(/^[ \t]*[~～〜∼`－–—][ \t]*(?=\d)/gu, () => ' ~ ')
    if (/\d/u.test(neighbors.after || '')) replace(/(?<=\d)[ \t]*[~～〜∼`－–—][ \t]*$/gu, () => ' ~ ')
    if (/\d/u.test(neighbors.before || '') && /\d/u.test(neighbors.after || '')) replace(/^[ \t]*[~～〜∼`－–—][ \t]*$/gu, () => ' ~ ')
  }
  if (options.spacing) {
    replace(/(?<=\p{Script=Han})(?=[A-Za-z0-9])|(?<=[A-Za-z0-9%])(?=\p{Script=Han})/gu, match => editable(match) ? ' ' : '')
    replace(/(?<=[\p{L}\p{N}])(?=[([])|(?<=[)\]])(?=[\p{L}\p{N}])/gu, match => editable(match) ? ' ' : '')
    replace(/(?<=[\p{L}\p{N}])(?=\\[([]|\$)|(?<=\\[)\]]|\$)(?=[\p{L}\p{N}])/gu, match => editable(match) ? ' ' : '')
    if (/\p{Script=Han}/u.test(neighbors.before || '') && /^[A-Za-z0-9]/u.test(source) || /[A-Za-z0-9%]/u.test(neighbors.before || '') && /^\p{Script=Han}/u.test(source)) {
      replace(/^/gu, () => ' ')
    }
  }
  return { text, offsets: offsets ? Uint32Array.from(offsets) : null }
}

export function originalTextOffset(formatted: FormattedReadingText, offset: number) {
  return formatted.offsets ? formatted.offsets[offset] : offset
}

export function displayTextOffset(formatted: FormattedReadingText, offset: number) {
  if (!formatted.offsets) return offset
  let low = 0, high = formatted.offsets.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (formatted.offsets[middle] <= offset) low = middle + 1
    else high = middle
  }
  return low - 1
}
