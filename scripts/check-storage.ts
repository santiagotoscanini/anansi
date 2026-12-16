// Run only against an empty disposable PostgreSQL database via a Unix socket.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { eq } from 'drizzle-orm'
import { memoryObjectStore } from '../src/server/object-store'
import { migrateStorage } from '../src/server/storage/migrate'
import { mediaStore } from '../src/server/storage/media'
import * as schema from '../src/lib/data/schema'

if (!process.env.PGHOST?.startsWith('/') || process.env.DATABASE_URL !== 'postgres:///anansi_storage_test')
  throw new Error('Use an isolated local Unix socket and postgres:///anansi_storage_test')
const sql = postgres(process.env.DATABASE_URL, { max: 1 })
const dir = await mkdtemp(join(tmpdir(), 'storage-test-'))
try {
  const [check] = await sql`select count(*) as n from pg_tables where schemaname='public'`
  assert.equal(Number(check!.n), 0)
  const migrator = postgres(process.env.DATABASE_URL, { max: 1 })
  try {
    await migrate(drizzle(migrator), { migrationsFolder: 'src/lib/data/db/migrations' })
  } finally {
    await migrator.end()
  }
  const old = randomBytes(32),
    next = randomBytes(32),
    raw = memoryObjectStore()
  const [user] =
    await sql`insert into users (name,email,life_expectancy_years,birth_date) values ('Private Name','private@example.org','88','1988-03-11') returning id`
  const id = String(user!.id)
  await sql`insert into journal_entries (id,user_id,day,content,highlights) values ('entry',${id},'2026-01-01','secret words','["private highlight"]')`
  await sql`insert into files (id,owner_id,file_name,mime_type,size_bytes) values ('test',${id},'private.jpg','image/jpeg',3)`
  await assert.rejects(migrateStorage(sql, raw, old, 'seal'), /truncated/)
  await raw.put('files/test', new Uint8Array([1, 2, 3]), 'image/jpeg')
  await migrateStorage(sql, raw, old, 'seal')
  await assert.rejects(migrateStorage(sql, raw, next, 'verify'), /mismatch/)
  await assert.rejects(migrateStorage(sql, raw, old, 'seal'), /mismatch/)
  await migrateStorage(sql, raw, old, 'verify')
  await assert.rejects(sql`update users set name='leak'`, /sealed_name/)
  await assert.rejects(sql`update journal_entries set highlights='["leak"]'::jsonb`, /sealed_highlights/)
  await migrateStorage(sql, raw, old, 'retire')
  assert.equal(await raw.read('files/test'), null)
  await migrateStorage(sql, raw, next, 'rotate', old)
  await migrateStorage(sql, raw, next, 'retire', old)
  assert.equal(await mediaStore(raw, old).read('files/test'), null)
  assert.deepEqual(await mediaStore(raw, next).read('files/test'), new Uint8Array([1, 2, 3]))
  process.env.ANANSI_KEY_FILE = join(dir, 'test-key')
  await writeFile(process.env.ANANSI_KEY_FILE, next, { mode: 0o600 })
  Object.assign(globalThis, { anansiBucket: mediaStore(raw, next) })
  const { db } = await import('../src/lib/data')
  try {
    const row = await db.query.users.findFirst({ where: eq(schema.users.email, 'private@example.org') })
    assert.equal(row?.name, 'Private Name')
    assert.equal(row?.lifeExpectancyYears, 88)
    assert.equal(row.birthDate, '1988-03-11')
    const journal = await import('../src/server/services/journal')
    assert.equal((await journal.list(id, { query: 'HIGHLIGHT' }))[0]?.content, 'secret words')
    await journal.write(id, { day: '2026-02-02', content: 'secret number two', highlights: ['new secret'] })
    assert.equal((await journal.list(id, { query: 'words', limit: 1 }))[0]?.day, '2026-01-01')
    assert.equal((await journal.get(id, { day: '2026-02-02' }))?.highlights[0], 'new secret')
    const captures = await import('../src/server/services/captures')
    await captures.saveTerm(id, { heard: 'Hello', meant: 'World' })
    await captures.saveTerm(id, { heard: 'HELLO', meant: 'private replacement' })
    assert.equal((await captures.listTerms(id)).length, 1)
    const attachments = await import('../src/server/services/attachments')
    const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    const day = '2026-02-03'
    const photo = await journal.uploadAttachment(id, {
      day,
      fileName: 'private.png',
      fileType: 'image',
      data: 'data:image/png;base64,' + image,
    })
    assert.equal(Buffer.from((await attachments.read(id, photo.id)).data).toString('base64'), image)
    const health = await import('../src/server/services/health')
    await health.saveDays(id, { days: [{ day, steps: 12345 }] })
    await health.saveDays(id, { days: [{ day, steps: 98765 }] })
    const backup = await import('../src/server/services/backup')
    const { backupSchema } = await import('../src/lib/api/types')
    const { newBackupKey, encryptBackup, readBackup } = await import('../src/lib/backup-crypto')
    const backupKey = newBackupKey()
    const file = await encryptBackup(await backup.exportAll(id), backupKey)
    const restored = backupSchema.parse(await readBackup(file, backupKey))
    await backup.importAll(id, { backup: restored, confirmReplace: true })
    assert.equal((await journal.get(id, { day: '2026-02-02' }))?.content, 'secret number two')
    const restoredPhoto = (await journal.get(id, { day }))!.attachments[0]!
    assert.equal(Buffer.from((await attachments.read(id, restoredPhoto.id)).data).toString('base64'), image)
    await attachments.remove(id, restoredPhoto.id)
    assert.equal(await journal.get(id, { day }), null)
    assert.match(JSON.stringify(await health.listDays(id, { from: day, to: day })), /98765/)
    assert.doesNotMatch(JSON.stringify(await sql`select data from health_days`), /steps/)
    const [account] = await db
      .insert(schema.users)
      .values({ name: 'Private Two', email: 'private2@example.org' })
      .returning()
    assert.equal(account?.lifeExpectancyYears, 80)
    const data =
      JSON.stringify(await sql`select * from users`) +
      JSON.stringify(await sql`select * from journal_entries`) +
      JSON.stringify(await sql`select * from capture_terms`)
    assert.doesNotMatch(data, /private|secret|hello|1988-03-11/i)
    await migrateStorage(sql, raw, next, 'verify')
    console.log('Storage integration passed')
  } finally {
    await db.$client.end()
  }
} finally {
  await sql.end()
  await rm(dir, { recursive: true, force: true })
}
