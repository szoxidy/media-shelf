import type { MediaItem } from '../domain/library.ts'
import { runStoreRequest, runStoreTransaction } from './database.ts'

export const listUserEntries = () =>
  runStoreRequest<MediaItem[]>('entries', 'readonly', store => store.getAll())

export async function saveUserEntry(entry: MediaItem) {
  await runStoreRequest('entries', 'readwrite', store => store.put(entry))
}

export async function saveUserEntries(entries: MediaItem[]) {
  if (!entries.length) return
  await runStoreTransaction('entries', 'readwrite', store => {
    for (const entry of entries) store.put(entry)
  })
}

export async function deleteUserEntry(id: string) {
  await runStoreTransaction('entries', 'readwrite', store => {
    store.delete(id)
  })
}
