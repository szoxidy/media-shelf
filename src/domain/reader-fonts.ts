import serifUrl from '../assets/fonts/reader-serif.woff2?url'
import sansUrl from '../assets/fonts/reader-sans.woff2?url'
import wenkaiUrl from '../assets/fonts/reader-wenkai.woff2?url'

interface ReaderFont {
  label: string
  family: string
  face?: string
  local?: string[]
  asset?: string
  weight?: string
  localOnly?: boolean
}

export const readerFonts = {
  systemSerif: { label: '默认宋体', family: '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "SimSun", serif' },
  serif: { label: '思源宋体', family: '"ShelfReaderSerif", "Noto Serif SC", "Songti SC", "SimSun", serif', face: 'ShelfReaderSerif', local: ['Noto Serif SC', 'Source Han Serif SC'], asset: serifUrl, weight: '100 900' },
  sourceSans: { label: '思源黑体', family: '"ShelfReaderSans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif', face: 'ShelfReaderSans', local: ['Noto Sans SC', 'Source Han Sans SC'], asset: sansUrl, weight: '100 900' },
  wenkai: { label: '霞鹜文楷', family: '"ShelfReaderWenKai", "LXGW WenKai", "KaiTi", serif', face: 'ShelfReaderWenKai', local: ['LXGW WenKai', 'LXGW WenKai GB'], asset: wenkaiUrl },
  sans: { label: '系统黑体', family: '"MiSans", "PingFang SC", "Microsoft YaHei", sans-serif' },
  song: { label: '经典宋体', family: '"ShelfReaderSong", "SimSun", "Songti SC", serif', face: 'ShelfReaderSong', local: ['SimSun', 'Songti SC'], localOnly: true },
  kai: { label: '楷体', family: '"ShelfReaderKai", "Kaiti SC", "KaiTi", serif', face: 'ShelfReaderKai', local: ['Kaiti SC', 'KaiTi', 'STKaiti'], localOnly: true },
  fangsong: { label: '仿宋', family: '"ShelfReaderFangSong", "FangSong", "STFangsong", serif', face: 'ShelfReaderFangSong', local: ['FangSong', 'STFangsong'], localOnly: true },
  dengxian: { label: '等线', family: '"ShelfReaderDengXian", "DengXian", sans-serif', face: 'ShelfReaderDengXian', local: ['DengXian'], localOnly: true },
} satisfies Record<string, ReaderFont>

export type ReaderFontKey = keyof typeof readerFonts
export function readerFontFamily(key: ReaderFontKey) {
  const latin = key === 'sans' || key === 'sourceSans' || key === 'dengxian'
    ? '"Segoe UI", "Helvetica Neue", Arial'
    : 'Georgia, "Times New Roman"'
  return `${latin}, ${readerFonts[key].family}, "Cambria Math", "STIX Two Math", "Noto Sans Math"`
}
export function readerFontWeights(key: ReaderFontKey) {
  return key === 'serif' || key === 'sourceSans'
    ? [{ value: 300, label: '轻' }, { value: 400, label: '常规' }, { value: 500, label: '稍厚' }]
    : [{ value: 400, label: '常规' }, { value: 500, label: '稍厚' }]
}

export function readerFontWeight(key: ReaderFontKey, value: number) {
  const choices = readerFontWeights(key)
  return value < 400 ? choices[0].value : value > 400 ? choices.at(-1)!.value : 400
}

export interface LoadedReaderFont { family: string; source: string; weight: string }
const loaded = new Map<ReaderFontKey, LoadedReaderFont>()
const localProbes = new Map<ReaderFontKey, Promise<LoadedReaderFont | null>>()
const downloads = new Map<ReaderFontKey, Promise<LoadedReaderFont | null>>()

async function installFace(key: ReaderFontKey, source: string) {
  const font: ReaderFont = readerFonts[key]
  const definition = { family: font.face!, source, weight: font.weight || '400' }
  const face = new FontFace(definition.family, source, { weight: definition.weight })
  await face.load()
  document.fonts.add(face)
  loaded.set(key, definition)
  return definition
}

function findLocalFace(key: ReaderFontKey) {
  if (!localProbes.has(key)) localProbes.set(key, (async () => {
    const font: ReaderFont = readerFonts[key]
    for (const name of font.local || []) {
      try { return await installFace(key, `local("${name}")`) }
      catch { /* Try the next installed family; no network request is made. */ }
    }
    return null
  })())
  return localProbes.get(key)!
}

export function loadedReaderFont(key: ReaderFontKey) { return loaded.get(key) }

export async function loadReaderFont(key: ReaderFontKey): Promise<LoadedReaderFont | null> {
  const font: ReaderFont = readerFonts[key]
  if (!font.face) return null
  if (loaded.has(key)) return loaded.get(key)!
  const local = await findLocalFace(key)
  if (local || !font.asset) return local
  if (!downloads.has(key)) downloads.set(key, (async () => {
    const response = await fetch(font.asset!)
    if (!response.ok) throw Error(`${font.label}未能加载，请重试`)
    const url = URL.createObjectURL(await response.blob())
    try { return await installFace(key, `url("${url}") format("woff2")`) }
    catch (cause) { URL.revokeObjectURL(url); throw cause }
  })().catch(cause => { downloads.delete(key); throw cause }))
  return downloads.get(key)!
}

export async function availableReaderFonts() {
  const keys = Object.keys(readerFonts) as ReaderFontKey[]
  const available = await Promise.all(keys.map(async key => {
    const font: ReaderFont = readerFonts[key]
    return !font.localOnly || await findLocalFace(key) ? key : null
  }))
  return available.filter((key): key is ReaderFontKey => key !== null)
}
