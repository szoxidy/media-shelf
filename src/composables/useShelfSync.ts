import { ref } from 'vue'
import { decryptSnapshot, deriveSyncCredentials, encryptSnapshot } from '../domain/sync-crypto.ts'
import { localDay } from '../domain/reading.ts'
import { downloadBlob } from '../infrastructure/download.ts'
import { readStorage, removeStorage, storageKeys, writeStorage } from '../storage/browser-storage.ts'
import {
  applySnapshot,
  attachSameRevisionDeletions,
  buildSyncBaseline,
  exportLocalSnapshot,
  loadSyncBaseline,
  MAX_SNAPSHOT_BYTES,
  MAX_SYNC_ENVELOPE_BYTES,
  mergeSnapshots,
  parseSyncSnapshot,
  saveSyncBaseline,
  serializeSyncSnapshot,
  syncLocalDeletesFromSnapshot,
  utf8ByteLength,
} from '../storage/sync-snapshot.ts'
import type { ShelfSyncSnapshot } from '../storage/sync-snapshot.ts'

export const SHELF_SYNCED_EVENT = 'shelf:synced'

export interface ShelfSyncConfig {
  syncUrl: string
  lastSyncAt?: string
  lastSyncUrl?: string
  lastVersion?: number
  lastBucketId?: string
  rememberPassphrase?: boolean
}

export interface RemoteSyncEnvelope {
  version: number
  iv: string
  ciphertext: string
  updatedAt?: string
}

export interface CloudSyncResult {
  version: number
  syncedAt: string
  syncUrl: string
  bucketId: string
  pulled: boolean
  snapshot: ShelfSyncSnapshot
}

export function normalizeSyncUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) throw Error('请输入同步服务地址。')
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw Error('同步服务地址格式无效。')
  }
  if (url.username || url.password || url.search || url.hash) {
    throw Error('同步服务地址不能包含认证信息、查询参数或锚点。')
  }
  const isLocalHttp = url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
  if (url.protocol !== 'https:' && !isLocalHttp) {
    throw Error('同步服务地址须为 HTTPS 链接（本机调试支持 http://127.0.0.1 或 http://localhost）。')
  }
  const pathname = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '')
  return `${url.origin}${pathname}`
}

export function loadSyncConfig(): ShelfSyncConfig {
  const raw = readStorage(storageKeys.syncConfig)
  if (!raw) return { syncUrl: '', rememberPassphrase: false }
  try {
    const parsed = JSON.parse(raw) as Partial<ShelfSyncConfig>
    return {
      syncUrl: typeof parsed.syncUrl === 'string' ? parsed.syncUrl : '',
      lastSyncAt: typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : undefined,
      lastSyncUrl: typeof parsed.lastSyncUrl === 'string' ? parsed.lastSyncUrl : undefined,
      lastVersion: typeof parsed.lastVersion === 'number' && Number.isInteger(parsed.lastVersion) && parsed.lastVersion >= 0
        ? parsed.lastVersion
        : undefined,
      lastBucketId: typeof parsed.lastBucketId === 'string' ? parsed.lastBucketId : undefined,
      rememberPassphrase: parsed.rememberPassphrase === true,
    }
  } catch {
    return { syncUrl: '', rememberPassphrase: false }
  }
}

export function saveSyncConfig(config: ShelfSyncConfig) {
  writeStorage(storageKeys.syncConfig, JSON.stringify({
    syncUrl: config.syncUrl,
    ...(config.lastSyncAt ? { lastSyncAt: config.lastSyncAt } : {}),
    ...(config.lastSyncUrl ? { lastSyncUrl: config.lastSyncUrl } : {}),
    ...(config.lastVersion !== undefined ? { lastVersion: config.lastVersion } : {}),
    ...(config.lastBucketId ? { lastBucketId: config.lastBucketId } : {}),
    rememberPassphrase: Boolean(config.rememberPassphrase),
  }))
}

export function notifyShelfSynced() {
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent(SHELF_SYNCED_EVENT))
  }
}

function parseRemoteEnvelope(raw: unknown): RemoteSyncEnvelope | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const candidate = raw as Record<string, unknown>
  const source = candidate.current && typeof candidate.current === 'object' && !Array.isArray(candidate.current)
    ? candidate.current as Record<string, unknown>
    : candidate
  if (
    typeof source.version !== 'number'
    || !Number.isInteger(source.version)
    || source.version < 1
    || typeof source.iv !== 'string'
    || typeof source.ciphertext !== 'string'
  ) {
    return null
  }
  return {
    version: source.version,
    iv: source.iv,
    ciphertext: source.ciphertext,
    ...(typeof source.updatedAt === 'string' ? { updatedAt: source.updatedAt } : {}),
  }
}

function mapHttpError(status: number): Error {
  if (status === 401 || status === 403) return Error('同步口令不匹配或无权访问该同步空间。')
  if (status === 413) return Error('同步数据超出服务端上限，请精简长感想或自建封面图片后重试。')
  if (status === 429) return Error('同步请求过于频繁，请稍后再试。')
  return Error(`同步服务返回异常（HTTP ${status}），请稍后重试。`)
}

async function safeFetch(fetchImpl: typeof fetch, input: string, init: RequestInit): Promise<Response> {
  try {
    return await fetchImpl(input, init)
  } catch {
    throw Error('无法连接同步服务，请检查网络或服务地址。')
  }
}

async function readJsonSafely(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

async function prepareEncryptedPutBody(
  expectedVersion: number,
  snapshot: ShelfSyncSnapshot,
  encKey: CryptoKey,
  maxRequestBytes: number,
): Promise<string> {
  // Validate merged plaintext JSON bytes (<= 8 MiB) before encrypting or touching local state.
  const { json } = serializeSyncSnapshot(snapshot)
  const { iv, ciphertext } = await encryptSnapshot(json, encKey)
  const body = JSON.stringify({ expectedVersion, iv, ciphertext })
  const requestBytes = utf8ByteLength(body)
  if (requestBytes > maxRequestBytes) {
    const limitMiB = (maxRequestBytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')
    const actualMiB = (requestBytes / (1024 * 1024)).toFixed(2)
    throw Error(`加密后同步请求体（${actualMiB} MiB）超出服务端上限（${limitMiB} MiB），请精简长感想或自建封面图片后重试。`)
  }
  return body
}

async function putEncryptedSnapshot(
  endpoint: string,
  authToken: string,
  expectedVersion: number,
  snapshot: ShelfSyncSnapshot,
  encKey: CryptoKey,
  maxRequestBytes: number,
  fetchImpl: typeof fetch,
) {
  const body = await prepareEncryptedPutBody(expectedVersion, snapshot, encKey, maxRequestBytes)
  return safeFetch(fetchImpl, endpoint, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${authToken}`,
      'Content-Type': 'application/json',
    },
    body,
  })
}

function resolvePutVersion(body: unknown, fallbackVersion: number): number {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const version = (body as Record<string, unknown>).version
    if (typeof version === 'number' && Number.isInteger(version) && version >= 1) return version
  }
  return fallbackVersion
}

export async function runCloudSync(options: {
  syncUrl: string
  passphrase: string
  lastSyncUrl?: string
  lastVersion?: number
  lastBucketId?: string
  maxRequestBytes?: number
  fetchImpl?: typeof fetch
}): Promise<CloudSyncResult> {
  const baseUrl = normalizeSyncUrl(options.syncUrl)
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const maxRequestBytes = options.maxRequestBytes ?? MAX_SYNC_ENVELOPE_BYTES
  if (typeof fetchImpl !== 'function') throw Error('当前环境不支持网络同步请求。')

  const { bucketId, authToken, encKey } = await deriveSyncCredentials(options.passphrase)
  const local = await exportLocalSnapshot()
  const endpoint = `${baseUrl}/v1/sync/${bucketId}`

  const hasMatchingSyncHistory = Boolean(
    options.lastSyncUrl
    && options.lastSyncUrl === baseUrl
    && options.lastBucketId === bucketId
    && options.lastVersion !== undefined,
  )
  const base = hasMatchingSyncHistory ? loadSyncBaseline(baseUrl, bucketId) : undefined

  const getResponse = await safeFetch(fetchImpl, endpoint, {
    method: 'GET',
    headers: { Authorization: `Bearer ${authToken}` },
  })

  let snapshotToPush = local
  let expectedVersion = 0
  let pulled = false

  if (getResponse.status === 404) {
    expectedVersion = 0
  } else if (getResponse.ok) {
    const envelope = parseRemoteEnvelope(await readJsonSafely(getResponse))
    if (!envelope) throw Error('云端返回的数据格式无效。')
    const remoteJson = await decryptSnapshot(envelope.iv, envelope.ciphertext, encKey)
    const remoteSnapshot = parseSyncSnapshot(remoteJson)
    const isSameDeviceRevision = hasMatchingSyncHistory && options.lastVersion === envelope.version
    if (isSameDeviceRevision) {
      // No other device wrote since our last sync; preserve local deletions and attach tombstones for other devices.
      snapshotToPush = attachSameRevisionDeletions(local, remoteSnapshot, base)
    } else {
      snapshotToPush = mergeSnapshots(local, remoteSnapshot, { mode: 'cloud', base, prefer: 'remote' })
      pulled = true
    }
    expectedVersion = envelope.version
  } else {
    throw mapHttpError(getResponse.status)
  }

  let putResponse = await putEncryptedSnapshot(
    endpoint, authToken, expectedVersion, snapshotToPush, encKey, maxRequestBytes, fetchImpl,
  )
  if (putResponse.status === 409) {
    const conflict = parseRemoteEnvelope(await readJsonSafely(putResponse))
    if (!conflict) throw Error('云端数据已被其他设备更新，请重新同步。')
    const conflictJson = await decryptSnapshot(conflict.iv, conflict.ciphertext, encKey)
    const conflictSnapshot = parseSyncSnapshot(conflictJson)
    // Re-merge cleanly from the original local snapshot + latest conflict snapshot against our saved baseline.
    snapshotToPush = mergeSnapshots(local, conflictSnapshot, { mode: 'cloud', base, prefer: 'remote' })
    pulled = true
    expectedVersion = conflict.version
    putResponse = await putEncryptedSnapshot(
      endpoint, authToken, expectedVersion, snapshotToPush, encKey, maxRequestBytes, fetchImpl,
    )
    if (putResponse.status === 409) {
      throw Error('同步冲突，其他设备正在同时写入，请稍后重试。')
    }
  }

  if (!putResponse.ok) {
    throw mapHttpError(putResponse.status)
  }

  const putBody = await readJsonSafely(putResponse)
  const nextVersion = resolvePutVersion(putBody, expectedVersion + 1)

  // Commit merged state to local storage ONLY after the remote PUT succeeded.
  if (pulled) {
    await applySnapshot(snapshotToPush, { mode: 'cloud' })
  } else {
    syncLocalDeletesFromSnapshot(snapshotToPush)
  }
  saveSyncBaseline(buildSyncBaseline(snapshotToPush, baseUrl, bucketId, nextVersion))

  return {
    version: nextVersion,
    syncedAt: new Date().toISOString(),
    syncUrl: baseUrl,
    bucketId,
    pulled,
    snapshot: snapshotToPush,
  }
}

export function formatSnapshotSummary(snapshot: ShelfSyncSnapshot): string {
  const parts: string[] = []
  if (snapshot.entries.length) parts.push(`${snapshot.entries.length} 条自建`)
  if (snapshot.records.length) parts.push(`${snapshot.records.length} 条札记`)
  if (snapshot.reading.length) parts.push(`${snapshot.reading.length} 条阅读记录`)
  if (snapshot.books.length) parts.push(`${snapshot.books.length} 本书目信息`)
  return parts.length ? parts.join('、') : '空快照'
}

export function useShelfSync() {
  const saved = loadSyncConfig()
  const syncUrl = ref(saved.syncUrl)
  const rememberPassphrase = ref(Boolean(saved.rememberPassphrase))
  const passphrase = ref(rememberPassphrase.value ? (readStorage(storageKeys.syncPassphrase) ?? '') : '')
  const lastSyncAt = ref(saved.lastSyncAt ?? '')
  const lastSyncUrl = ref<string | undefined>(saved.lastSyncUrl)
  const lastVersion = ref<number | undefined>(saved.lastVersion)
  const lastBucketId = ref<string | undefined>(saved.lastBucketId)
  const busy = ref(false)
  const error = ref('')
  const status = ref('')

  function resetFeedback() {
    error.value = ''
    status.value = ''
  }

  function refreshConfig() {
    const latest = loadSyncConfig()
    syncUrl.value = latest.syncUrl
    rememberPassphrase.value = Boolean(latest.rememberPassphrase)
    if (rememberPassphrase.value) {
      passphrase.value = readStorage(storageKeys.syncPassphrase) ?? ''
    }
    lastSyncAt.value = latest.lastSyncAt ?? ''
    lastSyncUrl.value = latest.lastSyncUrl
    lastVersion.value = latest.lastVersion
    lastBucketId.value = latest.lastBucketId
  }

  function persistPassphrasePreference() {
    if (rememberPassphrase.value && passphrase.value.trim()) {
      writeStorage(storageKeys.syncPassphrase, passphrase.value.trim())
    } else if (!rememberPassphrase.value) {
      removeStorage(storageKeys.syncPassphrase)
    }
    saveSyncConfig({
      syncUrl: syncUrl.value.trim(),
      lastSyncAt: lastSyncAt.value || undefined,
      lastSyncUrl: lastSyncUrl.value,
      lastVersion: lastVersion.value,
      lastBucketId: lastBucketId.value,
      rememberPassphrase: rememberPassphrase.value,
    })
  }

  async function exportBackup(): Promise<boolean> {
    if (busy.value) return false
    busy.value = true
    resetFeedback()
    try {
      const snapshot = await exportLocalSnapshot()
      const { json } = serializeSyncSnapshot(snapshot, { pretty: true, verifyReadable: true })
      const blob = new Blob([json], { type: 'application/json' })
      downloadBlob(blob, `shelf-backup-${localDay(Date.now())}.json`)
      status.value = `已导出备份（${formatSnapshotSummary(snapshot)}）`
      return true
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '导出备份失败，请重试。'
      return false
    } finally {
      busy.value = false
    }
  }

  async function importBackup(file: File): Promise<boolean> {
    if (busy.value) return false
    busy.value = true
    resetFeedback()
    try {
      if (file.size > MAX_SNAPSHOT_BYTES) {
        throw Error('备份文件超出大小上限（8 MiB）。')
      }
      const text = await file.text()
      const incoming = parseSyncSnapshot(text)
      const local = await exportLocalSnapshot()
      const merged = mergeSnapshots(local, incoming, { mode: 'manual', prefer: 'remote' })
      await applySnapshot(merged, { mode: 'manual' })
      notifyShelfSynced()
      status.value = `已合并导入备份（当前共 ${formatSnapshotSummary(merged)}）`
      return true
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '导入备份失败，请确认文件完整。'
      return false
    } finally {
      busy.value = false
    }
  }

  async function syncNow(): Promise<boolean> {
    if (busy.value) return false
    busy.value = true
    resetFeedback()
    try {
      const normalizedUrl = normalizeSyncUrl(syncUrl.value)
      const result = await runCloudSync({
        syncUrl: normalizedUrl,
        passphrase: passphrase.value,
        lastSyncUrl: lastSyncUrl.value,
        lastVersion: lastVersion.value,
        lastBucketId: lastBucketId.value,
      })
      syncUrl.value = normalizedUrl
      lastSyncAt.value = result.syncedAt
      lastSyncUrl.value = result.syncUrl
      lastVersion.value = result.version
      lastBucketId.value = result.bucketId
      persistPassphrasePreference()
      if (result.pulled) notifyShelfSynced()
      status.value = result.version === 1 && !result.pulled
        ? `首次上传完成（版本 v${result.version}）`
        : `同步完成（版本 v${result.version}，共 ${formatSnapshotSummary(result.snapshot)}）`
      return true
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '云端同步失败，请稍后重试。'
      return false
    } finally {
      busy.value = false
    }
  }

  return {
    syncUrl,
    passphrase,
    rememberPassphrase,
    lastSyncAt,
    lastVersion,
    busy,
    error,
    status,
    resetFeedback,
    refreshConfig,
    persistPassphrasePreference,
    exportBackup,
    importBackup,
    syncNow,
  }
}
