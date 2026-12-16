import { createHmac, hkdfSync } from 'node:crypto'
import { readFileSync } from 'node:fs'

export function readKey(path: string) {
  const key = readFileSync(path)
  if (key.length !== 32) throw new Error('Expected a raw 32-byte Anansi storage key')
  return key
}
export function derive(root: Buffer, purpose: string, length = 32, salt: Uint8Array = Buffer.alloc(0)) {
  return Buffer.from(hkdfSync('sha256', root, salt, 'anansi:v1:' + purpose, length))
}
export function keyId(key: Buffer) {
  return createHmac('sha256', key).update('anansi:storage:v1').digest('hex')
}
let active: Buffer | undefined
export function storageKey() {
  const path = process.env.ANANSI_KEY_FILE
  if (!path) {
    if (process.env.APP_NAME === 'anansi' || process.env.ANANSI_ENCRYPTION_REQUIRED === '1')
      throw new Error('Missing Anansi storage key')
    return null
  }
  return (active ??= readKey(path))
}
