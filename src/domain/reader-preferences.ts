import { readerThemes } from './reader-appearance.ts'
import type { ReaderTheme } from './reader-appearance.ts'
import { readerFonts, readerFontWeight } from './reader-fonts.ts'
import type { ReaderFontKey } from './reader-fonts.ts'
import { comfortableTypography } from './reader-layout.ts'
import type { PageLayout } from './reader-layout.ts'

export type ReaderPreferences = ReturnType<typeof comfortableTypography> & {
  font: ReaderFontKey
  punctuation: boolean
  spacing: boolean
  flow: 'paginated' | 'scrolled-doc'
  pages: PageLayout
  theme: ReaderTheme | 'system'
}

export const readerRanges = {
  fontSize: { min: 14, max: 30, step: 1 },
  margin: { min: 12, max: 84, step: 4 },
  lineHeightPercent: { min: 150, max: 210, step: 5 },
}

export function defaultReaderPreferences(width: number, dark: boolean): ReaderPreferences {
  return {
    ...comfortableTypography(width),
    font: 'systemSerif', punctuation: false, spacing: true,
    flow: 'paginated', pages: 'auto', theme: dark ? 'night' : 'paper',
  }
}

function hasKey<T extends object>(choices: T, value: unknown): value is Extract<keyof T, string> {
  return typeof value === 'string' && Object.hasOwn(choices, value)
}

function finiteNumber(value: unknown, fallback: number) {
  if (typeof value === 'string' && value.trim()) value = Number(value)
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function sliderValue(value: number, { min, max, step }: { min: number; max: number; step: number }) {
  const aligned = min + Math.round((value - min) / step) * step
  return Math.min(max, Math.max(min, aligned))
}

export function restoreReaderPreferences(raw: string | null, defaults: ReaderPreferences): ReaderPreferences {
  let decoded: unknown
  try { decoded = raw && JSON.parse(raw) }
  catch { return { ...defaults } }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return { ...defaults }
  const saved = decoded as Record<string, unknown>
  const font = hasKey(readerFonts, saved.font) ? saved.font : defaults.font
  const lineHeight = finiteNumber(saved.lineHeight, defaults.lineHeight)
  return {
    font, fontWeight: readerFontWeight(font, finiteNumber(saved.fontWeight, defaults.fontWeight)),
    fontSize: sliderValue(finiteNumber(saved.fontSize, defaults.fontSize), readerRanges.fontSize),
    margin: sliderValue(finiteNumber(saved.margin, defaults.margin), readerRanges.margin),
    lineHeight: sliderValue(lineHeight * 100, readerRanges.lineHeightPercent) / 100,
    indent: typeof saved.indent === 'boolean' ? saved.indent : defaults.indent,
    punctuation: typeof saved.punctuation === 'boolean' ? saved.punctuation : defaults.punctuation,
    spacing: typeof saved.spacing === 'boolean' ? saved.spacing : defaults.spacing,
    flow: saved.flow === 'paginated' || saved.flow === 'scrolled-doc' ? saved.flow : defaults.flow,
    pages: saved.pages === 'single' || saved.pages === 'double' || saved.pages === 'auto' ? saved.pages : defaults.pages,
    theme: saved.theme === 'system' || hasKey(readerThemes, saved.theme) ? saved.theme : defaults.theme,
  }
}
