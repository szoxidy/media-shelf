import type { PersonalRecord } from '../domain/library.ts'
import { runStoreRequest } from './database.ts'

export const listPersonalRecords = () => runStoreRequest<PersonalRecord[]>('records', 'readonly', store => store.getAll())

export async function savePersonalRecord(record: PersonalRecord) {
  await runStoreRequest('records', 'readwrite', store => store.put(record))
}
