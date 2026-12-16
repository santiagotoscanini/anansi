import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import type { ReadableStream as WebStream } from 'node:stream/web'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type postgres from 'postgres'
import * as schema from '../../lib/data/schema'
import type { ObjectStore, StoredObject } from '../object-store'
import { fieldCodec, protectedColumns } from './fields'
import { keyId } from './key'
import { mediaStore, stageUpload, type FileStore } from './media'

async function digest(obj: StoredObject | null, size: number) {
  if (obj?.contentLength !== size) throw new Error('Missing file or incorrect length')
  const hash = createHash('sha256')
  const reader = new Response(obj.body).body!.getReader()
  let length = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    hash.update(value)
    length += value.byteLength
  }
  if (length !== size) throw new Error('Incomplete file')
  return hash.digest('hex')
}

// Large originals go through the same encrypted staging path as a phone
// upload. Only a bounded amount of plaintext is in memory.
async function copyFile(source: FileStore, next: FileStore, name: string, size: number) {
  const object = await source.open(name)
  if (object?.contentLength !== size) throw new Error('Missing or truncated migration source')
  const dir = await mkdtemp(join(tmpdir(), 'anansi-migrate-'))
  const path = join(dir, 'body')
  const hash = createHash('sha256')
  let total = 0
  const count = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      total += chunk.length
      hash.update(chunk)
      done(null, chunk)
    },
  })
  try {
    const stream = new Response(object.body).body!
    await stageUpload(path, Readable.fromWeb(stream as WebStream<Uint8Array>), count, true, async () => {
      if (total !== size) throw new Error('Incomplete migration source')
      await next.putFile(name, path, 'application/octet-stream')
    })
    if ((await digest(await next.open(name), size)) !== hash.digest('hex')) throw new Error('Media verification failed')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// Offline only. The source namespace stays untouched until a separate, explicit
// retirement. A failed transaction can be retried from the same source key.
export async function migrateStorage(
  sql: postgres.Sql,
  raw: ObjectStore,
  target: Buffer,
  mode: 'seal' | 'rotate' | 'verify' | 'retire',
  previous?: Buffer,
) {
  if ((mode === 'rotate' && !previous) || (previous && keyId(previous) === keyId(target)))
    throw new Error('Invalid source key')
  const next = mediaStore(raw, target)
  const source = previous ? mediaStore(raw, previous) : raw
  const writing = mode === 'seal' || mode === 'rotate'
  const tables = protectedColumns(schema)
  return sql.begin(async (tx) => {
    await tx`lock table storage_state in access exclusive mode`
    const [state] = await tx`select key_id from storage_state where id=1`
    const expected = writing ? (previous ? keyId(previous) : undefined) : keyId(target)
    if (state?.key_id !== expected) throw new Error('Storage key or migration state mismatch')
    for (const table of tables) await tx`lock table ${tx(table.name)} in share row exclusive mode`
    const files = await tx<{ id: string; size_bytes: number }[]>`select id,size_bytes from files`
    const known = new Set(files.map((f) => 'files/' + f.id))
    let untracked = 0
    for await (const entry of raw.list('files/')) if (!known.has(entry.key)) untracked++
    const retire: string[] = []
    for (const file of files) {
      const name = 'files/' + file.id
      if (writing) {
        await copyFile(source, next, name, file.size_bytes)
      } else {
        const hash = await digest(await next.open(name), file.size_bytes)
        if (mode === 'retire') {
          const old = await source.open(name)
          if (old) {
            if ((await digest(old, file.size_bytes)) !== hash) throw new Error('Refusing to remove a different file')
            retire.push(name)
          }
        }
      }
    }
    let rows = 0
    for (const { name, columns } of tables) {
      const codecs = columns.map(({ column, json, context }) => ({
        field: column.name,
        json,
        from: previous ? fieldCodec(previous, context, json) : null,
        to: fieldCodec(target, context, json),
        numeric: column.columnType === 'PgCustomColumn',
      }))
      const names = codecs.map((c) => c.field)
      const records = await tx<
        (Record<string, unknown> & { locator: string })[]
      >`select ctid::text as locator,${tx(names)} from ${tx(name)}`
      for (const record of records) {
        const changes: Record<string, string | ReturnType<typeof tx.json>> = {}
        const original: Record<string, unknown> = {}
        for (const { field, json, numeric, from, to } of codecs) {
          const value = record[field]
          if (value === null) continue
          if (!writing) {
            to.decode(value)
            continue
          }
          const plain = from ? from.decode(value) : numeric ? Number(value) : value
          original[field] = plain
          const encoded = to.encode(plain)
          changes[field] = json ? tx.json(encoded as postgres.JSONValue) : String(encoded)
        }
        if (writing && Object.keys(changes).length) {
          const [result] =
            await tx`update ${tx(name)} set ${tx(changes)} where ctid=${record.locator}::tid returning ${tx(names)}`
          for (const { field, to } of codecs) {
            if (field in changes && (!result || !isDeepStrictEqual(to.decode(result[field]), original[field])))
              throw new Error('Field verification failed: ' + name + '.' + field)
          }
        }
        rows++
      }
      // Reject accidental plaintext from older writers or maintenance scripts.
      // These constraints are installed only at cutover, after backfill.
      if (mode === 'seal') {
        for (const { field, json } of codecs) {
          const col = tx(field)
          const allowEmpty = (name === 'journal_entries' || name === 'sync_item_blocks') && field === 'content'
          const allowArray = name === 'journal_entries' && field === 'highlights'
          const check = json ? tx`coalesce((${col}->>'sealed') like 'a1.%',false)` : tx`${col} like 'a1.%'`
          await tx`alter table ${tx(name)} add constraint ${tx('sealed_' + field)} check (${col} is null or ${check} ${allowEmpty ? tx`or ${col}=''` : tx``} ${allowArray ? tx`or ${col}='[]'::jsonb` : tx``})`
        }
      }
    }
    if (writing)
      await tx`insert into storage_state (id,key_id) values(1,${keyId(target)}) on conflict(id) do update set key_id=excluded.key_id`
    if (retire.length) await source.remove(retire)
    return { rows, files: files.length, retired: retire.length, untracked }
  })
}
