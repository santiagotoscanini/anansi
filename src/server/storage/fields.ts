import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { aessiv } from '@noble/ciphers/aes.js'
import { getTableColumns, getTableName, is, Table } from 'drizzle-orm'
import { derive } from './key'

// Physical names are persistent cryptographic context. Keep the migration and
// the ORM on one registry. IDs, calendar keys, counters and enums remain queryable.
const fields: Record<string, string> = {
  users: 'name email image password_hash avatar_url invite_code birth_date life_expectancy_years',
  accounts: 'provider_account_id refresh_token access_token id_token session_state',
  files: 'file_name mime_type',
  values: 'name interpretation color',
  value_behaviors: 'content',
  goals: 'title description emoji',
  tasks: 'title description emoji',
  tracking_items: 'title description overlay health_metric',
  weekly_sync_items: 'text_content',
  sync_item_blocks: 'title content',
  health_days: 'data',
  sync_templates: 'name',
  attachments: 'file_name meta',
  people: 'name nickname emoji contact contact_link appreciation my_needs legacy_message self_reflection',
  journal_entries: 'content highlights meta',
  bucket_list_items: 'content description',
  next_bids: 'content',
  important_dates: 'label month day year',
  person_groups: 'name color',
  user_self:
    'this_year_self_description my_story attachment_tendencies love_language_give love_language_receive apology_language conflict_style stress_response note_to_future_self',
  self_list_items: 'content',
  open_questions: 'question context answer summary',
  open_question_notes: 'content',
  personality_results: 'test source summary details notes',
  captures: 'text heard title notes tidy_error ticktick_list_name route_error transcribe_error device_log',
  capture_terms: 'heard meant',
  mcp_audit_log: 'ip meta',
  api_keys: 'name',
  ticktick_connections: 'access_token project_name capture_project_name last_error time_zone',
  ticktick_links: 'snapshot',
  life_chapters: 'title emoji color notes start_day end_day',
  life_views: 'name emoji',
}
// Equality/unique indexes require stable ciphertext. RFC 5297 AES-SIV with
// independent 256-bit MAC and encryption keys leaks equality within this column.
const stable = new Set(['users.email', 'users.invite_code', 'accounts.provider_account_id', 'personality_results.test'])
export function fieldCodec(root: Buffer, context: string, json: boolean) {
  const lookup = stable.has(context)
  const key = derive(root, 'field:' + context, lookup ? 64 : 32)
  const aad = Buffer.from(context)
  const prefix = 'a1.'
  // Database defaults also participate in atomic journal cleanup predicates.
  const empty = (v: unknown) =>
    (v === '' && (context === 'journal_entries.content' || context === 'sync_item_blocks.content')) ||
    (context === 'journal_entries.highlights' && Array.isArray(v) && v.length === 0)
  function encode(value: unknown) {
    if (empty(value)) return value
    const bytes = Buffer.from(JSON.stringify(value))
    let body: Uint8Array
    if (lookup) body = aessiv(key, aad).encrypt(bytes)
    else {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      cipher.setAAD(aad)
      body = Buffer.concat([iv, cipher.update(bytes), cipher.final(), cipher.getAuthTag()])
    }
    const token = prefix + Buffer.from(body).toString('base64url')
    return json ? { sealed: token } : token
  }
  function decode(value: unknown) {
    if (empty(value)) return value
    const token = json ? (value as { sealed?: unknown })?.sealed : value
    if (typeof token !== 'string' || !token.startsWith(prefix)) throw new Error('Unsealed ' + context)
    const body = Buffer.from(token.slice(prefix.length), 'base64url')
    if (prefix + body.toString('base64url') !== token) throw new Error('Invalid envelope')
    let bytes: Uint8Array
    if (lookup) bytes = aessiv(key, aad).decrypt(body)
    else {
      const decipher = createDecipheriv('aes-256-gcm', key, body.subarray(0, 12))
      decipher.setAAD(aad)
      decipher.setAuthTag(body.subarray(-16))
      bytes = Buffer.concat([decipher.update(body.subarray(12, -16)), decipher.final()])
    }
    return JSON.parse(Buffer.from(bytes).toString()) as unknown
  }
  return { encode, decode }
}
export function protectedColumns(schema: Record<string, unknown>) {
  const tables = Object.values(schema).filter((t) => is(t, Table))
  return Object.entries(fields).map(([name, list]) => {
    const table = tables.find((t) => getTableName(t) === name)
    if (!table) throw new Error('Unknown protected table ' + name)
    const columns = Object.values(getTableColumns(table))
    return {
      name,
      columns: list.split(' ').map((field) => {
        const column = columns.find((c) => c.name === field)
        if (!column) throw new Error('Unknown protected column ' + name + '.' + field)
        return { column, json: column.getSQLType() === 'jsonb', context: name + '.' + field }
      }),
    }
  })
}
// Install on the actual column instances so joins, returning(), the Auth.js
// adapter, MCP and transactions all pass through the same driver boundary.
export function installCodecs(schema: Record<string, unknown>, root: Buffer) {
  for (const { columns } of protectedColumns(schema))
    for (const { column, json, context } of columns) {
      const codec = fieldCodec(root, context, json)
      column.mapToDriverValue = (value: unknown) => (json ? JSON.stringify(codec.encode(value)) : codec.encode(value))
      column.mapFromDriverValue = (value: unknown) =>
        codec.decode(json && typeof value === 'string' ? JSON.parse(value) : value)
    }
}
