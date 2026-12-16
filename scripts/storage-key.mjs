// Pipe the offline 256-bit recovery key on stdin. Only sealed material goes to disk.
import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const secret = readFileSync(0, 'utf8').trim()
if (!/^[0-9a-f]{64}$/i.test(secret)) throw new Error('Expected 64 hex characters')
const recovery = Buffer.from(secret, 'hex')
const mode = process.argv[2]
const aad = Buffer.from('anansi/storage-key/1')
function recover(bytes) {
  const cipher = createDecipheriv('aes-256-gcm', recovery, bytes.subarray(0, 12))
  cipher.setAAD(aad)
  cipher.setAuthTag(bytes.subarray(12, 28))
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()])
}
function tpm(action, input) {
  return execFileSync(
    'systemd-creds',
    [action, '--name=anansi-key', ...(action === 'encrypt' ? ['--with-key=tpm2', '--tpm2-pcrs='] : []), '-', '-'],
    { input },
  )
}
const path = process.argv[3]
if (!path || !['create', 'restore', 'verify', 'rewrap'].includes(mode))
  throw new Error('Usage: storage-key.mjs create|restore|verify|rewrap <file stem>')
const key =
  mode === 'create'
    ? randomBytes(32)
    : mode === 'rewrap'
      ? tpm('decrypt', readFileSync(path + '.cred'))
      : recover(Buffer.from(readFileSync(path + '.recovery', 'utf8').trim(), 'base64'))
if (key.length !== 32) throw new Error('Invalid key length')
if (mode === 'create' || mode === 'rewrap') {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', recovery, iv)
  cipher.setAAD(aad)
  const body = Buffer.concat([cipher.update(key), cipher.final()])
  const sealed = Buffer.concat([iv, cipher.getAuthTag(), body])
  if (!timingSafeEqual(key, recover(sealed))) throw new Error('Recovery check failed')
  writeFileSync(path + '.recovery', sealed.toString('base64') + '\n', { flag: 'wx', mode: 0o600 })
}
const credential = mode === 'verify' || mode === 'rewrap' ? readFileSync(path + '.cred') : tpm('encrypt', key)
if (!timingSafeEqual(key, tpm('decrypt', credential))) throw new Error('TPM check failed')
if (mode === 'create' || mode === 'restore') writeFileSync(path + '.cred', credential, { flag: 'wx', mode: 0o600 })
console.log('Recovery and TPM decryption verified')
