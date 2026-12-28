export interface ReaderFontDefinition {
  label: string
  family: string
  latin: 'serif' | 'sans'
  face?: string
  local?: readonly string[]
  weight?: string
  variableWeight?: boolean
  localOnly?: boolean
}

export const readerFonts = {
  systemSerif: { label: '默认宋体', family: '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "SimSun", serif', latin: 'serif' },
  serif: { label: '思源宋体', family: '"ShelfReaderSerif", "Noto Serif SC", "Songti SC", "SimSun", serif', latin: 'serif', face: 'ShelfReaderSerif', local: ['Noto Serif SC', 'Source Han Serif SC'], weight: '100 900', variableWeight: true },
  sourceSans: { label: '思源黑体', family: '"ShelfReaderSans", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif', latin: 'sans', face: 'ShelfReaderSans', local: ['Noto Sans SC', 'Source Han Sans SC'], weight: '100 900', variableWeight: true },
  wenkai: { label: '霞鹜文楷', family: '"ShelfReaderWenKai", "LXGW WenKai", "KaiTi", serif', latin: 'serif', face: 'ShelfReaderWenKai', local: ['LXGW WenKai', 'LXGW WenKai GB'] },
  sans: { label: '系统黑体', family: '"MiSans", "PingFang SC", "Microsoft YaHei", sans-serif', latin: 'sans' },
  song: { label: '经典宋体', family: '"ShelfReaderSong", "SimSun", "Songti SC", serif', latin: 'serif', face: 'ShelfReaderSong', local: ['SimSun', 'Songti SC'], localOnly: true },
  kai: { label: '楷体', family: '"ShelfReaderKai", "Kaiti SC", "KaiTi", serif', latin: 'serif', face: 'ShelfReaderKai', local: ['Kaiti SC', 'KaiTi', 'STKaiti'], localOnly: true },
  fangsong: { label: '仿宋', family: '"ShelfReaderFangSong", "FangSong", "STFangsong", serif', latin: 'serif', face: 'ShelfReaderFangSong', local: ['FangSong', 'STFangsong'], localOnly: true },
  dengxian: { label: '等线', family: '"ShelfReaderDengXian", "DengXian", sans-serif', latin: 'sans', face: 'ShelfReaderDengXian', local: ['DengXian'], localOnly: true },
} satisfies Record<string, ReaderFontDefinition>

export type ReaderFontKey = keyof typeof readerFonts

export function isSystemReaderFont(key: ReaderFontKey) {
  const font: ReaderFontDefinition = readerFonts[key]
  return !font.face
}

export function isVariableWeightFont(key: ReaderFontKey) {
  const font: ReaderFontDefinition = readerFonts[key]
  return Boolean(font.variableWeight)
}

export function readerFontFamily(key: ReaderFontKey) {
  const font: ReaderFontDefinition = readerFonts[key]
  if (font.face && !font.localOnly) {
    return `${font.family}, "Cambria Math", "STIX Two Math", "Noto Sans Math"`
  }
  const latin = font.latin === 'sans'
    ? '"Segoe UI", "Helvetica Neue", Arial'
    : 'ui-serif, "Times New Roman"'
  return `${latin}, ${font.family}, "Cambria Math", "STIX Two Math", "Noto Sans Math"`
}

export function readerFontWeights(key: ReaderFontKey) {
  return isVariableWeightFont(key)
    ? [{ value: 300, label: '轻' }, { value: 400, label: '常规' }, { value: 500, label: '稍厚' }]
    : [{ value: 400, label: '常规' }, { value: 500, label: '稍厚' }]
}

export function readerFontWeight(key: ReaderFontKey, value: number) {
  const choices = readerFontWeights(key)
  return value < 400 ? choices[0].value : value > 400 ? choices.at(-1)!.value : 400
}

export function readerTypographyWeight(key: ReaderFontKey, requestedWeight: number) {
  const variable = isVariableWeightFont(key)
  const normalized = readerFontWeight(key, requestedWeight)
  const weight = variable ? normalized : 400
  return {
    weight,
    stroke: !variable && normalized > 400 ? '.12px' : '0',
    boldWeight: variable ? Math.max(weight, 500) : 400,
    boldStroke: variable ? '0' : '.12px',
  }
}
