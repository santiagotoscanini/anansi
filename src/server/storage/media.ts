import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import type { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { mkdtemp, open, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RangeNotSatisfiable, type ObjectStore, type Bytes, type StoredObject } from '../object-store'
import { derive, keyId } from './key'

// 32-byte random HKDF salt, then independently authenticated chunks. The
// last chunk may be short. Even an empty file has one tag. Length and chunk
// position are authenticated so splices, truncation and reordering fail.
export const CHUNK = 1024 * 1024
const SALT = 32,
  TAG = 16
const type = 'application/octet-stream'
const chunks = (size: number) => Math.max(1, Math.ceil(size / CHUNK))
function crypt(key: Buffer, index: number, size: number, bytes: Uint8Array, decrypt = false) {
  const iv = Buffer.alloc(12)
  iv.writeBigUInt64BE(BigInt(index), 4)
  const aad = Buffer.from('anansi:media:v1:' + size)
  if (decrypt) {
    const c = createDecipheriv('aes-256-gcm', key, iv)
    c.setAAD(aad)
    c.setAuthTag(bytes.subarray(-TAG))
    return Buffer.concat([c.update(bytes.subarray(0, -TAG)), c.final()])
  }
  const c = createCipheriv('aes-256-gcm', key, iv)
  c.setAAD(aad)
  return Buffer.concat([c.update(bytes), c.final(), c.getAuthTag()])
}
function rangeOf(range: string | null | undefined, size: number) {
  const m = range?.trim().match(/^bytes=(\d*)-(\d*)$/)
  if (!m || (!m[1] && !m[2])) return null
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
  const end = m[1] && m[2] ? Number(m[2]) : size - 1
  if (m[1] && m[2] && end < start) return null
  if (start >= size) throw new RangeNotSatisfiable()
  return { start, end: Math.min(end, size - 1) }
}
// The request body arrives before a file ID is assigned. Keep its temporary
// encryption key only for the lifetime of the callback. GCM preserves length.
const staged = new Map<string, () => ReturnType<typeof createDecipheriv>>()
export async function stageUpload<T>(
  path: string,
  body: Readable,
  count: Transform,
  encrypted: boolean,
  run: () => Promise<T>,
) {
  const output = createWriteStream(path, { flags: 'wx', mode: 0o600 })
  if (!encrypted) {
    await pipeline(body, count, output)
    return run()
  }
  const key = randomBytes(32),
    iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  await pipeline(body, count, cipher, output)
  const tag = cipher.getAuthTag()
  staged.set(path, () => {
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    return decipher
  })
  try {
    return await run()
  } finally {
    staged.delete(path)
    key.fill(0)
  }
}
export type FileStore = Pick<ObjectStore, 'read' | 'open' | 'put' | 'putFile' | 'remove'>
export function mediaStore(raw: ObjectStore, root: Buffer): FileStore {
  const prefix = 'sealed/' + keyId(root) + '/'
  const path = (name: string) => prefix + name
  const fileKey = (name: string, salt: Uint8Array) => derive(root, 'media:' + name, 32, salt)
  async function part(name: string, start: number, end: number) {
    const object = await raw.open(path(name), 'bytes=' + start + '-' + end)
    if (object?.contentLength !== end - start + 1) throw new Error('Missing media chunk')
    return new Uint8Array(await new Response(object.body).arrayBuffer())
  }
  const store: FileStore = {
    async put(name, bytes) {
      const salt = randomBytes(SALT)
      const key = fileKey(name, salt)
      const parts = [salt]
      for (let i = 0; i < chunks(bytes.length); i++)
        parts.push(crypt(key, i, bytes.length, bytes.subarray(i * CHUNK, (i + 1) * CHUNK)))
      return raw.put(path(name), new Uint8Array(Buffer.concat(parts)), type)
    },
    async putFile(name, source) {
      const size = (await stat(source)).size
      const salt = randomBytes(SALT),
        key = fileKey(name, salt)
      const dir = await mkdtemp(join(tmpdir(), 'anansi-seal-'))
      const dest = join(dir, 'body')
      try {
        const decipher = staged.get(source)?.()
        const input = await open(source, 'r')
        try {
          const output = await open(dest, 'wx', 0o600)
          try {
            await output.writeFile(salt)
            for (let i = 0; i < chunks(size); i++) {
              const buf = Buffer.alloc(Math.min(CHUNK, size - i * CHUNK))
              let offset = 0
              while (offset < buf.length) {
                const { bytesRead } = await input.read(buf, offset, buf.length - offset, null)
                if (!bytesRead) throw new Error('Short media read')
                offset += bytesRead
              }
              await output.writeFile(crypt(key, i, size, decipher ? decipher.update(buf) : buf))
            }
            decipher?.final()
          } finally {
            await output.close()
          }
        } finally {
          await input.close()
        }
        return await raw.putFile(path(name), dest, type)
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    },
    async open(name, range): Promise<StoredObject | null> {
      const info = await raw.head(path(name))
      if (!info) return null
      const n = Math.ceil((info.size - SALT) / (CHUNK + TAG))
      const size = info.size - SALT - n * TAG
      if (size < 0 || chunks(size) !== n) throw new Error('Invalid media size')
      const r = rangeOf(range, size)
      const start = r?.start ?? 0,
        end = r?.end ?? size - 1
      const key = fileKey(name, await part(name, 0, SALT - 1))
      let i = Math.floor(start / CHUNK)
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const offset = SALT + i * (CHUNK + TAG)
          const data = await part(name, offset, Math.min(info.size, offset + CHUNK + TAG) - 1)
          const plain = crypt(key, i, size, data, true)
          controller.enqueue(plain.subarray(Math.max(0, start - i * CHUNK), end - i * CHUNK + 1))
          i++
          if (i * CHUNK > end) controller.close()
        },
      })
      return {
        body,
        contentLength: end - start + 1,
        contentRange: r ? 'bytes ' + start + '-' + end + '/' + size : null,
        contentType: type,
        etag: info.etag,
      }
    },
    async read(name): Promise<Bytes | null> {
      const obj = await store.open(name)
      return obj ? new Uint8Array(await new Response(obj.body).arrayBuffer()) : null
    },
    remove: (names) => raw.remove(names.map(path)),
  }
  return store
}
