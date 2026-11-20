export const readerThemes = {
  day:    { label: '日光', paper: '#ffffff', canvas: '#f4f4f2', ink: '#30312e', muted: '#72746c', control: '#efefeb', accent: '#57664e', dark: false },
  paper:  { label: '春木', paper: '#faf8ef', canvas: '#eeece3', ink: '#383b32', muted: '#787b70', control: '#eaeade', accent: '#566649', dark: false },
  sepia:  { label: '暖黄', paper: '#f4efd9', canvas: '#eae4cc', ink: '#4a4535', muted: '#827a61', control: '#e7e0c6', accent: '#6e6746', dark: false },
  sage:   { label: '护眼绿', paper: '#e5eddf', canvas: '#d7e0d2', ink: '#354334', muted: '#72816c', control: '#d2deca', accent: '#4f6847', dark: false },
  coffee: { label: '咖啡', paper: '#eee7df', canvas: '#e2d9cf', ink: '#504039', muted: '#88766c', control: '#ded3c8', accent: '#7b5e4e', dark: false },
  night:  { label: '夜间', paper: '#242426', canvas: '#1b1b1d', ink: '#d6d4d0', muted: '#99989d', control: '#343436', accent: '#c4bbaa', dark: true },
} as const

export type ReaderTheme = keyof typeof readerThemes

