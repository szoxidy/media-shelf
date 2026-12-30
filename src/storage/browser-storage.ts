export const storageKeys = {
  theme: 'shelf-theme',
  readerPreferences: 'shelf-reader-preferences',
  syncConfig: 'shelf-sync-config',
  syncPassphrase: 'shelf-sync-passphrase',
  epubPosition: (bookId: string) => `shelf-position-${bookId}`,
  pdfPage: (bookId: string) => `shelf-pdf-page-${bookId}`,
} as const

export function readStorage(key: string): string | null {
  try { return localStorage.getItem(key) }
  catch { return null }
}

export function writeStorage(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

export function removeStorage(key: string): boolean {
  try {
    localStorage.removeItem(key)
    return true
  } catch {
    return false
  }
}
