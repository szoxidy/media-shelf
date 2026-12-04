export const siteConfig = {
  name: '书页与光影',
  owner: 'Szoxidy',
  blogUrl: 'https://blog.szoxidy.com/',
  repoUrl: 'https://github.com/szoxidy/media-shelf',
  defaultOrigin: 'https://shelf.szoxidy.com/',
  themeColors: {
    light: '#f8f7f1',
    dark: '#1c1c1f',
  },
} as const

export function formatPageTitle(title: string) {
  return `${title} · ${siteConfig.owner}`
}
