import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { Readable, PassThrough } from 'node:stream'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { memoryObjectStore, RangeNotSatisfiable } from '../object-store'
import { mediaStore, CHUNK, stageUpload } from './media'
import { fieldCodec, protectedColumns } from './fields'
import { keyId } from './key'
import * as schema from '../../lib/data/schema'
import { newBackupKey, readBackup, encryptBackup } from '../../lib/backup-crypto'

test('all protected fields authenticate, including JSON, and reject plaintext and wrong keys', () => {
  const root = randomBytes(32)
  for (const { columns } of protectedColumns(schema))
    for (const { context, json } of columns) {
      const value = json ? { text: 'test-private-ñ' } : 'test-private-ñ'
      const c = fieldCodec(root, context, json)
      const sealed = c.encode(value)
      assert.ok(!JSON.stringify(sealed).includes('test-private'))
      assert.deepEqual(c.decode(sealed), value)
      assert.throws(() => fieldCodec(randomBytes(32), context, json).decode(sealed))
      assert.throws(() => fieldCodec(root, context + '2', json).decode(sealed))
      assert.throws(() => c.decode(value))
    }
  const email = fieldCodec(root, 'users.email', false)
  assert.equal(email.encode('user'), email.encode('user'))
  const body = fieldCodec(root, 'journal_entries.content', false)
  assert.notEqual(body.encode('hello'), body.encode('hello'))
  assert.throws(() => body.decode(String(body.encode('hello')).slice(0, -1)))
})
test('portable backup, incorrect key, damage and old JSON', async () => {
  const key = newBackupKey(),
    data = { entry: 'my secret text ñ' }
  const file = await encryptBackup(data, key)
  assert.ok(!(await file.text()).includes(data.entry))
  assert.deepEqual(await readBackup(file, key), data)
  await assert.rejects(readBackup(file, newBackupKey()))
  await assert.rejects(readBackup(file.slice(0, -1), key))
  assert.deepEqual(await readBackup(new Blob([JSON.stringify(data)]), ''), data)
})
test('media round trips, streamed path, range boundary, suffix and invalid range', async () => {
  const raw = memoryObjectStore(),
    root = randomBytes(32),
    store = mediaStore(raw, root)
  const name = 'files/a',
    bytes = new Uint8Array(randomBytes(CHUNK * 2 + 37))
  const dir = await mkdtemp(join(tmpdir(), 'anansi-test-'))
  try {
    const path = join(dir, 'source')
    await stageUpload(path, Readable.from([bytes]), new PassThrough(), true, async () => {
      assert.notDeepEqual(await readFile(path), Buffer.from(bytes))
      await store.putFile(name, path, 'image/jpeg')
      assert.deepEqual(await store.read(name), bytes)
      await writeFile(path, bytes)
      await assert.rejects(store.putFile(name, path, 'image/jpeg'))
      assert.deepEqual(await store.read(name), bytes)
    })
    await writeFile(path, bytes)
    await store.putFile(name, path, 'image/jpeg')
    assert.deepEqual(await store.read(name), bytes)
    const obj = await store.open(name, 'bytes=' + (CHUNK - 3) + '-' + (CHUNK + 7))
    assert.equal(obj?.contentRange, 'bytes ' + (CHUNK - 3) + '-' + (CHUNK + 7) + '/' + bytes.length)
    assert.deepEqual(new Uint8Array(await new Response(obj.body).arrayBuffer()), bytes.slice(CHUNK - 3, CHUNK + 8))
    assert.deepEqual(
      new Uint8Array(await new Response((await store.open(name, 'bytes=-10'))!.body).arrayBuffer()),
      bytes.slice(-10),
    )
    await assert.rejects(store.open(name, 'bytes=9999999-'), RangeNotSatisfiable)
    for (const size of [0, 1, CHUNK, CHUNK + 1]) {
      await store.put(name, bytes.slice(0, size), 'image/jpeg')
      assert.deepEqual(await store.read(name), bytes.slice(0, size))
    }
    await store.remove([name])
    assert.equal(await store.read(name), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
test('media authenticates file identity, chunk order, salt, length and tag', async () => {
  const raw = memoryObjectStore(),
    root = randomBytes(32),
    store = mediaStore(raw, root)
  const prefix = 'sealed/' + keyId(root) + '/'
  const bytes = new Uint8Array(randomBytes(CHUNK * 2))
  await store.put('a', bytes, 'image/jpeg')
  const sealed = (await raw.read(prefix + 'a'))!
  assert.equal(await raw.read('a'), null)
  assert.equal((await raw.open(prefix + 'a'))?.contentType, 'application/octet-stream')
  await raw.put(prefix + 'b', sealed, 'image/jpeg')
  await assert.rejects(store.read('b'))
  for (const i of [0, 32, CHUNK + 99, sealed.length - 1]) {
    const bad = sealed.slice()
    bad[i] = bad[i]! ^ 1
    await raw.put(prefix + 'a', bad, 'image/jpeg')
    await assert.rejects(store.read('a'))
  }
  await raw.put(prefix + 'a', sealed.slice(0, -CHUNK - 16), 'image/jpeg')
  await assert.rejects(store.read('a'))
})
