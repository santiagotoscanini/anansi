import postgres from 'postgres'
import { objectStoreFromEnv } from '../src/server/object-store'
import { readKey } from '../src/server/storage/key'
import { migrateStorage } from '../src/server/storage/migrate'

const mode = process.argv[2]
if (mode !== 'seal' && mode !== 'rotate' && mode !== 'verify' && mode !== 'retire')
  throw new Error('Expected seal, verify, rotate or retire')
const { DATABASE_URL, ANANSI_KEY_FILE, ANANSI_PREVIOUS_KEY_FILE } = process.env
const raw = objectStoreFromEnv(process.env)
if (!DATABASE_URL || !ANANSI_KEY_FILE || !raw) throw new Error('Database, storage key and bucket required')
if (mode !== 'verify' && !process.argv.includes('--offline')) throw new Error('Stop all writers and pass --offline')
if (mode === 'retire' && !process.argv.includes('--remove-verified-sources'))
  throw new Error('Explicit retirement confirmation required')
if (mode === 'seal' && ANANSI_PREVIOUS_KEY_FILE) throw new Error('Use rotate to change keys')
const sql = postgres(DATABASE_URL, { max: 1, prepare: false })
try {
  console.log(
    await migrateStorage(
      sql,
      raw,
      readKey(ANANSI_KEY_FILE),
      mode,
      ANANSI_PREVIOUS_KEY_FILE ? readKey(ANANSI_PREVIOUS_KEY_FILE) : undefined,
    ),
  )
} catch {
  // A PostgresError may contain the original row. Never log it.
  console.error('Storage operation failed. Check key, state, schema and file integrity. Keep all source copies.')
  process.exitCode = 1
} finally {
  await sql.end()
}
