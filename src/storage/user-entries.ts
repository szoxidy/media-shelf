import type { MediaItem } from '../domain/library.ts'
import { clearLocalDelete, recordLocalDelete } from './browser-storage.ts'
import { runStoreRequest, runStoreTransaction } from './database.ts'

export const listUserEntries = () =>
  runStoreRequest<MediaItem[]>('entries', 'readonly', store => store.getAll())

export async function saveUserEntry(entry: MediaItem) {
  await runStoreRequest('entries', 'readwrite', store => store.put(entry))
  clearLocalDelete('entries', entry.id)
}

export async function deleteUserEntry(id: string) {
  await runStoreTransaction('entries', 'readwrite', store => {
    store.delete(id)
  })
  recordLocalDelete('entries', id)
}
