import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, pbkdf2Sync } from 'node:crypto'
import { decryptSnapshot, deriveSyncCredentials, encryptSnapshot } from '../src/domain/sync-crypto.ts'

test('deriveSyncCredentials 校验口令长度并按协议确定性派生 bucketId 与 authToken', async () => {
  await assert.rejects(deriveSyncCredentials(''), /至少需要 8 位/)
  await assert.rejects(deriveSyncCredentials('   1234567   '), /至少需要 8 位/)

  const passphrase = '  correct-horse-battery-staple  '
  const first = await deriveSyncCredentials(passphrase)
  const second = await deriveSyncCredentials('correct-horse-battery-staple')
  const other = await deriveSyncCredentials('another-strong-passphrase')

  assert.match(first.bucketId, /^[a-f0-9]{64}$/)
  assert.match(first.authToken, /^[a-f0-9]{64}$/)
  assert.notEqual(first.bucketId, first.authToken)
  assert.equal(first.bucketId, second.bucketId)
  assert.equal(first.authToken, second.authToken)
  assert.notEqual(first.bucketId, other.bucketId)
  assert.notEqual(first.authToken, other.authToken)
  assert.equal(first.encKey.extractable, false)

  // Cross-check exact PBKDF2-SHA256 + SHA-256 domain separation against node:crypto.
  const rawBits = pbkdf2Sync('correct-horse-battery-staple', 'shelf-sync-v1', 250_000, 64, 'sha256')
  const authSeed = rawBits.subarray(0, 32)
  const expectedBucket = createHash('sha256').update(authSeed).update('bucket').digest('hex')
  const expectedAuth = createHash('sha256').update(authSeed).update('auth').digest('hex')
  assert.equal(first.bucketId, expectedBucket)
  assert.equal(first.authToken, expectedAuth)
})

test('AES-256-GCM 加解密往返一致、每次使用随机 IV 且密文不泄露明文', async () => {
  const { encKey } = await deriveSyncCredentials('shelf-e2ee-passphrase-01')
  const secretText = JSON.stringify({
    schemaVersion: 1,
    note: '《被讨厌的勇气》读书札记 —— 不可明文泄露的私密感想 📚',
    padding: '甲乙丙丁'.repeat(30_000),
  })

  const encryptedA = await encryptSnapshot(secretText, encKey)
  const encryptedB = await encryptSnapshot(secretText, encKey)

  assert.notEqual(encryptedA.iv, encryptedB.iv)
  assert.notEqual(encryptedA.ciphertext, encryptedB.ciphertext)
  assert.equal(Buffer.from(encryptedA.iv, 'base64').byteLength, 12)
  assert.equal(encryptedA.ciphertext.includes('被讨厌的勇气'), false)
  assert.equal(encryptedA.ciphertext.includes('schemaVersion'), false)

  const decrypted = await decryptSnapshot(encryptedA.iv, encryptedA.ciphertext, encKey)
  assert.equal(decrypted, secretText)
})

test('错误口令或被篡改的密文无法解密并给出明确提示', async () => {
  const right = await deriveSyncCredentials('right-passphrase-999')
  const wrong = await deriveSyncCredentials('wrong-passphrase-999')
  const payload = await encryptSnapshot('{"secret":"value"}', right.encKey)

  await assert.rejects(decryptSnapshot(payload.iv, payload.ciphertext, wrong.encKey), /解密失败/)

  const tampered = Buffer.from(payload.ciphertext, 'base64')
  tampered[0] ^= 0xff
  await assert.rejects(decryptSnapshot(payload.iv, tampered.toString('base64'), right.encKey), /解密失败/)

  await assert.rejects(decryptSnapshot('not-12-bytes', payload.ciphertext, right.encKey), /解密失败/)
  await assert.rejects(decryptSnapshot(payload.iv, '!!!invalid-base64!!!', right.encKey), /解密失败/)
})
