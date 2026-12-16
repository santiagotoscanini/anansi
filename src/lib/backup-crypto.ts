// The portable backup key stays in the browser. Independent of login and
// the server key, so a restore works after an installation has been lost.
const magic = new TextEncoder().encode('ANANSI01')
export const isBackupKey = (value: string) => /^[a-f0-9]{64}$/i.test(value)
export function newBackupKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('')
}
function importKey(hex: string) {
  if (!isBackupKey(hex)) throw new Error('Invalid backup key')
  const bytes = Uint8Array.from(hex.match(/../g)!, (b) => parseInt(b, 16))
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt'])
}
export async function encryptBackup(data: unknown, key: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const body = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: magic },
    await importKey(key),
    new TextEncoder().encode(JSON.stringify(data)),
  )
  return new Blob([magic, iv, body], { type: 'application/octet-stream' })
}
export async function readBackup(file: Blob, key: string): Promise<unknown> {
  const header = new Uint8Array(await file.slice(0, 20).arrayBuffer())
  if (!magic.every((b, i) => header[i] === b)) return JSON.parse(await file.text())
  const data = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: header.slice(8), additionalData: magic },
    await importKey(key),
    await file.slice(20).arrayBuffer(),
  )
  return JSON.parse(new TextDecoder().decode(data))
}
