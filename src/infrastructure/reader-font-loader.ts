import serifUrl from '../assets/fonts/reader-serif.woff2?url'
import sansUrl from '../assets/fonts/reader-sans.woff2?url'
import wenkaiUrl from '../assets/fonts/reader-wenkai.woff2?url'
import { readerFonts } from '../domain/reader-fonts.ts'
import type { ReaderFontDefinition, ReaderFontKey } from '../domain/reader-fonts.ts'

const bundledFontAssets: Partial<Record<ReaderFontKey, string>> = {
  serif: serifUrl,
  sourceSans: sansUrl,
  wenkai: wenkaiUrl,
}

export interface LoadedReaderFont {
  family: string
  source: string
  weight: string
}

const loaded = new Map<ReaderFontKey, LoadedReaderFont>()
const localProbes = new Map<ReaderFontKey, Promise<LoadedReaderFont | null>>()
const downloads = new Map<ReaderFontKey, Promise<LoadedReaderFont | null>>()

async function installFace(key: ReaderFontKey, source: string) {
  const font: ReaderFontDefinition = readerFonts[key]
  const definition: LoadedReaderFont = { family: font.face!, source, weight: font.weight || '400' }
  const face = new FontFace(definition.family, source, { weight: definition.weight })
  await face.load()
  document.fonts.add(face)
  loaded.set(key, definition)
  return definition
}

function findLocalFace(key: ReaderFontKey) {
  if (!localProbes.has(key)) {
    localProbes.set(key, (async () => {
      const font: ReaderFontDefinition = readerFonts[key]
      for (const name of font.local || []) {
        try { return await installFace(key, `local("${name}")`) }
        catch { /* Try the next installed family without a network request. */ }
      }
      return null
    })())
  }
  return localProbes.get(key)!
}

export function loadedReaderFont(key: ReaderFontKey) {
  return loaded.get(key)
}

export async function loadReaderFont(key: ReaderFontKey): Promise<LoadedReaderFont | null> {
  const font: ReaderFontDefinition = readerFonts[key]
  if (!font.face) return null
  if (loaded.has(key)) return loaded.get(key)!
  const local = await findLocalFace(key)
  const assetUrl = bundledFontAssets[key]
  if (local || !assetUrl) return local
  if (!downloads.has(key)) {
    downloads.set(key, (async () => {
      const response = await fetch(assetUrl)
      if (!response.ok) throw Error(`${font.label}未能加载，请重试`)
      const url = URL.createObjectURL(await response.blob())
      try { return await installFace(key, `url("${url}") format("woff2")`) }
      catch (cause) { URL.revokeObjectURL(url); throw cause }
    })().catch(cause => {
      downloads.delete(key)
      throw cause
    }))
  }
  return downloads.get(key)!
}

export async function availableReaderFonts() {
  const keys = Object.keys(readerFonts) as ReaderFontKey[]
  const available = await Promise.all(keys.map(async key => {
    const font: ReaderFontDefinition = readerFonts[key]
    return !font.localOnly || await findLocalFace(key) ? key : null
  }))
  return available.filter((key): key is ReaderFontKey => key !== null)
}
