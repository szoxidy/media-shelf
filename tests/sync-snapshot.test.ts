import test from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { decryptSnapshot, deriveSyncCredentials, encryptSnapshot } from '../src/domain/sync-crypto.ts'
import { loadSyncConfig, normalizeSyncUrl, runCloudSync, useShelfSync } from '../src/composables/useShelfSync.ts'
import { openDatabase, runStoreRequest, runStoreTransaction } from '../src/storage/database.ts'
import { listPersonalRecords, savePersonalRecord } from '../src/storage/personal-records.ts'
import { getPrivateBook, importPrivateBook, listPrivateBookMetadata } from '../src/storage/private-books.ts'
import { listReadingDays } from '../src/storage/reading-log.ts'
import {
  applySnapshot,
  exportLocalSnapshot,
  MAX_SNAPSHOT_BYTES,
  mergeSnapshots,
  parseSyncSnapshot,
} from '../src/storage/sync-snapshot.ts'
import type { ShelfSyncSnapshot } from '../src/storage/sync-snapshot.ts'
import { listUserEntries, saveUserEntry } from '../src/storage/user-entries.ts'

function installMockStorage(t: TestContext, initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial))
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const mockStorage = {
    get length() { return store.size },
    key(index: number) { return [...store.keys()][index] ?? null },
    getItem(key: string) { return store.get(key) ?? null },
    setItem(key: string, value: string) { store.set(key, String(value)) },
    removeItem(key: string) { store.delete(key) },
    clear() { store.clear() },
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: mockStorage })
  t.after(() => {
    if (prev) Object.defineProperty(globalThis, 'localStorage', prev)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  return store
}

async function clearAllStores() {
  for (const name of ['books', 'bookFiles', 'records', 'reading', 'entries'] as const) {
    await runStoreTransaction(name, 'readwrite', store => { store.clear() })
  }
}

function emptySnapshot(overrides: Partial<ShelfSyncSnapshot> = {}): ShelfSyncSnapshot {
  return {
    schemaVersion: 1,
    exportedAt: '2026-12-29T10:00:00.000Z',
    records: [],
    entries: [],
    reading: [],
    books: [],
    positions: {},
    ...overrides,
  }
}

test('快照导出仅含元数据与阅读状态，绝不触碰 bookFiles 也不导出同步配置或口令', async t => {
  await clearAllStores()
  const storage = installMockStorage(t, {
    'shelf-position-book-a': 'epubcfi(/6/4!/4/2)',
    'shelf-pdf-page-book-b': '42',
    'shelf-reader-preferences': JSON.stringify({ fontSize: 18, theme: 'paper' }),
    'shelf-theme': 'dark',
    'shelf-sync-config': JSON.stringify({ syncUrl: 'https://sync.example.com' }),
    'shelf-sync-passphrase': 'super-secret-passphrase',
    'unrelated-key': 'ignored',
  })

  const pdfContent = '%PDF-1.4\n本地私密电子书原件字节'
  const file = new File([pdfContent], '私密样书.pdf', { type: 'application/pdf' })
  const { item: imported } = await importPrivateBook(file, 'user-custom-1')
  await saveUserEntry({
    id: 'user-custom-1',
    kind: 'book',
    status: 'current',
    title: '自建书目',
    tags: ['随笔'],
  })
  await savePersonalRecord({
    id: 'user-custom-1',
    status: 'done',
    review: '很耐读。',
    score: 9,
    spoiler: false,
    date: '2026-12-28',
  })
  await runStoreTransaction('reading', 'readwrite', store => {
    store.put({
      id: `2026-12-28:${imported.id}`,
      day: '2026-12-28',
      bookId: imported.id,
      milliseconds: 120_000,
      updatedAt: 1_767_000_000_000,
      chars: 950,
      slots: [0, 0, 120_000, 0],
    })
  })

  // Spy on IndexedDB transactions to prove bookFiles is never touched by export or apply.
  const database = await openDatabase()
  const origTransaction = database.transaction.bind(database)
  const touchedStores: string[] = []
  Object.defineProperty(database, 'transaction', {
    configurable: true,
    value: (...args: Parameters<IDBDatabase['transaction']>) => {
      const names = Array.isArray(args[0]) ? args[0] : [args[0]]
      touchedStores.push(...names)
      return origTransaction(...args)
    },
  })
  t.after(() => Object.defineProperty(database, 'transaction', { configurable: true, value: origTransaction }))

  const snapshot = await exportLocalSnapshot()
  assert.equal(touchedStores.includes('bookFiles'), false)
  assert.equal(snapshot.schemaVersion, 1)
  assert.equal(snapshot.books.length, 1)
  assert.equal(snapshot.books[0].id, imported.id)
  assert.equal('blob' in snapshot.books[0], false)
  assert.deepEqual(snapshot.positions, {
    'shelf-pdf-page-book-b': '42',
    'shelf-position-book-a': 'epubcfi(/6/4!/4/2)',
  })
  assert.equal(snapshot.theme, 'dark')
  assert.equal(snapshot.preferences, JSON.stringify({ fontSize: 18, theme: 'paper' }))
  assert.equal(JSON.stringify(snapshot).includes('super-secret-passphrase'), false)
  assert.equal(JSON.stringify(snapshot).includes('sync.example.com'), false)

  // Applying a merged snapshot with updated metadata + a remote book must never touch or delete bookFiles.
  touchedStores.length = 0
  const incoming = emptySnapshot({
    books: [
      {
        ...snapshot.books[0],
        metadata: { title: '远端修订书名', manualFields: ['title'] },
      },
      {
        id: 'remote-only-book-id',
        filename: '远端书.epub',
        format: 'epub',
        size: 1024,
        addedAt: '2026-12-20T00:00:00.000Z',
        entryId: null,
        trashed: false,
      },
    ],
    positions: { 'shelf-pdf-page-remote-only-book-id': '7' },
  })
  const merged = mergeSnapshots(snapshot, incoming)
  await applySnapshot(merged)
  assert.equal(touchedStores.includes('bookFiles'), false)

  // Original local binary in bookFiles is completely intact, while metadata updated & remote book added.
  const restored = await getPrivateBook(imported.id)
  assert.equal(await restored?.blob.text(), pdfContent)
  assert.equal(restored?.metadata?.title, '远端修订书名')
  const allMeta = await listPrivateBookMetadata()
  assert.equal(allMeta.length, 2)
  assert.equal(storage.get('shelf-pdf-page-remote-only-book-id'), '7')
})

test('applySnapshot 保留未迁移旧版 books.blob，不破坏老数据', async () => {
  await clearAllStores()
  await runStoreTransaction('books', 'readwrite', store => {
    store.put({
      id: 'legacy-inline-blob',
      filename: 'old.pdf',
      format: 'pdf',
      size: 18,
      addedAt: '2025-01-01T00:00:00.000Z',
      entryId: null,
      trashed: false,
      blob: new Blob(['%PDF-1.4\nold-bytes']),
    })
  })
  await applySnapshot(emptySnapshot({
    books: [{
      id: 'legacy-inline-blob',
      filename: 'old.pdf',
      format: 'pdf',
      size: 18,
      addedAt: '2025-01-01T00:00:00.000Z',
      entryId: 'linked-id',
      trashed: false,
    }],
  }))
  const row = await runStoreRequest<{ entryId: string | null; blob?: Blob }>('books', 'readonly', s => s.get('legacy-inline-blob'))
  assert.equal(row.entryId, 'linked-id')
  assert.equal(await row.blob?.text(), '%PDF-1.4\nold-bytes')
})

test('parseSyncSnapshot 严格拦截格式错误、版本不符、不安全链接、原件字段与超大体积', () => {
  assert.throws(() => parseSyncSnapshot(''), /为空/)
  assert.throws(() => parseSyncSnapshot('{bad json'), /JSON/)
  assert.throws(() => parseSyncSnapshot(JSON.stringify({ ...emptySnapshot(), schemaVersion: 2 })), /版本/)
  assert.throws(() => parseSyncSnapshot(JSON.stringify({ ...emptySnapshot(), exportedAt: 'not-a-date' })), /导出时间/)
  assert.throws(() => parseSyncSnapshot(JSON.stringify({
    ...emptySnapshot(),
    positions: { 'shelf-sync-passphrase': 'hijack' },
  })), /无效的阅读位置键/)
  assert.throws(() => parseSyncSnapshot(JSON.stringify({
    ...emptySnapshot(),
    entries: [{ id: 'u1', kind: 'book', status: 'done', title: '恶意书', tags: [], cover: 'javascript:alert(1)' }],
  })), /封面地址不安全/)
  assert.throws(() => parseSyncSnapshot(JSON.stringify({
    ...emptySnapshot(),
    books: [{
      id: 'b1', filename: 'a.epub', format: 'epub', size: 10,
      addedAt: '2026-12-29T00:00:00.000Z', entryId: null, trashed: false,
      blob: 'should-not-exist',
    }],
  })), /不应包含电子书原件/)
  const parsedMobi = parseSyncSnapshot(JSON.stringify({
    ...emptySnapshot(),
    books: [{
      id: 'b-mobi', filename: 'a.azw3', format: 'mobi', size: 2048,
      addedAt: '2026-12-30T00:00:00.000Z', entryId: null, trashed: false,
    }],
  }))
  assert.equal(parsedMobi.books[0].format, 'mobi')
  assert.throws(() => parseSyncSnapshot(JSON.stringify({ ...emptySnapshot(), theme: 'neon' })), /主题设置无效/)
  assert.throws(() => parseSyncSnapshot(JSON.stringify({ ...emptySnapshot(), preferences: '[]' })), /排版偏好/)
  assert.throws(() => parseSyncSnapshot('x'.repeat(MAX_SNAPSHOT_BYTES + 1)), /超出大小上限/)
})

test('mergeSnapshots 对阅读统计、札记、自建条目、书目元数据与阅读位置进行确定性无损合并', () => {
  const local = emptySnapshot({
    reading: [
      {
        id: '2026-12-28:book-1', day: '2026-12-28', bookId: 'book-1',
        milliseconds: 60_000, updatedAt: 1000, chars: 500, slots: [10_000, 50_000, 0, 0],
      },
      {
        id: '2026-12-27:book-1', day: '2026-12-27', bookId: 'book-1',
        milliseconds: 30_000, updatedAt: 500,
      },
    ],
    records: [
      { id: 'newer-local', status: 'done', review: '本机更新', score: 9, spoiler: false, date: '2026-12-29' },
      { id: 'newer-remote', status: 'wish', review: '', spoiler: false, date: '2026-12-20' },
      { id: 'same-day-richer', status: 'current', review: '', spoiler: false, date: '2026-12-28' },
      { id: 'local-only', status: 'done', review: '仅本机', spoiler: false, date: '2026-12-25' },
    ],
    entries: [
      { id: 'user-1', kind: 'book', status: 'current', title: '自建甲', creator: '本机作者', tags: ['历史'] },
    ],
    books: [
      {
        id: 'book-1', filename: 'book1.epub', format: 'epub', size: 5000,
        addedAt: '2026-12-10T00:00:00.000Z', entryId: null, trashed: false,
        metadata: { title: '本机手改标题', manualFields: ['title'], extractedVersion: 1 },
      },
    ],
    positions: {
      'shelf-position-book-1': 'cfi-local',
      'shelf-position-local-only': 'cfi-only-local',
    },
    theme: 'light',
  })

  const remote = emptySnapshot({
    reading: [
      {
        id: '2026-12-28:book-1', day: '2026-12-28', bookId: 'book-1',
        milliseconds: 90_000, updatedAt: 2000, chars: 300, slots: [5_000, 30_000, 55_000, 0],
      },
      {
        id: '2026-12-29:book-2', day: '2026-12-29', bookId: 'book-2',
        milliseconds: 45_000, updatedAt: 3000, chars: 400, slots: [0, 0, 0, 45_000],
      },
    ],
    records: [
      { id: 'newer-local', status: 'current', review: '旧版远端', score: 7, spoiler: false, date: '2026-12-21' },
      { id: 'newer-remote', status: 'done', review: '远端更新', score: 8.5, spoiler: true, date: '2026-12-29' },
      { id: 'same-day-richer', status: 'done', review: '同日完整感想', score: 9.5, spoiler: false, date: '2026-12-28' },
      { id: 'remote-only', status: 'wish', review: '', spoiler: false, date: '2026-12-26' },
    ],
    entries: [
      { id: 'user-1', kind: 'book', status: 'done', title: '自建甲（修订）', summary: '远端补充简介', tags: [] },
      { id: 'user-2', kind: 'movie', status: 'done', title: '远端影片', tags: ['剧情'] },
    ],
    books: [
      {
        id: 'book-1', filename: 'book1.epub', format: 'epub', size: 5000,
        addedAt: '2026-12-12T00:00:00.000Z', entryId: 'user-1', trashed: false,
        metadata: { title: '自动识别标题', summary: '远端简介', manualFields: ['summary'], extractedVersion: 2 },
      },
    ],
    positions: {
      'shelf-position-book-1': 'cfi-remote',
      'shelf-pdf-page-book-2': '18',
    },
    theme: 'dark',
  })

  const merged = mergeSnapshots(local, remote)

  // Reading merges deterministically and commutatively, preserving total >= sum(slots).
  const day28 = merged.reading.find(d => d.id === '2026-12-28:book-1')
  assert.deepEqual(day28, {
    id: '2026-12-28:book-1',
    day: '2026-12-28',
    bookId: 'book-1',
    milliseconds: 115_000,
    updatedAt: 2000,
    chars: 500,
    slots: [10_000, 50_000, 55_000, 0],
  })
  assert.equal(merged.reading.length, 3)
  assert.deepEqual(merged.reading, mergeSnapshots(remote, local).reading)

  // Records merge by newer date / richer content / union.
  const recById = Object.fromEntries(merged.records.map(r => [r.id, r]))
  assert.equal(recById['newer-local'].review, '本机更新')
  assert.equal(recById['newer-remote'].review, '远端更新')
  assert.equal(recById['same-day-richer'].review, '同日完整感想')
  assert.equal(recById['local-only'].review, '仅本机')
  assert.ok(recById['remote-only'])

  // Entries preserve non-empty fields from both sides.
  assert.equal(merged.entries.length, 2)
  const mergedEntry1 = merged.entries.find(e => e.id === 'user-1')!
  assert.equal(mergedEntry1.title, '自建甲（修订）')
  assert.equal(mergedEntry1.creator, '本机作者')
  assert.equal(mergedEntry1.summary, '远端补充简介')
  assert.deepEqual(mergedEntry1.tags, ['历史'])

  // Books merge metadata manualFields from both sides, earliest addedAt, linked entryId.
  const mergedBook1 = merged.books.find(b => b.id === 'book-1')!
  assert.equal(mergedBook1.addedAt, '2026-12-10T00:00:00.000Z')
  assert.equal(mergedBook1.entryId, 'user-1')
  assert.equal(mergedBook1.metadata?.title, '本机手改标题')
  assert.equal(mergedBook1.metadata?.summary, '远端简介')
  assert.deepEqual(mergedBook1.metadata?.manualFields, ['summary', 'title'])
  assert.equal(mergedBook1.metadata?.extractedVersion, 2)

  // Positions & theme respect prefer ('remote' default vs 'local').
  assert.deepEqual(merged.positions, {
    'shelf-pdf-page-book-2': '18',
    'shelf-position-book-1': 'cfi-remote',
    'shelf-position-local-only': 'cfi-only-local',
  })
  assert.equal(merged.theme, 'dark')

  const preferLocal = mergeSnapshots(local, remote, { prefer: 'local' })
  assert.equal(preferLocal.positions['shelf-position-book-1'], 'cfi-local')
  assert.equal(preferLocal.theme, 'light')
})

test('normalizeSyncUrl 仅允许 HTTPS 或本机回环 HTTP', () => {
  assert.equal(normalizeSyncUrl('https://sync.example.com///'), 'https://sync.example.com')
  assert.equal(normalizeSyncUrl('http://127.0.0.1:8787/'), 'http://127.0.0.1:8787')
  assert.equal(normalizeSyncUrl('http://localhost:8787/api/'), 'http://localhost:8787/api')
  assert.throws(() => normalizeSyncUrl(''), /请输入/)
  assert.throws(() => normalizeSyncUrl('http://sync.example.com'), /HTTPS/)
  assert.throws(() => normalizeSyncUrl('https://user:pass@sync.example.com'), /认证信息/)
  assert.throws(() => normalizeSyncUrl('https://sync.example.com/?a=1'), /查询参数/)
})

test('云端同步状态机：首次上传（404 -> PUT v0）只上传密文并携带派生凭证', async t => {
  await clearAllStores()
  installMockStorage(t, { 'shelf-position-b1': 'cfi-1' })
  await savePersonalRecord({ id: 'pub-1', status: 'done', review: '首传感想', spoiler: false, date: '2026-12-29' })

  const passphrase = 'sync-passphrase-initial-01'
  const creds = await deriveSyncCredentials(passphrase)
  const calls: Array<{ url: string; method: string; auth: string | null; body?: Record<string, unknown> }> = []

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const headers = new Headers(init?.headers)
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined
    calls.push({ url, method, auth: headers.get('Authorization'), body })

    if (method === 'GET') return new Response(null, { status: 404 })
    if (method === 'PUT') return new Response(JSON.stringify({ version: 1 }), { status: 200 })
    throw Error(`unexpected method ${method}`)
  }

  const result = await runCloudSync({
    syncUrl: 'https://sync.example.com/',
    passphrase,
    fetchImpl: mockFetch,
  })

  assert.equal(result.version, 1)
  assert.equal(result.pulled, false)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].method, 'GET')
  assert.equal(calls[0].url, `https://sync.example.com/v1/sync/${creds.bucketId}`)
  assert.equal(calls[0].auth, `Bearer ${creds.authToken}`)
  assert.equal(calls[1].method, 'PUT')
  assert.equal(calls[1].body?.expectedVersion, 0)
  assert.equal(JSON.stringify(calls[1].body).includes('首传感想'), false)

  const decrypted = parseSyncSnapshot(await decryptSnapshot(
    calls[1].body!.iv as string,
    calls[1].body!.ciphertext as string,
    creds.encKey,
  ))
  assert.equal(decrypted.records.find(r => r.id === 'pub-1')?.review, '首传感想')
  assert.equal(decrypted.positions['shelf-position-b1'], 'cfi-1')
})

test('云端同步状态机：拉取合并推送（200 -> merge -> PUT vN）保留本机 bookFiles 且同版本续推不回滚本机进度', async t => {
  await clearAllStores()
  const storage = installMockStorage(t, { 'shelf-position-local': 'cfi-local-1' })

  const pdfBytes = '%PDF-1.4\n不可被云同步删掉的原件'
  const { item: localBook } = await importPrivateBook(new File([pdfBytes], '本机原件.pdf', { type: 'application/pdf' }))
  await savePersonalRecord({ id: 'local-rec', status: 'done', review: '本机感想', spoiler: false, date: '2026-12-28' })

  const passphrase = 'sync-passphrase-pull-merge-02'
  const creds = await deriveSyncCredentials(passphrase)

  const remoteSnapshot = emptySnapshot({
    records: [{ id: 'remote-rec', status: 'done', review: '另一台设备的感想', score: 8, spoiler: false, date: '2026-12-29' }],
    entries: [{ id: 'user-remote', kind: 'movie', status: 'done', title: '远端电影', tags: ['科幻'] }],
    reading: [{ id: '2026-12-29:r1', day: '2026-12-29', bookId: 'r1', milliseconds: 180_000, updatedAt: 5000, chars: 1200 }],
    positions: { 'shelf-pdf-page-r1': '33' },
  })
  let serverVersion = 4
  let serverPayload = await encryptSnapshot(JSON.stringify(remoteSnapshot), creds.encKey)
  const putVersions: number[] = []

  const mockFetch: typeof fetch = async (_input, init) => {
    const method = init?.method ?? 'GET'
    if (method === 'GET') {
      return new Response(JSON.stringify({ version: serverVersion, ...serverPayload }), { status: 200 })
    }
    if (method === 'PUT') {
      const body = JSON.parse(String(init?.body)) as { expectedVersion: number; iv: string; ciphertext: string }
      putVersions.push(body.expectedVersion)
      assert.equal(body.expectedVersion, serverVersion)
      serverVersion += 1
      serverPayload = { iv: body.iv, ciphertext: body.ciphertext }
      return new Response(JSON.stringify({ version: serverVersion }), { status: 200 })
    }
    throw Error(`unexpected method ${method}`)
  }

  const first = await runCloudSync({ syncUrl: 'https://sync.example.com', passphrase, fetchImpl: mockFetch })
  assert.equal(first.version, 5)
  assert.equal(first.pulled, true)
  assert.deepEqual(putVersions, [4])

  // Local IDB + localStorage now have merged state, and local bookFiles blob is intact.
  assert.equal((await listPersonalRecords()).length, 2)
  assert.equal((await listUserEntries()).some(e => e.id === 'user-remote'), true)
  assert.equal((await listReadingDays()).find(d => d.id === '2026-12-29:r1')?.milliseconds, 180_000)
  assert.equal(storage.get('shelf-pdf-page-r1'), '33')
  assert.equal(await (await getPrivateBook(localBook.id))?.blob.text(), pdfBytes)

  // Local advances reading position and removes a personal record while remote is still at our lastVersion (5).
  storage.set('shelf-pdf-page-r1', '88')
  assert.equal((await listPersonalRecords()).some(r => r.id === 'local-rec'), true)
  const { deletePersonalRecord } = await import('../src/storage/personal-records.ts')
  await deletePersonalRecord('local-rec')
  assert.equal((await listPersonalRecords()).some(r => r.id === 'local-rec'), false)
  const second = await runCloudSync({
    syncUrl: 'https://sync.example.com',
    passphrase,
    lastSyncUrl: first.syncUrl,
    lastVersion: first.version,
    lastBucketId: first.bucketId,
    fetchImpl: mockFetch,
  })
  assert.equal(second.version, 6)
  assert.equal(second.pulled, false)
  assert.equal(storage.get('shelf-pdf-page-r1'), '88')
  const uploadedAfterSecond = parseSyncSnapshot(await decryptSnapshot(serverPayload.iv, serverPayload.ciphertext, creds.encKey))
  assert.equal(uploadedAfterSecond.positions['shelf-pdf-page-r1'], '88')
  assert.equal(uploadedAfterSecond.records.some(r => r.id === 'local-rec'), false, '同设备删除的札记连续同步不再复活')
  assert.equal(uploadedAfterSecond.records.some(r => r.id === 'remote-rec'), true)

  // Switching to a different sync service that happens to share the same bucketId and version must merge, never overwrite.
  let serverBVersion = second.version
  let serverBPayload = await encryptSnapshot(JSON.stringify(emptySnapshot({
    records: [{ id: 'server-b-only', status: 'done', review: '新服务独有记录', spoiler: false, date: '2026-12-30' }],
  })), creds.encKey)
  const serverBFetch: typeof fetch = async (_input, init) => {
    const method = init?.method ?? 'GET'
    if (method === 'GET') {
      return new Response(JSON.stringify({ version: serverBVersion, ...serverBPayload }), { status: 200 })
    }
    if (method === 'PUT') {
      const body = JSON.parse(String(init?.body)) as { expectedVersion: number; iv: string; ciphertext: string }
      assert.equal(body.expectedVersion, serverBVersion)
      serverBVersion += 1
      serverBPayload = { iv: body.iv, ciphertext: body.ciphertext }
      return new Response(JSON.stringify({ version: serverBVersion }), { status: 200 })
    }
    throw Error(`unexpected method ${method}`)
  }
  const switched = await runCloudSync({
    syncUrl: 'https://sync-b.example.com',
    passphrase,
    lastSyncUrl: second.syncUrl,
    lastVersion: second.version,
    lastBucketId: second.bucketId,
    fetchImpl: serverBFetch,
  })
  assert.equal(switched.pulled, true)
  assert.equal(switched.syncUrl, 'https://sync-b.example.com')
  assert.equal((await listPersonalRecords()).some(r => r.id === 'server-b-only'), true)
  const uploadedToServerB = parseSyncSnapshot(await decryptSnapshot(serverBPayload.iv, serverBPayload.ciphertext, creds.encKey))
  assert.equal(uploadedToServerB.records.some(r => r.id === 'server-b-only'), true, '切换服务地址后绝不覆盖新服务独有记录')
})

test('云端同步状态机：409 冲突自动解密重合并并重试一次 PUT，403 返回明确鉴权错误', async t => {
  await clearAllStores()
  installMockStorage(t)
  await savePersonalRecord({ id: 'rec-local', status: 'done', review: '本地新增', spoiler: false, date: '2026-12-29' })

  const passphrase = 'sync-passphrase-conflict-03'
  const creds = await deriveSyncCredentials(passphrase)

  const v2Payload = await encryptSnapshot(JSON.stringify(emptySnapshot({
    reading: [{ id: '2026-12-29:b1', day: '2026-12-29', bookId: 'b1', milliseconds: 60_000, updatedAt: 1000 }],
  })), creds.encKey)
  const v3ConflictPayload = await encryptSnapshot(JSON.stringify(emptySnapshot({
    records: [{ id: 'rec-concurrent', status: 'done', review: '并发设备新增', spoiler: false, date: '2026-12-29' }],
    reading: [{ id: '2026-12-29:b1', day: '2026-12-29', bookId: 'b1', milliseconds: 150_000, updatedAt: 2000 }],
  })), creds.encKey)

  let putAttempts = 0
  let finalPutBody: { expectedVersion: number; iv: string; ciphertext: string } | undefined

  const conflictFetch: typeof fetch = async (_input, init) => {
    const method = init?.method ?? 'GET'
    if (method === 'GET') {
      return new Response(JSON.stringify({ version: 2, ...v2Payload }), { status: 200 })
    }
    if (method === 'PUT') {
      putAttempts += 1
      const body = JSON.parse(String(init?.body)) as { expectedVersion: number; iv: string; ciphertext: string }
      if (putAttempts === 1) {
        assert.equal(body.expectedVersion, 2)
        return new Response(JSON.stringify({ version: 3, ...v3ConflictPayload }), { status: 409 })
      }
      assert.equal(body.expectedVersion, 3)
      finalPutBody = body
      return new Response(JSON.stringify({ version: 4 }), { status: 200 })
    }
    throw Error(`unexpected method ${method}`)
  }

  const result = await runCloudSync({ syncUrl: 'http://127.0.0.1:8787', passphrase, fetchImpl: conflictFetch })
  assert.equal(putAttempts, 2)
  assert.equal(result.version, 4)

  const uploaded = parseSyncSnapshot(await decryptSnapshot(finalPutBody!.iv, finalPutBody!.ciphertext, creds.encKey))
  assert.equal(uploaded.records.some(r => r.id === 'rec-local'), true)
  assert.equal(uploaded.records.some(r => r.id === 'rec-concurrent'), true)
  assert.equal(uploaded.reading.find(d => d.id === '2026-12-29:b1')?.milliseconds, 150_000)

  // Verify local IDB also received the re-merged concurrent record.
  assert.equal((await listPersonalRecords()).some(r => r.id === 'rec-concurrent'), true)

  // 403 auth error
  await assert.rejects(
    runCloudSync({
      syncUrl: 'https://sync.example.com',
      passphrase,
      fetchImpl: async () => new Response(null, { status: 403 }),
    }),
    /口令不匹配或无权访问/,
  )

  // 413 payload too large
  await assert.rejects(
    runCloudSync({
      syncUrl: 'https://sync.example.com',
      passphrase,
      fetchImpl: async (_input, init) => init?.method === 'GET'
        ? new Response(null, { status: 404 })
        : new Response(null, { status: 413 }),
    }),
    /超出服务端上限/,
  )

  // Network failure
  await assert.rejects(
    runCloudSync({
      syncUrl: 'https://sync.example.com',
      passphrase,
      fetchImpl: async () => { throw new TypeError('Failed to fetch') },
    }),
    /无法连接同步服务/,
  )

  // Persistent 409 stops after one retry instead of looping
  await assert.rejects(
    runCloudSync({
      syncUrl: 'https://sync.example.com',
      passphrase,
      fetchImpl: async (_input, init) => {
        if ((init?.method ?? 'GET') === 'GET') {
          return new Response(JSON.stringify({ version: 2, ...v2Payload }), { status: 200 })
        }
        return new Response(JSON.stringify({ version: 3, ...v3ConflictPayload }), { status: 409 })
      },
    }),
    /同步冲突/,
  )
})

test('useShelfSync 默认不持久化明文口令，勾选记住后仅写入独立键，取消勾选立即清除', t => {
  const storage = installMockStorage(t)
  const sync = useShelfSync()
  assert.equal(sync.rememberPassphrase.value, false)

  sync.syncUrl.value = 'https://sync.example.com'
  sync.passphrase.value = 'my-private-passphrase'
  sync.persistPassphrasePreference()
  assert.equal(storage.get('shelf-sync-passphrase'), undefined)
  assert.equal(storage.get('shelf-sync-config')?.includes('my-private-passphrase'), false)
  assert.equal(loadSyncConfig().syncUrl, 'https://sync.example.com')

  sync.rememberPassphrase.value = true
  sync.persistPassphrasePreference()
  assert.equal(storage.get('shelf-sync-passphrase'), 'my-private-passphrase')
  assert.equal(storage.get('shelf-sync-config')?.includes('my-private-passphrase'), false)

  sync.rememberPassphrase.value = false
  sync.persistPassphrasePreference()
  assert.equal(storage.get('shelf-sync-passphrase'), undefined)
})

test('复审反例：本机 PDF 第 80 页不被云端未动过的第 12 页覆盖，主动向回翻到第 50 页也不被取大拉回', async t => {
  await clearAllStores()
  const storage = installMockStorage(t, { 'shelf-pdf-page-pdf1': '12' })
  const passphrase = 'sync-passphrase-pdf-position-04'
  const creds = await deriveSyncCredentials(passphrase)

  let serverVersion = 0
  let serverPayload: { iv: string; ciphertext: string } | null = null
  const mockFetch: typeof fetch = async (_input, init) => {
    const method = init?.method ?? 'GET'
    if (method === 'GET') {
      if (!serverPayload) return new Response(null, { status: 404 })
      return new Response(JSON.stringify({ version: serverVersion, ...serverPayload }), { status: 200 })
    }
    const body = JSON.parse(String(init?.body)) as { expectedVersion: number; iv: string; ciphertext: string }
    if (body.expectedVersion !== serverVersion) {
      return new Response(JSON.stringify({ version: serverVersion, ...serverPayload }), { status: 409 })
    }
    serverVersion += 1
    serverPayload = { iv: body.iv, ciphertext: body.ciphertext }
    return new Response(JSON.stringify({ version: serverVersion }), { status: 200 })
  }

  // v1: both synced at PDF page 12
  const v1 = await runCloudSync({ syncUrl: 'https://sync.example.com', passphrase, fetchImpl: mockFetch })
  assert.equal(v1.version, 1)

  // Device B updates another record and pushes v2 while leaving pdf1 untouched at page 12
  const deviceBSnap = emptySnapshot({
    records: [{ id: 'other-book', status: 'done', review: '另一设备新增笔记', spoiler: false, date: '2026-12-30' }],
    positions: { 'shelf-pdf-page-pdf1': '12' },
  })
  serverVersion = 2
  serverPayload = await encryptSnapshot(JSON.stringify(deviceBSnap), creds.encKey)

  // Local Device A reads pdf1 to page 80
  storage.set('shelf-pdf-page-pdf1', '80')

  const v3 = await runCloudSync({
    syncUrl: 'https://sync.example.com',
    passphrase,
    lastSyncUrl: v1.syncUrl,
    lastVersion: v1.version,
    lastBucketId: v1.bucketId,
    fetchImpl: mockFetch,
  })
  assert.equal(storage.get('shelf-pdf-page-pdf1'), '80', '本机已读到第 80 页不应被远端未动过的第 12 页覆盖')
  assert.equal(v3.snapshot.positions['shelf-pdf-page-pdf1'], '80')

  // Device B writes another record at v4 while pdf1 stays at 80
  const deviceBSnap2 = emptySnapshot({
    records: [
      { id: 'other-book', status: 'done', review: '另一设备新增笔记', spoiler: false, date: '2026-12-30' },
      { id: 'other-book-2', status: 'wish', review: '', spoiler: false, date: '2026-12-30' },
    ],
    positions: { 'shelf-pdf-page-pdf1': '80' },
  })
  serverVersion = 4
  serverPayload = await encryptSnapshot(JSON.stringify(deviceBSnap2), creds.encKey)

  // Local Device A actively flips BACK from page 80 to page 50
  storage.set('shelf-pdf-page-pdf1', '50')

  const v5 = await runCloudSync({
    syncUrl: 'https://sync.example.com',
    passphrase,
    lastSyncUrl: v3.syncUrl,
    lastVersion: v3.version,
    lastBucketId: v3.bucketId,
    fetchImpl: mockFetch,
  })
  assert.equal(storage.get('shelf-pdf-page-pdf1'), '50', '主动向回翻到第 50 页不得被简单取最大页拉回 80')
  assert.equal(v5.snapshot.positions['shelf-pdf-page-pdf1'], '50')
})

test('复审反例：跨设备删除札记可传播且不复活，同时不误删旧设备独有数据，手动合并导入不删本地', async t => {
  await clearAllStores()
  installMockStorage(t)
  await savePersonalRecord({ id: 'rec-shared-del', status: 'done', review: '待删除札记', spoiler: false, date: '2026-12-28' })
  await savePersonalRecord({ id: 'rec-shared-keep', status: 'done', review: '保留札记', spoiler: false, date: '2026-12-28' })

  const passphrase = 'sync-passphrase-delete-prop-05'
  const creds = await deriveSyncCredentials(passphrase)
  let serverVersion = 0
  let serverPayload: { iv: string; ciphertext: string } | null = null
  const mockFetch: typeof fetch = async (_input, init) => {
    const method = init?.method ?? 'GET'
    if (method === 'GET') {
      if (!serverPayload) return new Response(null, { status: 404 })
      return new Response(JSON.stringify({ version: serverVersion, ...serverPayload }), { status: 200 })
    }
    const body = JSON.parse(String(init?.body)) as { expectedVersion: number; iv: string; ciphertext: string }
    if (body.expectedVersion !== serverVersion) {
      return new Response(JSON.stringify({ version: serverVersion, ...serverPayload }), { status: 409 })
    }
    serverVersion += 1
    serverPayload = { iv: body.iv, ciphertext: body.ciphertext }
    return new Response(JSON.stringify({ version: serverVersion }), { status: 200 })
  }

  // v1: initial sync has both records
  const v1 = await runCloudSync({ syncUrl: 'https://sync.example.com', passphrase, fetchImpl: mockFetch })

  // Device B pushes v2 adding rec-b-only while still having rec-shared-del
  serverVersion = 2
  serverPayload = await encryptSnapshot(JSON.stringify(emptySnapshot({
    records: [
      { id: 'rec-shared-del', status: 'done', review: '待删除札记', spoiler: false, date: '2026-12-28' },
      { id: 'rec-shared-keep', status: 'done', review: '保留札记', spoiler: false, date: '2026-12-28' },
      { id: 'rec-b-only', status: 'done', review: '设备 B 新增', spoiler: false, date: '2026-12-30' },
    ],
  })), creds.encKey)

  // Local Device A deletes rec-shared-del and syncs against v2 (version changed!)
  const { deletePersonalRecord } = await import('../src/storage/personal-records.ts')
  await deletePersonalRecord('rec-shared-del')

  const v3 = await runCloudSync({
    syncUrl: 'https://sync.example.com',
    passphrase,
    lastSyncUrl: v1.syncUrl,
    lastVersion: v1.version,
    lastBucketId: v1.bucketId,
    fetchImpl: mockFetch,
  })
  assert.equal((await listPersonalRecords()).some(r => r.id === 'rec-shared-del'), false, '远端版本变化时本机已删札记不应复活')
  assert.equal((await listPersonalRecords()).some(r => r.id === 'rec-b-only'), true, '远端新增札记应被拉回')
  assert.equal(v3.snapshot.records.some(r => r.id === 'rec-shared-del'), false)

  // Manual importBackup of a backup missing rec-b-only must NOT delete local rec-b-only
  const sync = useShelfSync()
  const partialBackup = new File([JSON.stringify(emptySnapshot({
    records: [{ id: 'rec-imported', status: 'wish', review: '手工导入', spoiler: false, date: '2026-12-30' }],
  }))], 'backup.json', { type: 'application/json' })
  const importedOk = await sync.importBackup(partialBackup)
  assert.equal(importedOk, true)
  const afterImport = await listPersonalRecords()
  assert.equal(afterImport.some(r => r.id === 'rec-b-only'), true, '手动合并导入不得删除本机既有札记')
  assert.equal(afterImport.some(r => r.id === 'rec-imported'), true)
})

test('复审反例：同书同日早 20 分晚 30 分合并后总时长与分时总和均为 50 分，重复同步不重复相加', () => {
  const min = 60_000
  const morning = emptySnapshot({
    reading: [{
      id: '2026-12-30:book-1',
      day: '2026-12-30',
      bookId: 'book-1',
      milliseconds: 20 * min,
      updatedAt: 1000,
      slots: [0, 20 * min, 0, 0],
    }],
  })
  const evening = emptySnapshot({
    reading: [{
      id: '2026-12-30:book-1',
      day: '2026-12-30',
      bookId: 'book-1',
      milliseconds: 30 * min,
      updatedAt: 2000,
      slots: [0, 0, 0, 30 * min],
    }],
  })

  const merged = mergeSnapshots(morning, evening)
  const day = merged.reading[0]
  assert.deepEqual(day.slots, [0, 20 * min, 0, 30 * min])
  assert.equal(day.milliseconds, 50 * min, '总时长应与分时之和一致为 50 分钟')

  // Repeated merge with either side or self must be idempotent (never double-add)
  const again = mergeSnapshots(merged, evening)
  assert.equal(again.reading[0].milliseconds, 50 * min)
  assert.deepEqual(again.reading[0].slots, [0, 20 * min, 0, 30 * min])
})

test('复审反例：两份各 71 条×20000 汉字有效快照合并超 8 MiB 时，推送前拦截且不写回本机；PUT 失败也不覆盖本机', async t => {
  await clearAllStores()
  const storage = installMockStorage(t, { 'shelf-pdf-page-stay': '10' })

  const bigReview = '汉'.repeat(20_000)
  const makeEntries = (prefix: string) => Array.from({ length: 71 }, (_, idx) => ({
    id: `${prefix}-${String(idx).padStart(2, '0')}`,
    kind: 'book' as const,
    status: 'done' as const,
    title: `条目 ${prefix}-${idx}`,
    tags: [] as string[],
    review: bigReview,
  }))

  const localEntries = makeEntries('local')
  const remoteEntries = makeEntries('remote')
  for (const entry of localEntries) await saveUserEntry(entry)

  const localSnap = await exportLocalSnapshot()
  const localBytes = new TextEncoder().encode(JSON.stringify(localSnap)).byteLength
  assert.ok(localBytes > 4_000_000 && localBytes < MAX_SNAPSHOT_BYTES)

  const remoteSnap = emptySnapshot({
    entries: remoteEntries,
    positions: { 'shelf-pdf-page-remote-should-not-apply': '99' },
  })
  const remoteJson = JSON.stringify(remoteSnap)
  const remoteBytes = new TextEncoder().encode(remoteJson).byteLength
  assert.ok(remoteBytes > 4_000_000 && remoteBytes < MAX_SNAPSHOT_BYTES)
  assert.ok(localBytes + remoteBytes > MAX_SNAPSHOT_BYTES)

  const passphrase = 'sync-passphrase-oversize-06'
  const creds = await deriveSyncCredentials(passphrase)
  const remoteEnc = await encryptSnapshot(remoteJson, creds.encKey)
  let putCalled = false

  await assert.rejects(
    runCloudSync({
      syncUrl: 'https://sync.example.com',
      passphrase,
      fetchImpl: async (_input, init) => {
        if ((init?.method ?? 'GET') === 'GET') {
          return new Response(JSON.stringify({ version: 1, ...remoteEnc }), { status: 200 })
        }
        putCalled = true
        return new Response(JSON.stringify({ version: 2 }), { status: 200 })
      },
    }),
    /超出.*上限|8\s*MB|8\s*MiB/,
  )
  assert.equal(putCalled, false, '合并后超限时不应发起 PUT')
  assert.equal((await listUserEntries()).length, 71, '合并超限失败时不得先将远端条目写回本机')
  assert.equal(storage.get('shelf-pdf-page-remote-should-not-apply'), undefined, '失败时不得先改写本机阅读位置')

  // Even when merged snapshot is small, if PUT fails (e.g. network error or 413), local IDB must NOT be overwritten
  await clearAllStores()
  await savePersonalRecord({ id: 'only-local', status: 'done', review: '本地原样', spoiler: false, date: '2026-12-30' })
  const smallRemote = await encryptSnapshot(JSON.stringify(emptySnapshot({
    records: [{ id: 'from-remote-on-failed-put', status: 'done', review: '失败时不该落本机', spoiler: false, date: '2026-12-30' }],
    positions: { 'shelf-pdf-page-stay': '77' },
  })), creds.encKey)

  await assert.rejects(
    runCloudSync({
      syncUrl: 'https://sync.example.com',
      passphrase,
      fetchImpl: async (_input, init) => {
        if ((init?.method ?? 'GET') === 'GET') {
          return new Response(JSON.stringify({ version: 1, ...smallRemote }), { status: 200 })
        }
        return new Response(null, { status: 413 })
      },
    }),
    /上限/,
  )
  assert.equal((await listPersonalRecords()).some(r => r.id === 'from-remote-on-failed-put'), false, 'PUT 413 失败时不得已改写本机 IDB')
  assert.equal(storage.get('shelf-pdf-page-stay'), '10', 'PUT 413 失败时不得已改写本机位置')
})

test('阅读统计按设备归属区分独立增量与共享历史：同时段双端累加准确，重复同步严格幂等', () => {
  const min = 60_000
  // Both devices started from shared legacy 10m in morning slot, then Device A read +20m and Device B read +15m in the SAME morning slot.
  const devA = emptySnapshot({
    reading: [{
      id: '2026-12-31:book-1',
      day: '2026-12-31',
      bookId: 'book-1',
      milliseconds: 30 * min,
      updatedAt: 1000,
      chars: 3000,
      slots: [0, 30 * min, 0, 0],
      devices: {
        'dev-aaaa1111': { milliseconds: 20 * min, chars: 2000, slots: [0, 20 * min, 0, 0] },
      },
    }],
  })
  const devB = emptySnapshot({
    reading: [{
      id: '2026-12-31:book-1',
      day: '2026-12-31',
      bookId: 'book-1',
      milliseconds: 25 * min,
      updatedAt: 2000,
      chars: 2500,
      slots: [0, 25 * min, 0, 0],
      devices: {
        'dev-bbbb2222': { milliseconds: 15 * min, chars: 1500, slots: [0, 15 * min, 0, 0] },
      },
    }],
  })

  const merged = mergeSnapshots(devA, devB)
  const day = merged.reading[0]
  assert.equal(day.milliseconds, 45 * min)
  assert.equal(day.chars, 4500)
  assert.deepEqual(day.slots, [0, 45 * min, 0, 0])

  // Repeated sync with either side or self must stay exactly 45m / 4500 chars.
  const repeat1 = mergeSnapshots(merged, devB)
  const repeat2 = mergeSnapshots(repeat1, devA)
  const repeat3 = mergeSnapshots(repeat2, merged)
  assert.equal(repeat3.reading[0].milliseconds, 45 * min)
  assert.equal(repeat3.reading[0].chars, 4500)
  assert.deepEqual(repeat3.reading[0].slots, [0, 45 * min, 0, 0])
  // Commutative check
  assert.deepEqual(mergeSnapshots(devB, devA).reading, merged.reading)
})

test('跨设备删除传播到另一台已同步设备、并发修改胜过删除、旧设备独有数据不被误删，且旧 books.blob 受保护', async t => {
  await clearAllStores()
  installMockStorage(t)
  const { saveReadingPosition } = await import('../src/storage/browser-storage.ts')
  saveReadingPosition('shelf-pdf-page-p1', '40', 1000)
  // Re-writing the exact same value must NOT bump timestamp
  saveReadingPosition('shelf-pdf-page-p1', '40', 9999)
  const snapPos = await exportLocalSnapshot()
  assert.equal(snapPos.positionUpdatedAt?.['shelf-pdf-page-p1'], 1000)
  // Flipping back to page 25 DOES bump timestamp
  saveReadingPosition('shelf-pdf-page-p1', '25', 5000)

  const localMovedBack = await exportLocalSnapshot()
  const remoteEarlierMove = emptySnapshot({
    positions: { 'shelf-pdf-page-p1': '90' },
    positionUpdatedAt: { 'shelf-pdf-page-p1': 3000 },
  })
  const resolvedPos = mergeSnapshots(localMovedBack, remoteEarlierMove, { mode: 'cloud', prefer: 'remote' })
  assert.equal(resolvedPos.positions['shelf-pdf-page-p1'], '25', '并发翻页按较新修改时间胜出，支持主动向回翻')

  // Simulate Device B synced at v1 with rec-del & rec-edit, plus a legacy inline blob book
  await clearAllStores()
  installMockStorage(t)
  await savePersonalRecord({ id: 'rec-del', status: 'done', review: '稍后被设备A删', spoiler: false, date: '2026-12-28' })
  await savePersonalRecord({ id: 'rec-edit', status: 'current', review: '旧内容', spoiler: false, date: '2026-12-28' })
  await runStoreTransaction('books', 'readwrite', store => {
    store.put({
      id: 'legacy-blob-protected',
      filename: 'old.pdf',
      format: 'pdf',
      size: 12,
      addedAt: '2025-01-01T00:00:00.000Z',
      entryId: null,
      trashed: false,
      blob: new Blob(['%PDF-1.4\nkeep']),
    })
  })

  const passphrase = 'sync-passphrase-propagation-07'
  const creds = await deriveSyncCredentials(passphrase)
  let serverVersion = 0
  let serverPayload: { iv: string; ciphertext: string } | null = null
  const mockFetch: typeof fetch = async (_input, init) => {
    const method = init?.method ?? 'GET'
    if (method === 'GET') {
      if (!serverPayload) return new Response(null, { status: 404 })
      return new Response(JSON.stringify({ version: serverVersion, ...serverPayload }), { status: 200 })
    }
    const body = JSON.parse(String(init?.body)) as { expectedVersion: number; iv: string; ciphertext: string }
    if (body.expectedVersion !== serverVersion) {
      return new Response(JSON.stringify({ version: serverVersion, ...serverPayload }), { status: 409 })
    }
    serverVersion += 1
    serverPayload = { iv: body.iv, ciphertext: body.ciphertext }
    return new Response(JSON.stringify({ version: serverVersion }), { status: 200 })
  }

  // Device B syncs v1 (establishes baseline)
  const v1 = await runCloudSync({ syncUrl: 'https://sync.example.com', passphrase, fetchImpl: mockFetch })

  // Device B edits rec-edit locally
  await savePersonalRecord({ id: 'rec-edit', status: 'done', review: '设备B并发改过的新内容', spoiler: false, date: '2026-12-31' })

  // Meanwhile Device A deleted rec-del, rec-edit, and legacy-blob-protected in v2
  serverVersion = 2
  serverPayload = await encryptSnapshot(JSON.stringify(emptySnapshot({
    deletions: {
      records: { 'rec-del': 10_000, 'rec-edit': 10_000 },
      books: { 'legacy-blob-protected': 10_000 },
    },
  })), creds.encKey)

  const v3 = await runCloudSync({
    syncUrl: 'https://sync.example.com',
    passphrase,
    lastSyncUrl: v1.syncUrl,
    lastVersion: v1.version,
    lastBucketId: v1.bucketId,
    fetchImpl: mockFetch,
  })
  const bRecords = await listPersonalRecords()
  assert.equal(bRecords.some(r => r.id === 'rec-del'), false, '未改动条目应随远端删除传播从本机 IDB 删除')
  assert.equal(bRecords.find(r => r.id === 'rec-edit')?.review, '设备B并发改过的新内容', '并发修改应胜过远端删除不丢正文')
  assert.equal(v3.snapshot.records.some(r => r.id === 'rec-del'), false)
  const protectedBook = await runStoreRequest<{ blob?: Blob } | undefined>('books', 'readonly', s => s.get('legacy-blob-protected'))
  assert.equal(await protectedBook?.blob?.text(), '%PDF-1.4\nkeep', '旧版 books.blob 即使遇到 book 墓碑也绝不被删除')

  // Old Device C (never synced before: no lastSyncUrl/lastVersion) has unique record rec-c-only -> must NOT be deleted!
  await clearAllStores()
  installMockStorage(t)
  await savePersonalRecord({ id: 'rec-c-only', status: 'done', review: '旧设备独有数据', spoiler: false, date: '2026-12-20' })
  const v4 = await runCloudSync({ syncUrl: 'https://sync.example.com', passphrase, fetchImpl: mockFetch })
  assert.equal(v4.snapshot.records.some(r => r.id === 'rec-c-only'), true, '旧设备首次同步不得误删其独有记录')
  assert.equal((await listPersonalRecords()).some(r => r.id === 'rec-c-only'), true)
})

test('导出校验最终 JSON 字节与可回读性，推送前校验加密请求体字节上限且断网/双409不覆盖本机', async t => {
  await clearAllStores()
  const storage = installMockStorage(t, { 'shelf-pdf-page-safe': '15' })
  const { serializeSyncSnapshot } = await import('../src/storage/sync-snapshot.ts')

  // 145 entries × 20,000 CJK chars ≈ 8.7 MB UTF-8 -> serializeSyncSnapshot rejects before export
  const big = '汉'.repeat(20_000)
  const oversizeSnap = emptySnapshot({
    entries: Array.from({ length: 145 }, (_, idx) => ({
      id: `over-${idx}`,
      kind: 'book' as const,
      status: 'done' as const,
      title: `超限条目 ${idx}`,
      tags: [],
      review: big,
    })),
  })
  assert.throws(() => serializeSyncSnapshot(oversizeSnap, { pretty: true, verifyReadable: true }), /超出 8 MiB 上限/)

  // Encrypted PUT envelope limit check (e.g. 2 MiB Worker limit): ~1.7 MiB plaintext becomes ~2.27 MiB base64 JSON -> rejected BEFORE PUT!
  await clearAllStores()
  const mediumEntries = Array.from({ length: 30 }, (_, idx) => ({
    id: `med-${idx}`,
    kind: 'book' as const,
    status: 'done' as const,
    title: `中等条目 ${idx}`,
    tags: [],
    review: big,
  }))
  for (const e of mediumEntries) await saveUserEntry(e)

  const passphrase = 'sync-passphrase-envelope-08'
  const creds = await deriveSyncCredentials(passphrase)
  const remoteSmall = await encryptSnapshot(JSON.stringify(emptySnapshot({
    records: [{ id: 'should-not-land-local', status: 'done', review: '未成功上传不应落本机', spoiler: false, date: '2026-12-31' }],
    positions: { 'shelf-pdf-page-safe': '99' },
  })), creds.encKey)

  let putAttempts = 0
  await assert.rejects(
    runCloudSync({
      syncUrl: 'https://sync.example.com',
      passphrase,
      maxRequestBytes: 2 * 1024 * 1024,
      fetchImpl: async (_input, init) => {
        if ((init?.method ?? 'GET') === 'GET') {
          return new Response(JSON.stringify({ version: 1, ...remoteSmall }), { status: 200 })
        }
        putAttempts++
        return new Response(JSON.stringify({ version: 2 }), { status: 200 })
      },
    }),
    /加密后同步请求体.*超出服务端上限/,
  )
  assert.equal(putAttempts, 0, '加密封装超服务端上限时应在 PUT 前拦截')
  assert.equal((await listPersonalRecords()).some(r => r.id === 'should-not-land-local'), false)
  assert.equal(storage.get('shelf-pdf-page-safe'), '15')

  // Network disconnect during PUT after pulling remote must NOT overwrite local
  await clearAllStores()
  await savePersonalRecord({ id: 'local-safe', status: 'done', review: '断网保护', spoiler: false, date: '2026-12-31' })
  await assert.rejects(
    runCloudSync({
      syncUrl: 'https://sync.example.com',
      passphrase,
      fetchImpl: async (_input, init) => {
        if ((init?.method ?? 'GET') === 'GET') {
          return new Response(JSON.stringify({ version: 1, ...remoteSmall }), { status: 200 })
        }
        throw new TypeError('Failed to fetch')
      },
    }),
    /无法连接同步服务/,
  )
  assert.equal((await listPersonalRecords()).some(r => r.id === 'should-not-land-local'), false)
  assert.equal(storage.get('shelf-pdf-page-safe'), '15')

  // Double 409 conflict must NOT overwrite local either
  await assert.rejects(
    runCloudSync({
      syncUrl: 'https://sync.example.com',
      passphrase,
      fetchImpl: async (_input, init) => {
        if ((init?.method ?? 'GET') === 'GET') {
          return new Response(JSON.stringify({ version: 1, ...remoteSmall }), { status: 200 })
        }
        return new Response(JSON.stringify({ version: 2, ...remoteSmall }), { status: 409 })
      },
    }),
    /同步冲突/,
  )
  assert.equal((await listPersonalRecords()).some(r => r.id === 'should-not-land-local'), false)
  assert.equal(storage.get('shelf-pdf-page-safe'), '15')
})
