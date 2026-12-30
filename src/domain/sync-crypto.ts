const encoder = new TextEncoder()
const SYNC_SALT = encoder.encode('shelf-sync-v1')
const BUCKET_DOMAIN = encoder.encode('bucket')
const AUTH_DOMAIN = encoder.encode('auth')
const PBKDF2_ITERATIONS = 250_000
const MIN_PASSPHRASE_LENGTH = 8
const IV_BYTES = 12
const GCM_TAG_BYTES = 16

export interface SyncCredentials {
  bucketId: string
  authToken: string
  encKey: CryptoKey
}

export interface EncryptedPayload {
  iv: string
  ciphertext: string
}

function getSubtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) throw Error('当前环境不支持端到端加密，请在 HTTPS 页面中打开。')
  return subtle
}

function concatBytes(first: Uint8Array, second: Uint8Array): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(first.byteLength + second.byteLength)
  result.set(first, 0)
  result.set(second, first.byteLength)
  return result
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = ''
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0')
  }
  return hex
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

export async function deriveSyncCredentials(passphrase: string): Promise<SyncCredentials> {
  const trimmed = passphrase.trim()
  if (trimmed.length < MIN_PASSPHRASE_LENGTH) {
    throw Error(`同步口令至少需要 ${MIN_PASSPHRASE_LENGTH} 位字符。`)
  }
  const subtle = getSubtleCrypto()
  const baseKey = await subtle.importKey('raw', encoder.encode(trimmed), 'PBKDF2', false, ['deriveBits'])
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: SYNC_SALT, iterations: PBKDF2_ITERATIONS },
    baseKey,
    512,
  )
  const derived = new Uint8Array(bits)
  const authSeed = derived.slice(0, 32)
  const encBytes = derived.slice(32, 64)

  const [bucketDigest, authDigest, encKey] = await Promise.all([
    subtle.digest('SHA-256', concatBytes(authSeed, BUCKET_DOMAIN)),
    subtle.digest('SHA-256', concatBytes(authSeed, AUTH_DOMAIN)),
    subtle.importKey('raw', encBytes, 'AES-GCM', false, ['encrypt', 'decrypt']),
  ])

  return {
    bucketId: bytesToHex(new Uint8Array(bucketDigest)),
    authToken: bytesToHex(new Uint8Array(authDigest)),
    encKey,
  }
}

export async function encryptSnapshot(jsonText: string, encKey: CryptoKey): Promise<EncryptedPayload> {
  const subtle = getSubtleCrypto()
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const encrypted = await subtle.encrypt({ name: 'AES-GCM', iv }, encKey, encoder.encode(jsonText))
  return {
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
  }
}

export async function decryptSnapshot(iv: string, ciphertext: string, encKey: CryptoKey): Promise<string> {
  const subtle = getSubtleCrypto()
  try {
    const ivBytes = base64ToBytes(iv)
    const cipherBytes = base64ToBytes(ciphertext)
    if (ivBytes.byteLength !== IV_BYTES || cipherBytes.byteLength < GCM_TAG_BYTES) {
      throw Error('invalid envelope')
    }
    const plainBuffer = await subtle.decrypt({ name: 'AES-GCM', iv: ivBytes }, encKey, cipherBytes)
    return new TextDecoder('utf-8', { fatal: true }).decode(plainBuffer)
  } catch {
    throw Error('解密失败，请检查同步口令是否正确或云端数据是否损坏。')
  }
}
