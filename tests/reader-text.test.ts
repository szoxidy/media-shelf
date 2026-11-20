import test from 'node:test'
import assert from 'node:assert/strict'
import { displayTextOffset, formatReadingText, originalTextOffset } from '../src/domain/reader-text.ts'

test('optional punctuation cleanup spaces numeric ranges without altering dates or decimals', () => {
  const source = '第1~5章，增长10.5%。日期2026-11-16，时间12:30。'
  assert.equal(formatReadingText(source, { punctuation: true, spacing: true }).text,
    '第 1 ~ 5 章, 增长 10.5%. 日期 2026-11-16, 时间 12:30. ')
  assert.equal(formatReadingText(source, { punctuation: false, spacing: false }).text, source)
})

test('cleanup keeps web addresses, email addresses and English contractions intact', () => {
  const source = '访问https://example.com/a~b?q=1&v=2，联系a.b+tag@example.com。Don\'t change it.'
  const formatted = formatReadingText(source, { punctuation: true, spacing: true })
  assert.equal(formatted.text, '访问 https://example.com/a~b?q=1&v=2, 联系 a.b+tag@example.com. Don\'t change it.')
  assert.equal(formatReadingText(formatted.text, { punctuation: true, spacing: true }).text, formatted.text)
})

test('Chinese text and Latin words gain spacing while quotes and parentheses remain readable', () => {
  assert.equal(formatReadingText('中文“避害”，英文nudge（助推），第6`9章。', { punctuation: true, spacing: true }).text,
    '中文 "避害", 英文 nudge (助推), 第 6 ~ 9 章. ')
})

test('bookmarks map unchanged characters to the original UTF-16 text after spacing and punctuation changes', () => {
  const source = '第13~15章：“选择”English与2000年。'
  const formatted = formatReadingText(source, { punctuation: true, spacing: true })
  assert.equal(formatted.offsets!.length, formatted.text.length + 1)
  for (let offset = 0; offset < source.length; offset++) {
    if (!/[\p{L}\p{N}]/u.test(source[offset])) continue
    const display = displayTextOffset(formatted, offset)
    assert.equal(formatted.text[display], source[offset], `character at ${offset}`)
    assert.equal(originalTextOffset(formatted, display), offset)
  }
  assert.equal(originalTextOffset(formatted, formatted.text.length), source.length)
})

test('mathematical symbols, indices, Greek letters and explicit TeX notation retain their meaning', () => {
  const formula = '∫₀¹ x² dx = 1/3, α + β ≤ π, ∑ₙ₌₁^∞ 1/n² = π²/6'
  assert.equal(formatReadingText(formula, { punctuation: true, spacing: true }).text, formula)
  const tex = String.raw`公式\(f(x，y)=\frac{1}{2}\)，以及$\alpha + \beta$。`
  assert.equal(formatReadingText(tex, { punctuation: true, spacing: true }).text,
    String.raw`公式 \(f(x，y)=\frac{1}{2}\), 以及 $\alpha + \beta$. `)
})

test('mixed typography also spans inline font and emphasis elements', () => {
  const options = { punctuation: true, spacing: true }
  assert.equal(formatReadingText('1~5', options, { before: '第', after: '章' }).text, ' 1 ~ 5')
  assert.equal(formatReadingText('章', options, { before: '5' }).text, ' 章')
  assert.equal(formatReadingText('~', options, { before: '1', after: '5' }).text, ' ~ ')
  assert.equal(formatReadingText('English', options, { before: '文' }).text, ' English')
})
