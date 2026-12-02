import type { PersonalRecord } from '../domain/library.ts'
import { runStoreRequest, runStoreTransaction } from './database.ts'

export const listPersonalRecords = () => runStoreRequest<PersonalRecord[]>('records', 'readonly', store => store.getAll())

export async function savePersonalRecord(record: PersonalRecord) {
  await runStoreRequest('records', 'readwrite', store => store.put(record))
}

export async function deletePersonalRecord(id: string) {
  await runStoreTransaction('records', 'readwrite', store => { store.delete(id) })
}
