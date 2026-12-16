// The pre-metadata journal import left three standalone snapshot tables
// outside Drizzle. Their owner runs this offline after the main migration.
// Retain the SQL types, including dates and UUIDs. Seal every text and JSON
// field, even the legacy link IDs (these tables have no foreign keys).
import { isDeepStrictEqual } from 'node:util'
import postgres from 'postgres'
import { fieldCodec } from '../src/server/storage/fields'
import { keyId, readKey } from '../src/server/storage/key'

const mode = process.argv[2]
if (mode !== 'seal' && mode !== 'verify' && mode !== 'rotate') throw new Error('Expected seal, verify or rotate')
const { ANANSI_KEY_FILE, ANANSI_PREVIOUS_KEY_FILE, PGHOST, PGDATABASE } = process.env
if (!ANANSI_KEY_FILE || !PGHOST?.startsWith('/') || !PGDATABASE)
  throw new Error('Supply a runtime key, local socket and database')
if (mode !== 'verify' && !process.argv.includes('--offline')) throw new Error('Stop writers and pass --offline')
const key = readKey(ANANSI_KEY_FILE)
const previous = mode === 'rotate' && ANANSI_PREVIOUS_KEY_FILE ? readKey(ANANSI_PREVIOUS_KEY_FILE) : null
if (mode === 'rotate' && (!previous || keyId(previous) === keyId(key)))
  throw new Error('Expected a different previous key')
const sql = postgres({ host: PGHOST, database: PGDATABASE, max: 1, prepare: false })
try {
  const counts = await sql.begin(async (tx) => {
    const [state] = await tx`select key_id from public.storage_state where id=1 for share`
    if (state?.key_id !== keyId(key)) throw new Error('Run main migration first')
    const result: Record<string, number> = {}
    for (const kind of ['journal_entries', 'attachments', 'journal_mentions']) {
      const name = '_backup_20261202_' + kind
      const table = tx('public.' + name)
      await tx`lock table ${table} in share row exclusive mode`
      const fields = await tx<
        { column_name: string; data_type: string }[]
      >`select column_name,data_type from information_schema.columns where table_schema='public' and table_name=${name} and data_type in ('text','jsonb') order by ordinal_position`
      if (!fields.length) throw new Error('Missing archive fields')
      const rows = await tx<
        (Record<string, unknown> & { locator: string })[]
      >`select ctid::text as locator,* from ${table}`
      for (const { column_name: field, data_type: type } of fields) {
        const json = type === 'jsonb'
        const codec = fieldCodec(key, name + '.' + field, json)
        const old = previous ? fieldCodec(previous, name + '.' + field, json) : null
        for (const row of rows) {
          const value = row[field]
          if (value === null) continue
          if (mode === 'verify') {
            codec.decode(value)
            continue
          }
          const original = old ? old.decode(value) : value
          const encoded = codec.encode(original)
          const param = json ? tx.json(encoded as postgres.JSONValue) : String(encoded)
          const [updated] = await tx<
            { locator: string; value: unknown }[]
          >`update ${table} set ${tx(field)}=${param} where ctid=${row.locator}::tid returning ctid::text as locator,${tx(field)} as value`
          if (!updated || !isDeepStrictEqual(codec.decode(updated.value), original))
            throw new Error('Archive verification failed')
          row.locator = updated.locator
        }
        if (mode === 'seal') {
          const col = tx(field)
          const guard = json ? tx`coalesce((${col}->>'sealed') like 'a1.%',false)` : tx`${col} like 'a1.%'`
          // Repeated seal attempts fail on the existing constraint and roll back.
          await tx`alter table ${table} add constraint ${tx('sealed_' + field)} check (${col} is null or ${guard})`
        }
      }
      result[kind] = rows.length
    }
    return result
  })
  console.log('Verified legacy snapshots', counts)
} catch {
  console.error('Archive operation rolled back. Check the key, schema, owner and migration state.')
  process.exitCode = 1
} finally {
  await sql.end()
}
