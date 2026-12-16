import { createId } from '@paralleldrive/cuid2'
import { relations, sql } from 'drizzle-orm'
import type { HealthDayData, HealthMetric } from '../health'
import type { ContactDetails, ContactLink } from '../contact'
import type { AttachmentMeta, JournalMeta } from '../journal-meta'
import type { Overlay } from '../overlay'
import type { PersonalityDetails, PersonalityTest } from '../personality'
import {
  boolean,
  customType,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'

// These dates and numbers are encrypted as text at the driver boundary.
const privateNumber = customType<{ data: number; driverData: string }>({
  dataType: () => 'text',
  toDriver: String,
  fromDriver: Number,
})
export const storageState = pgTable('storage_state', {
  id: integer('id').primaryKey(),
  keyId: text('key_id').notNull(),
})

// Enums
export const importanceEnum = pgEnum('importance', ['Low', 'Medium', 'High'])
export const fileTypeEnum = pgEnum('file_type', ['image', 'document', 'video', 'audio', 'other'])
export const goalStatusEnum = pgEnum('goal_status', ['active', 'archived'])
export const trackingItemStatusEnum = pgEnum('tracking_item_status', ['active', 'archived'])
export const personCategoryEnum = pgEnum('person_category', ['to_process', 'exploring', 'long_term', 'context_bound'])
// Living-portrait list buckets on the Self page. Most rows are short, list-shaped
// items (energizers, drainers, just-for-me, triggers, releases, year-ahead);
// patterns are also rows but additionally carry a `pattern_category` so they
// group on the page (relational / self / communication / body-state / choice).
export const selfListKindEnum = pgEnum('self_list_kind', [
  'energizer',
  'drainer',
  'just_for_me',
  'proud',
  'pattern',
  'trigger',
  'release',
  'year_ahead',
])
export const openQuestionStatusEnum = pgEnum('open_question_status', ['open', 'settled'])
export const selfPatternCategoryEnum = pgEnum('self_pattern_category', [
  'relational',
  'self_pattern',
  'communication',
  'body_state',
  'choice',
])

/**
 * The audit columns carried by every non-junction table, declared once.
 *
 * `$onUpdate` is a **Drizzle-level** default, not a database trigger: it runs
 * whenever an update goes through the ORM and emits no DDL, so adding it
 * generates no migration. A raw `UPDATE` in psql still won't touch the column —
 * that would need a trigger, which is deliberately not what this is.
 *
 * It exists because keeping `updatedAt` correct by hand does not scale: 29 of
 * the 32 update sites in the service layer were carrying an identical
 * `updatedAt: new Date()`, and three of those had to thread it through a typed
 * patch object just to satisfy the pattern. It is a maintenance tax on every
 * new write, paid forever, to restate the same fact.
 *
 * The three sites that did NOT set it were all fine as written — `next_bids`
 * has no `updatedAt` column at all, and the third is the goal re-link pass in
 * `backup.import`, which now restates the column explicitly so a restore keeps
 * the backed-up timestamp. An explicit value always wins over `$onUpdate`, so
 * opting out stays possible where it is meant.
 *
 * The argument here is structural rather than bug-driven: correct-by-
 * construction beats correct-by-review for a field this easy to forget on the
 * next table someone adds.
 *
 * ONE CAVEAT, and it is the reason seven update sites still restate the column
 * by hand: **`$onUpdate` does not rescue an empty `.set({})`.** Drizzle raises
 * "No values to set" while building the query, before any `$onUpdate` value is
 * applied. So a patch-shaped update whose fields are all optional — `people`,
 * `tasks`, `connections`, `person_groups`, and the three typed patch builders —
 * would throw on an id-only call that previously succeeded. Those sites seed
 * `updatedAt: new Date()` to guarantee a non-empty SET, and say so locally.
 * Sites whose columns are always present just let `$onUpdate` do it.
 */
const timestamps = {
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at')
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
}

// Users table.
//
// `id` is a self-generated UUID — Auth.js's Drizzle adapter expects users.id
// to be a uuid and defaults a new id at insert time. `passwordHash` is set
// by the credentials sign-up flow (server action) and read by the Credentials
// provider's authorize callback. `emailVerified` + `image` exist for adapter
// compatibility (mirrors the Auth.js core type) — emailVerified is unused for
// v1 (no email confirmation), `image` is unused (we store uploaded avatars
// under `avatarUrl`).
export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: timestamp('email_verified', { mode: 'date' }),
  image: text('image'),
  passwordHash: text('password_hash'),
  // avatarUrl is the canonical avatar reference rendered by Avatar.tsx.
  // For uploaded avatars it holds a `/api/files/{fileId}` path; null means
  // "use the initials fallback".
  avatarUrl: text('avatar_url'),
  // BCP-47 locale code (e.g. "en", "es"). Nullable: null means the user has
  // never picked a language and the client should fall back to its browser
  // detector (navigator.language → fallback "en"). Adding a new supported
  // language is a JSON drop + a tuple entry in src/i18n/config.ts — no DB
  // migration. Free-form text (vs enum) keeps that promise.
  locale: text('locale'),
  // Personal invite code: any member's code admits a new signup while the
  // INVITE_CODE gate is on (see server/services/auth.ts). Minted at
  // registration; lazy-minted on first profile read for rows the Auth.js
  // adapter created (OIDC sign-ins bypass registerUser). Nullable exactly for
  // that window between adapter insert and first read.
  inviteCode: text('invite_code').unique(),
  // The Life tab: the day the user was born (their own calendar day) and how
  // many years they plan on. Together they are the grid of weeks; a null birth
  // date makes the tab ask for it first.
  birthDate: text('birth_date'),
  lifeExpectancyYears: privateNumber('life_expectancy_years')
    .notNull()
    .$defaultFn(() => 80),
  ...timestamps,
})

// Auth.js `accounts` table — required by @auth/drizzle-adapter when ANY OAuth
// provider is configured (it stores the provider's user id + tokens). Empty in
// v1 since the only enabled provider is Credentials (which doesn't write here),
// but the table must exist or NextAuth's adapter assertions fail at boot.
// Schema mirrors the adapter's `AdapterAccount` shape exactly.
export const accounts = pgTable(
  'accounts',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    provider: text('provider').notNull(),
    providerAccountId: text('provider_account_id').notNull(),
    refresh_token: text('refresh_token'),
    access_token: text('access_token'),
    expires_at: integer('expires_at'),
    token_type: text('token_type'),
    scope: text('scope'),
    id_token: text('id_token'),
    session_state: text('session_state'),
  },
  (t) => [uniqueIndex('accounts_provider_account_unique').on(t.provider, t.providerAccountId)],
)

// Uploaded files (avatars, person photos, sync attachments): one row per file,
// the record half. The BYTES live in the app's bucket at `files/<id>` — the key
// derives from this row's id (`fileKey`, server/services/file-refs.ts), so no
// column stores a path. services/files.ts writes, reads and deletes both
// halves together. The metadata (filename, mime, size) drives the
// `/api/files/[id]` serving route; ownership is enforced at read time by
// matching `ownerId` against the current session user. (Until November 2026
// the bytes lived here, in a bytea `data` column; 0004 dropped it.)
export const files = pgTable(
  'files',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    fileName: text('file_name').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('files_owner_idx').on(t.ownerId)],
)

// Values table
export const values = pgTable('values', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => createId()),
  name: text('name').notNull(),
  color: text('color').notNull(),
  // The user's own reading of the value: what "belonging" means to them, in
  // their words. The behaviours are evidence of it, so this is what makes them
  // make sense. Null until written.
  interpretation: text('interpretation'),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  ...timestamps,
})

// Behaviors that confirm a value — concrete actions or habits the user uses
// as evidence they're living a value (e.g. Family → "Date night every
// Saturday"). Atomic rows so one can be added/removed without rewriting the
// rest. orderIdx is per-value position; created_at preserved for "captured at"
// nostalgia and as a tiebreaker if orderIdx ties.
export const valueBehaviors = pgTable('value_behaviors', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => createId()),
  valueId: text('value_id')
    .notNull()
    .references(() => values.id, { onDelete: 'cascade' }),
  content: text('content').notNull(),
  orderIdx: integer('order_idx').notNull().default(0),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

// Goals table
export const goals = pgTable(
  'goals',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    title: text('title').notNull(),
    description: text('description').notNull(),
    emoji: text('emoji'), // Stores either native emoji or URL to custom emoji image
    // Self-FK with ON DELETE SET NULL: deleting a parent goal orphans the
    // children rather than wiping a sub-tree silently. Drizzle's relations()
    // block already resolves the link in TS; this adds the Postgres-level
    // constraint so orphans can't accumulate via direct DB writes or imports.
    parentId: text('parent_id').references((): AnyPgColumn => goals.id, { onDelete: 'set null' }),
    positionX: real('position_x').notNull(),
    positionY: real('position_y').notNull(),
    status: goalStatusEnum('status').notNull().default('active'),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    ...timestamps,
  },
  // Every getAll filters by (userId, status='active'); we also list children
  // by parentId. These are the hot read paths on the canvas.
  (t) => [index('goals_user_status_idx').on(t.userId, t.status), index('goals_parent_idx').on(t.parentId)],
)

// Tasks table
export const tasks = pgTable(
  'tasks',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    goalId: text('goal_id')
      .notNull()
      .references(() => goals.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description'),
    emoji: text('emoji'), // Native emoji or URL to custom emoji image — distinct from the parent goal's emoji
    difficulty: integer('difficulty').notNull(), // 1, 2, or 3
    completed: boolean('completed').notNull().default(false),
    // Single deadline date for the task. Null = unscheduled (sits in the
    // Horizons "Backlog" lane). The Horizons board buckets tasks into
    // monthly/quarterly/yearly columns by COMPUTING which bucket the date
    // falls into right now (auto-rollup): a task scheduled for September 15
    // sits in Yearly until July arrives, then in Quarterly through August,
    // then promotes to Monthly when September starts. This replaces the
    // earlier horizon enum + horizonAt anchor — same idea, simpler primitive.
    scheduledAt: timestamp('scheduled_at'),
    ...timestamps,
  },
  // Every per-goal task fetch joins on goal_id; the Horizons board scans
  // by scheduled_at for non-null, non-completed tasks.
  (t) => [index('tasks_goal_idx').on(t.goalId), index('tasks_scheduled_idx').on(t.scheduledAt)],
)

// Connections table
export const connections = pgTable(
  'connections',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    source: text('source')
      .notNull()
      .references(() => goals.id, { onDelete: 'cascade' }),
    target: text('target')
      .notNull()
      .references(() => goals.id, { onDelete: 'cascade' }),
    weight: real('weight').notNull(),
    ...timestamps,
  },
  // Importance/progress calculations scan outgoing edges by source; the
  // graph also queries incoming edges by target.
  (t) => [index('connections_source_idx').on(t.source), index('connections_target_idx').on(t.target)],
)

// Tracking Items table
//
// Items are user-owned. goalId is OPTIONAL — items live in the user's library
// regardless of any goal association, and unlinked items appear as "Unscoped"
// in the UI. Goal deletion sets goalId NULL (not cascade) so the item survives.
export const trackingItems = pgTable(
  'tracking_items',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    goalId: text('goal_id').references(() => goals.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    description: text('description'),
    order: integer('order').notNull().default(0),
    status: trackingItemStatusEnum('status').notNull().default('active'),
    deletedAt: timestamp('deleted_at'),
    // A drawing to line the camera up with (a pose outline for body pictures),
    // in coordinates normalized to the camera frame. Set from the phone app;
    // null for almost every item. Shape: `overlaySchema` in ~/lib/overlay.
    overlay: jsonb('overlay').$type<Overlay>(),
    // How many pictures a week of this item takes (1 to 12); null means any
    // number. Read by the screens only: the server enforces nothing.
    photosPerWeek: integer('photos_per_week'),
    // The Apple Health metric this item follows (a key of HEALTH_METRICS in
    // ~/lib/health), shown as the week's figure in a sync; null for none.
    healthMetric: text('health_metric').$type<HealthMetric>(),
    ...timestamps,
  },
  (t) => [index('tracking_items_user_idx').on(t.userId)],
)

// Weekly Sync table
//
// One row per user per week. templateId is the snapshot source: when create
// runs against a template, every sync_template_items row is materialized into
// a weekly_sync_items row with the same orderIdx. Going forward the sync can
// be edited (add/remove items, reorder) without affecting the template.
export const weeklySync = pgTable(
  'weekly_sync',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    weekDate: timestamp('week_date').notNull(), // Sunday of the retrospective week
    templateId: text('template_id').references(() => syncTemplates.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  // getByWeek and getWeeklyRetrospectiveData filter by (userId, weekDate);
  // unique because there's exactly one sync per user per week.
  (t) => [uniqueIndex('weekly_sync_user_week_unique').on(t.userId, t.weekDate)],
)

// Weekly Sync Items table
//
// textContent holds the user's notes inline (no more notes.txt on disk).
// orderIdx is per-sync ordering — initialized from the template's order at
// create time, but mutable per sync via reorderItems.
export const weeklySyncItems = pgTable(
  'weekly_sync_items',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    weeklySyncId: text('weekly_sync_id')
      .notNull()
      .references(() => weeklySync.id, { onDelete: 'cascade' }),
    trackingItemId: text('tracking_item_id')
      .notNull()
      .references(() => trackingItems.id, { onDelete: 'cascade' }),
    textContent: text('text_content'),
    orderIdx: integer('order_idx').notNull().default(0),
    ...timestamps,
  },
  // Every retrospective render reads (weekly_sync_id, order_idx) — give it
  // a covering index so the ORDER BY doesn't sort.
  (t) => [index('weekly_sync_items_sync_order_idx').on(t.weeklySyncId, t.orderIdx)],
)

// Named text blocks on a sync item, under its notes: a meeting's transcript,
// its summary. Content can name people like the notes do; the item's
// `sync_item_mentions` index is rebuilt from the notes and every block.
export const syncItemBlocks = pgTable(
  'sync_item_blocks',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    weeklySyncItemId: text('weekly_sync_item_id')
      .notNull()
      .references(() => weeklySyncItems.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    content: text('content').notNull().default(''),
    orderIdx: integer('order_idx').notNull().default(0),
    ...timestamps,
  },
  (t) => [index('sync_item_blocks_item_order_idx').on(t.weeklySyncItemId, t.orderIdx)],
)

// Apple Health, one row per user per calendar day of daily totals, as the
// phone last sent it (each send replaces the day). Shape: ~/lib/health.
export const healthDays = pgTable(
  'health_days',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    data: jsonb('data').$type<HealthDayData>().notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex('health_days_user_day_unique').on(t.userId, t.day)],
)

// Sync templates — named bundles of tracking items. A template is the default
// recipe for what a sync covers; the partial unique index below enforces
// "at most one default per user" so a fresh weekly sync knows what to snapshot.
export const syncTemplates = pgTable(
  'sync_templates',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('sync_templates_one_default_per_user')
      .on(t.userId)
      .where(sql`is_default = true`),
  ],
)

// Junction: which tracking items a template includes, and in what order.
// (template_id, tracking_item_id) is unique — an item can only appear once per template.
export const syncTemplateItems = pgTable(
  'sync_template_items',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    templateId: text('template_id')
      .notNull()
      .references(() => syncTemplates.id, { onDelete: 'cascade' }),
    trackingItemId: text('tracking_item_id')
      .notNull()
      .references(() => trackingItems.id, { onDelete: 'cascade' }),
    orderIdx: integer('order_idx').notNull().default(0),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('sync_template_items_pair_unique').on(t.templateId, t.trackingItemId)],
)

// Generic polymorphic attachments table. parent_type discriminates
// ('weekly_sync_item' and 'journal_entry' today; designed to extend to other
// entities later). The bytes are a file (`files` row + its object in the
// bucket). The `fileId` FK cascades from `files` to here: deleting the file row
// removes the attachment row, never the other way round, so a delete goes
// through services/files.ts `deleteFiles` (bytes, then the file row).
export const attachments = pgTable(
  'attachments',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    parentType: text('parent_type').notNull(),
    parentId: text('parent_id').notNull(),
    fileName: text('file_name').notNull(),
    fileType: fileTypeEnum('file_type').notNull(),
    fileId: text('file_id')
      .notNull()
      .references(() => files.id, { onDelete: 'cascade' }),
    sizeBytes: integer('size_bytes'),
    // When and where it was taken, and a line about it (~/lib/journal-meta).
    meta: jsonb('meta').$type<AttachmentMeta>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('attachments_parent_idx').on(t.parentType, t.parentId), index('attachments_user_idx').on(t.userId)],
)

// People table (Personal CRM)
export const people = pgTable(
  'people',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    // What the user calls them; `@nickname` links to them like their name.
    nickname: text('nickname'),
    emoji: text('emoji'),
    category: personCategoryEnum('category').notNull(),
    // How to reach them (~/lib/contact): phones, emails, addresses, company.
    // The birthday is their "Birthday" important date.
    contact: jsonb('contact').$type<ContactDetails>(),
    // The card in the iPhone's Contacts this person syncs with, and the state
    // both last agreed on (the merge's base). Set by the phone only.
    contactLink: jsonb('contact_link').$type<ContactLink>(),
    boardOrder: integer('board_order').notNull().default(0),
    appreciation: text('appreciation'),
    myNeeds: text('my_needs'),
    legacyMessage: text('legacy_message'),
    selfReflection: text('self_reflection'),
    decideBy: timestamp('decide_by'),
    archivedAt: timestamp('archived_at'),
    ...timestamps,
  },
  (t) => [index('people_user_idx').on(t.userId)],
)

// The journal: one entry per user per calendar day. `day` is the user's own
// day (a date, no instant), named by whoever writes: the browser, the phone or
// an MCP tool. `content` is the diary prose and `highlights` the day's short
// list; both can mention people as `@[Name](person:<id>)` (grammar in
// ~/lib/journal). Pictures are `attachments` rows with
// parentType = 'journal_entry'.
export const journalEntries = pgTable(
  'journal_entries',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    content: text('content').notNull().default(''),
    highlights: jsonb('highlights').$type<string[]>().notNull().default([]),
    // What the day carries besides its words: the time it was written, the
    // place, the weather, the steps, the app it came from (~/lib/journal-meta).
    meta: jsonb('meta').$type<JournalMeta>(),
    ...timestamps,
  },
  (t) => [uniqueIndex('journal_entries_user_day_unique').on(t.userId, t.day)],
)

// Who an entry is about: the people named in its text (derived on every write)
// and the people tagged on it (`tagged`, kept across writes). It is the index
// behind "where did I write about this person". Deleting a person drops the rows; the entry's text keeps the name.
export const journalMentions = pgTable(
  'journal_mentions',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    entryId: text('entry_id')
      .notNull()
      .references(() => journalEntries.id, { onDelete: 'cascade' }),
    personId: text('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    // Tagged by hand rather than named in the text: kept when the text is
    // rewritten, and set only through `people` on a write.
    tagged: boolean('tagged').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('journal_mentions_pair_unique').on(t.entryId, t.personId),
    index('journal_mentions_person_idx').on(t.personId),
  ],
)

// The same index for the other two texts that can name a person: a task's
// title and description, and the notes on a weekly sync item. One table per
// source, each with real foreign keys, so deleting a task, a sync item or a
// person takes its rows with it.
export const taskMentions = pgTable(
  'task_mentions',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    personId: text('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('task_mentions_pair_unique').on(t.taskId, t.personId),
    index('task_mentions_person_idx').on(t.personId),
  ],
)

export const syncItemMentions = pgTable(
  'sync_item_mentions',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    weeklySyncItemId: text('weekly_sync_item_id')
      .notNull()
      .references(() => weeklySyncItems.id, { onDelete: 'cascade' }),
    personId: text('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('sync_item_mentions_pair_unique').on(t.weeklySyncItemId, t.personId),
    index('sync_item_mentions_person_idx').on(t.personId),
  ],
)

// Bucket list — things the user wants to do before dying. Flat list, scoped to user.
// completedAt nullable: null = pending, non-null = completed (timestamp records when).
// description holds longer-form context; people-to-do-with attached via junction.
export const bucketListItems = pgTable('bucket_list_items', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => createId()),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  content: text('content').notNull(),
  description: text('description'),
  completedAt: timestamp('completed_at'),
  ...timestamps,
})

// Junction: bucket list items ↔ people. "People I want to do this with."
// Cascade-deletes from either side.
export const bucketListItemPeople = pgTable('bucket_list_item_people', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => createId()),
  bucketItemId: text('bucket_item_id')
    .notNull()
    .references(() => bucketListItems.id, { onDelete: 'cascade' }),
  personId: text('person_id')
    .notNull()
    .references(() => people.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

// Next bids — actionable things I can do to improve a relationship: a gift,
// a gesture, a check-in, an apology. Captured when noticed (not when needed)
// so the well doesn't run dry. Each row has an optional deadline (`dueAt`)
// and a completion marker (`completedAt`) — done bids stay visible (struck
// through) instead of being deleted, so the trail of fulfilled bids is preserved.
export const nextBids = pgTable(
  'next_bids',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    personId: text('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    content: text('content').notNull(),
    dueAt: timestamp('due_at'),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  // Pulse drives `listUpcoming` off open bids by person — partial index on
  // (person_id) WHERE completed_at IS NULL keeps it tiny and fast.
  (t) => [
    index('next_bids_person_idx').on(t.personId),
    index('next_bids_open_idx')
      .on(t.personId)
      .where(sql`completed_at IS NULL`),
  ],
)

// Important dates — yearly-recurring dates per person (birthday, anniversary,
// graduation, etc.). `month`/`day` define the recurrence; `year` is optional
// (the original year, used for "turning N this year" math). Surfaces in Pulse
// when the next occurrence is within the upcoming window. NOT the same as
// next_bids (`due_at`) — bids are one-shot deadlines, important dates repeat.
export const importantDates = pgTable(
  'important_dates',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    personId: text('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    month: privateNumber('month').notNull(),
    day: privateNumber('day').notNull(),
    year: privateNumber('year'),
    ...timestamps,
  },
  (t) => [index('important_dates_person_idx').on(t.personId)],
)

// Task-Referent junction (many-to-many: a task can have multiple referent people,
// a person can be a referent on multiple tasks).
export const taskReferents = pgTable(
  'task_referents',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    personId: text('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  // GoalNode reads referents per-task; PersonModal reads them per-person.
  (t) => [index('task_referents_task_idx').on(t.taskId), index('task_referents_person_idx').on(t.personId)],
)

// Person groups — user-defined tags (Family, Work, University, etc.). A person
// can belong to multiple groups; a group can contain multiple people.
export const personGroups = pgTable('person_groups', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => createId()),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  color: text('color').notNull(),
  orderIdx: integer('order_idx').notNull().default(0),
  ...timestamps,
})

export const peopleToGroups = pgTable('people_to_groups', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => createId()),
  personId: text('person_id')
    .notNull()
    .references(() => people.id, { onDelete: 'cascade' }),
  groupId: text('group_id')
    .notNull()
    .references(() => personGroups.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

// Tasks ↔ groups. Same `person_groups` rows the people side uses — the
// group concept is intentionally cross-entity ("Family" can hold both my
// partner and the "call mom" task). Cascade-deletes on both sides.
export const tasksToGroups = pgTable('tasks_to_groups', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => createId()),
  taskId: text('task_id')
    .notNull()
    .references(() => tasks.id, { onDelete: 'cascade' }),
  groupId: text('group_id')
    .notNull()
    .references(() => personGroups.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

// User Self table — one row per user, the substrate of the living-portrait Self
// page. Prose-shaped fields (this-year description, story, attachment, love
// languages, apology language, conflict style, stress response, note to future
// self) live on this row; list-shaped buckets (energizers/drainers, just-for-me,
// patterns, triggers, releases, year-ahead) live in `self_list_items` instead so
// users can add/remove a single item without rewriting prose.
export const userSelf = pgTable('user_self', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => createId()),
  userId: uuid('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  // Living-portrait prose fields. `descriptionYear` is the calendar year the
  // current `thisYearSelfDescription` was written for — when the user opens
  // a new year, the UI offers to archive the previous one.
  thisYearSelfDescription: text('this_year_self_description'),
  descriptionYear: integer('description_year'),
  myStory: text('my_story'),
  attachmentTendencies: text('attachment_tendencies'),
  loveLanguageGive: text('love_language_give'),
  loveLanguageReceive: text('love_language_receive'),
  apologyLanguage: text('apology_language'),
  conflictStyle: text('conflict_style'),
  stressResponse: text('stress_response'),
  noteToFutureSelf: text('note_to_future_self'),
  ...timestamps,
})

// Self list items — atomic rows for every list-shaped section on the Self page.
// One table for all kinds keeps the surface small and lets the UI treat them
// uniformly (add a row, edit content, delete, reorder). `patternCategory` is
// only meaningful when `kind = 'pattern'` — null for every other kind.
export const selfListItems = pgTable(
  'self_list_items',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: selfListKindEnum('kind').notNull(),
    patternCategory: selfPatternCategoryEnum('pattern_category'),
    content: text('content').notNull(),
    orderIdx: integer('order_idx').notNull().default(0),
    ...timestamps,
  },
  (t) => [index('self_list_items_user_kind_idx').on(t.userId, t.kind)],
)

// Open questions: the life questions the user is living with ("Why do I want
// to be a founder?"). Thinking about one accumulates as dated notes; when it
// settles, the answer is written down and the question keeps its history.
// Optional links to the goals and people it touches.
export const openQuestions = pgTable(
  'open_questions',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    question: text('question').notNull(),
    // Why it matters now.
    context: text('context'),
    status: openQuestionStatusEnum('status').notNull().default('open'),
    answer: text('answer'),
    // What the user knows so far, rewritten now and then from the notes (by
    // hand or by Claude); not the answer, which is written when it settles.
    summary: text('summary'),
    summaryUpdatedAt: timestamp('summary_updated_at'),
    settledAt: timestamp('settled_at'),
    orderIdx: integer('order_idx').notNull().default(0),
    ...timestamps,
  },
  (t) => [index('open_questions_user_idx').on(t.userId)],
)

export const openQuestionNotes = pgTable(
  'open_question_notes',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    questionId: text('question_id')
      .notNull()
      .references(() => openQuestions.id, { onDelete: 'cascade' }),
    content: text('content').notNull(),
    ...timestamps,
  },
  (t) => [index('open_question_notes_question_idx').on(t.questionId)],
)

export const openQuestionGoals = pgTable(
  'open_question_goals',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    questionId: text('question_id')
      .notNull()
      .references(() => openQuestions.id, { onDelete: 'cascade' }),
    goalId: text('goal_id')
      .notNull()
      .references(() => goals.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('open_question_goals_pair_unique').on(t.questionId, t.goalId)],
)

export const openQuestionPeople = pgTable(
  'open_question_people',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    questionId: text('question_id')
      .notNull()
      .references(() => openQuestions.id, { onDelete: 'cascade' }),
    personId: text('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('open_question_people_pair_unique').on(t.questionId, t.personId)],
)

// Personality test results (MBTI, Enneagram, Big Five, …), mostly recorded by
// Claude from a PDF or a screenshot. Several per test are allowed: a retake is
// a new row, and the newest is the one shown. `test` is one of
// `personalityTestValues` and `details` is that test's structured scores, both
// checked by the zod union in ~/lib/personality, not by the database.
export const personalityResults = pgTable(
  'personality_results',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    test: text('test').$type<PersonalityTest>().notNull(),
    takenAt: date('taken_at', { mode: 'string' }),
    source: text('source'),
    summary: text('summary').notNull(),
    details: jsonb('details').$type<PersonalityDetails>().notNull(),
    notes: text('notes'),
    ...timestamps,
  },
  (t) => [index('personality_results_user_idx').on(t.userId)],
)

// Captures: whatever was on the user's mind, dropped from the phone's Action
// Button, Siri, the web or Claude, as text or as a voice note (the audio is a
// file; the phone transcribes it and sends the text after). Each is kept here
// and routed once (services/captures.ts): aimed at an open question it becomes
// a note on it (`noteId`), otherwise a task in the user's TickTick Inbox
// (`tickTickTaskId`, not a `ticktick_links` row: it is not an Anansi task).
export const captureKindEnum = pgEnum('capture_kind', ['text', 'voice'])
export const captureStatusEnum = pgEnum('capture_status', ['new', 'routed', 'archived'])
export const captureSourceEnum = pgEnum('capture_source', ['phone', 'web', 'mcp'])
// Which of the user's devices made a phone capture: the iPhone itself, or the
// Apple Watch (whose notes reach the server directly or through the phone).
export const captureDeviceEnum = pgEnum('capture_device', ['iphone', 'watch'])
// A voice note's words come from the server's transcriber (the box's Whisper,
// services/captures.ts): `pending` until they do, `failed` when it refused the
// audio, `none` for a typed capture. `transcript_source` says who wrote them;
// the user's own words are never replaced by a late server result.
export const transcriptStatusEnum = pgEnum('transcript_status', ['pending', 'done', 'failed', 'none'])
export const transcriptSourceEnum = pgEnum('transcript_source', ['server', 'phone', 'user'])
// What became of a capture's TickTick task, as the poller last saw it
// (services/captures.ts `checkTickTickTasks`): still `open`, `done` (completed
// or won't do), or `deleted` (in TickTick's trash, or nowhere to be found).
export const captureTickTickStateEnum = pgEnum('capture_ticktick_state', ['open', 'done', 'deleted'])

export const captures = pgTable(
  'captures',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: captureKindEnum('kind').notNull(),
    // The typed text, or a voice note's words: the transcript with the user's
    // dictionary applied (`capture_terms`), or the words the user wrote.
    text: text('text'),
    // What the transcriber heard, before the dictionary: kept so a correction can
    // always be checked against it. Null for typed text and the user's own words.
    heard: text('heard'),
    // The voice note tidied by the gateway's `smart` model from `text`: a short
    // title and clean notes, in the note's language (server/tidy.ts). What goes to
    // TickTick or the question when present; `text` and `heard` stay as they are.
    title: text('title'),
    notes: text('notes'),
    tidiedAt: timestamp('tidied_at'),
    tidyError: text('tidy_error'),
    fileId: text('file_id').references(() => files.id, { onDelete: 'set null' }),
    durationMs: integer('duration_ms'),
    questionId: text('question_id').references(() => openQuestions.id, { onDelete: 'set null' }),
    // The open-question note it became. No FK: the note can be deleted on its own.
    noteId: text('note_id'),
    tickTickTaskId: text('ticktick_task_id'),
    // The TickTick list the task landed in (the Inbox's real id), to delete it again.
    tickTickProjectId: text('ticktick_project_id'),
    // That list's name when the task was made ("Inbox" for the Inbox): what the Inbox tab says.
    tickTickListName: text('ticktick_list_name'),
    // What became of that task in TickTick, and when the poller last looked.
    // Null when there is no task. A task moved to another list is followed:
    // the project and the list's name above are updated.
    tickTickState: captureTickTickStateEnum('ticktick_state'),
    tickTickCheckedAt: timestamp('ticktick_checked_at'),
    status: captureStatusEnum('status').notNull().default('new'),
    routeError: text('route_error'),
    routedAt: timestamp('routed_at'),
    source: captureSourceEnum('source').notNull(),
    // The device it was made on (`phone` captures only; null for the web and MCP).
    device: captureDeviceEnum('device'),
    // The moment on the device that captured it, as it said.
    capturedAt: timestamp('captured_at').notNull().defaultNow(),
    transcriptStatus: transcriptStatusEnum('transcript_status').notNull().default('none'),
    transcribeAttempts: integer('transcribe_attempts').notNull().default(0),
    transcribeError: text('transcribe_error'),
    // When the sweep may try a pending one again (null: now).
    transcribeAfter: timestamp('transcribe_after'),
    transcribedAt: timestamp('transcribed_at'),
    transcriptSource: transcriptSourceEnum('transcript_source'),
    // The device's own id for the capture (its outbox op), so a send repeated
    // after a lost answer finds the capture it already made instead of a second.
    clientId: text('client_id'),
    // The phone's recording log that came with it (steps, states, levels; never
    // the note's words): how a recording from the Action Button went.
    deviceLog: text('device_log'),
    ...timestamps,
  },
  (t) => [
    index('captures_user_captured_idx').on(t.userId, t.capturedAt.desc()),
    index('captures_transcript_status_idx').on(t.transcriptStatus),
    uniqueIndex('captures_user_client_unique').on(t.userId, t.clientId),
  ],
)

// The user's dictionary for voice notes: what the transcriber hears ("tic tic")
// and what was meant ("TickTick"). Applied to every server transcript before it
// is stored (`applyTerms` in src/lib/captures.ts), handed to Whisper as
// vocabulary and to the tidy model as a glossary. One entry per heard phrase,
// case aside.
export const captureTerms = pgTable(
  'capture_terms',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    heard: text('heard').notNull(),
    meant: text('meant').notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex('capture_terms_user_heard_unique').on(t.userId, sql`lower(${t.heard})`)],
)

// MCP OAuth tables — Anansi acts as its own OAuth 2.1 Authorization Server for
// the MCP server at /api/mcp. Five tables: dynamically-registered clients, the
// short-lived authorization codes minted on consent, access and refresh tokens
// issued to MCP clients, and an audit log for security-relevant OAuth events.
//
// Bearer tokens themselves are NEVER persisted — only their SHA-256 hash lives
// in the DB (`token_hash`). A DB compromise yields nothing replayable.

export const mcpOauthClients = pgTable(
  'mcp_oauth_clients',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()), // serves as the public OAuth `client_id`
    clientName: text('client_name').notNull(),
    redirectUris: text('redirect_uris').array().notNull(),
    grantTypes: text('grant_types')
      .array()
      .notNull()
      .default(sql`ARRAY['authorization_code','refresh_token']`),
    // PKCE public-client flow only — no client secret. MCP clients are public.
    tokenEndpointAuthMethod: text('token_endpoint_auth_method').notNull().default('none'),
    scope: text('scope').notNull().default('anansi:read anansi:write'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('mcp_oauth_clients_created_idx').on(t.createdAt)],
)

// Single-use, 60-second-TTL auth codes bound to PKCE challenge + redirect_uri.
// `consumed_at` flips on first redemption so a stolen code can't be reused.
export const mcpAuthorizationCodes = pgTable(
  'mcp_authorization_codes',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()), // serves as the code value
    clientId: text('client_id')
      .notNull()
      .references(() => mcpOauthClients.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    redirectUri: text('redirect_uri').notNull(),
    codeChallenge: text('code_challenge').notNull(),
    // Only S256 accepted; column exists for spec completeness + future-proofing.
    codeChallengeMethod: text('code_challenge_method').notNull(),
    scope: text('scope').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    consumedAt: timestamp('consumed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('mcp_auth_codes_user_client_idx').on(t.userId, t.clientId)],
)

export const mcpAccessTokens = pgTable(
  'mcp_access_tokens',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    tokenHash: text('token_hash').notNull().unique(), // SHA-256 hex of the raw token
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    clientId: text('client_id')
      .notNull()
      .references(() => mcpOauthClients.id, { onDelete: 'cascade' }),
    scope: text('scope').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('mcp_access_tokens_hash_idx').on(t.tokenHash), index('mcp_access_tokens_user_idx').on(t.userId)],
)

// Refresh tokens use rotating semantics: on each refresh we mint a new pair and
// stamp the old refresh row with revoked_at + rotated_to (id of the replacement)
// so the audit trail is preserved. `SELECT … FOR UPDATE` inside the rotation tx
// prevents two concurrent refreshes from both succeeding.
export const mcpRefreshTokens = pgTable(
  'mcp_refresh_tokens',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    tokenHash: text('token_hash').notNull().unique(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    clientId: text('client_id')
      .notNull()
      .references(() => mcpOauthClients.id, { onDelete: 'cascade' }),
    scope: text('scope').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    revokedAt: timestamp('revoked_at'),
    rotatedTo: text('rotated_to'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('mcp_refresh_tokens_hash_idx').on(t.tokenHash), index('mcp_refresh_tokens_user_idx').on(t.userId)],
)

// Consent rows let us auto-approve subsequent /authorize hits for the same
// (user, client) pair without re-prompting. Revoking a grant deletes the row
// so the next reconnect requires fresh consent.
export const mcpConsents = pgTable(
  'mcp_consents',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    clientId: text('client_id')
      .notNull()
      .references(() => mcpOauthClients.id, { onDelete: 'cascade' }),
    scope: text('scope').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('mcp_consents_user_client_unique').on(t.userId, t.clientId)],
)

// Free-form text event column (rather than an enum) so we can add new events
// without a migration. Meta is JSON-stringified ad-hoc context. user_id is
// nullable + SET NULL so the audit trail survives user deletion.
export const mcpAuditLog = pgTable(
  'mcp_audit_log',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    event: text('event').notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    clientId: text('client_id'),
    ip: text('ip'),
    meta: text('meta'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('mcp_audit_log_event_idx').on(t.event), index('mcp_audit_log_created_idx').on(t.createdAt)],
)

// Goal-Value junction table (many-to-many relationship)
export const goalValues = pgTable('goal_values', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => createId()),
  goalId: text('goal_id')
    .notNull()
    .references(() => goals.id, { onDelete: 'cascade' }),
  valueId: text('value_id')
    .notNull()
    .references(() => values.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

// Relations
export const usersRelations = relations(users, ({ one, many }) => ({
  values: many(values),
  goals: many(goals),
  weeklySync: many(weeklySync),
  trackingItems: many(trackingItems),
  syncTemplates: many(syncTemplates),
  attachments: many(attachments),
  people: many(people),
  personGroups: many(personGroups),
  bucketListItems: many(bucketListItems),
  self: one(userSelf, {
    fields: [users.id],
    references: [userSelf.userId],
  }),
  selfListItems: many(selfListItems),
  accounts: many(accounts),
  files: many(files),
}))

export const accountsRelations = relations(accounts, ({ one }) => ({
  user: one(users, {
    fields: [accounts.userId],
    references: [users.id],
  }),
}))

export const filesRelations = relations(files, ({ one }) => ({
  owner: one(users, {
    fields: [files.ownerId],
    references: [users.id],
  }),
}))

export const bucketListItemsRelations = relations(bucketListItems, ({ one, many }) => ({
  user: one(users, {
    fields: [bucketListItems.userId],
    references: [users.id],
  }),
  peopleLinks: many(bucketListItemPeople),
}))

export const bucketListItemPeopleRelations = relations(bucketListItemPeople, ({ one }) => ({
  bucketItem: one(bucketListItems, {
    fields: [bucketListItemPeople.bucketItemId],
    references: [bucketListItems.id],
  }),
  person: one(people, {
    fields: [bucketListItemPeople.personId],
    references: [people.id],
  }),
}))

export const peopleRelations = relations(people, ({ one, many }) => ({
  user: one(users, {
    fields: [people.userId],
    references: [users.id],
  }),
  taskReferents: many(taskReferents),
  groupMemberships: many(peopleToGroups),
  nextBids: many(nextBids),
  importantDates: many(importantDates),
}))

export const nextBidsRelations = relations(nextBids, ({ one }) => ({
  person: one(people, {
    fields: [nextBids.personId],
    references: [people.id],
  }),
}))

export const importantDatesRelations = relations(importantDates, ({ one }) => ({
  person: one(people, {
    fields: [importantDates.personId],
    references: [people.id],
  }),
}))

export const personGroupsRelations = relations(personGroups, ({ one, many }) => ({
  user: one(users, {
    fields: [personGroups.userId],
    references: [users.id],
  }),
  memberships: many(peopleToGroups),
  taskMemberships: many(tasksToGroups),
}))

export const peopleToGroupsRelations = relations(peopleToGroups, ({ one }) => ({
  person: one(people, {
    fields: [peopleToGroups.personId],
    references: [people.id],
  }),
  group: one(personGroups, {
    fields: [peopleToGroups.groupId],
    references: [personGroups.id],
  }),
}))

export const taskReferentsRelations = relations(taskReferents, ({ one }) => ({
  task: one(tasks, {
    fields: [taskReferents.taskId],
    references: [tasks.id],
  }),
  person: one(people, {
    fields: [taskReferents.personId],
    references: [people.id],
  }),
}))

export const userSelfRelations = relations(userSelf, ({ one }) => ({
  user: one(users, {
    fields: [userSelf.userId],
    references: [users.id],
  }),
}))

export const selfListItemsRelations = relations(selfListItems, ({ one }) => ({
  user: one(users, {
    fields: [selfListItems.userId],
    references: [users.id],
  }),
}))

export const valuesRelations = relations(values, ({ one, many }) => ({
  user: one(users, {
    fields: [values.userId],
    references: [users.id],
  }),
  goalValues: many(goalValues),
  behaviors: many(valueBehaviors),
}))

export const valueBehaviorsRelations = relations(valueBehaviors, ({ one }) => ({
  value: one(values, {
    fields: [valueBehaviors.valueId],
    references: [values.id],
  }),
}))

export const goalsRelations = relations(goals, ({ one, many }) => ({
  user: one(users, {
    fields: [goals.userId],
    references: [users.id],
  }),
  parent: one(goals, {
    fields: [goals.parentId],
    references: [goals.id],
  }),
  children: many(goals),
  tasks: many(tasks),
  trackingItems: many(trackingItems),
  goalValues: many(goalValues),
  sourceConnections: many(connections, {
    relationName: 'source',
  }),
  targetConnections: many(connections, {
    relationName: 'target',
  }),
}))

export const tasksRelations = relations(tasks, ({ one, many }) => ({
  goal: one(goals, {
    fields: [tasks.goalId],
    references: [goals.id],
  }),
  referents: many(taskReferents),
  groupMemberships: many(tasksToGroups),
}))

export const tasksToGroupsRelations = relations(tasksToGroups, ({ one }) => ({
  task: one(tasks, {
    fields: [tasksToGroups.taskId],
    references: [tasks.id],
  }),
  group: one(personGroups, {
    fields: [tasksToGroups.groupId],
    references: [personGroups.id],
  }),
}))

export const connectionsRelations = relations(connections, ({ one }) => ({
  sourceGoal: one(goals, {
    fields: [connections.source],
    references: [goals.id],
    relationName: 'source',
  }),
  targetGoal: one(goals, {
    fields: [connections.target],
    references: [goals.id],
    relationName: 'target',
  }),
}))

export const trackingItemsRelations = relations(trackingItems, ({ one, many }) => ({
  user: one(users, {
    fields: [trackingItems.userId],
    references: [users.id],
  }),
  goal: one(goals, {
    fields: [trackingItems.goalId],
    references: [goals.id],
  }),
  weeklySyncItems: many(weeklySyncItems),
  templateItems: many(syncTemplateItems),
}))

export const syncTemplatesRelations = relations(syncTemplates, ({ one, many }) => ({
  user: one(users, {
    fields: [syncTemplates.userId],
    references: [users.id],
  }),
  items: many(syncTemplateItems),
  syncs: many(weeklySync),
}))

export const syncTemplateItemsRelations = relations(syncTemplateItems, ({ one }) => ({
  template: one(syncTemplates, {
    fields: [syncTemplateItems.templateId],
    references: [syncTemplates.id],
  }),
  trackingItem: one(trackingItems, {
    fields: [syncTemplateItems.trackingItemId],
    references: [trackingItems.id],
  }),
}))

// Polymorphic — no declarative relation to parent. Resolve via app logic
// keyed on parentType ('weekly_sync_item' for now).
export const attachmentsRelations = relations(attachments, ({ one }) => ({
  user: one(users, {
    fields: [attachments.userId],
    references: [users.id],
  }),
}))

export const weeklySyncRelations = relations(weeklySync, ({ one, many }) => ({
  user: one(users, {
    fields: [weeklySync.userId],
    references: [users.id],
  }),
  template: one(syncTemplates, {
    fields: [weeklySync.templateId],
    references: [syncTemplates.id],
  }),
  weeklySyncItems: many(weeklySyncItems),
}))

export const weeklySyncItemsRelations = relations(weeklySyncItems, ({ one }) => ({
  weeklySync: one(weeklySync, {
    fields: [weeklySyncItems.weeklySyncId],
    references: [weeklySync.id],
  }),
  trackingItem: one(trackingItems, {
    fields: [weeklySyncItems.trackingItemId],
    references: [trackingItems.id],
  }),
}))

export const goalValuesRelations = relations(goalValues, ({ one }) => ({
  goal: one(goals, {
    fields: [goalValues.goalId],
    references: [goals.id],
  }),
  value: one(values, {
    fields: [goalValues.valueId],
    references: [values.id],
  }),
}))

// API keys for the phone app's REST API (/api/v1/*). Created by the signed-in
// user on the web (Profile → Devices), shown once, and stored only as a
// SHA-256 hash. A key is the whole credential: no scopes, no expiry, revoked
// by the user. `prefix` is the first characters of the raw key so the list can
// tell keys apart without holding anything secret.
export const apiKeys = pgTable(
  'api_keys',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    prefix: text('prefix').notNull(),
    tokenHash: text('token_hash').notNull().unique(), // SHA-256 hex of the raw key
    lastUsedAt: timestamp('last_used_at'),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('api_keys_user_idx').on(t.userId)],
)

// ── TickTick ────────────────────────────────────────────────────────────────
//
// The two-way sync with one TickTick list (see server/ticktick/). Each task is
// a task in that list, named `{emoji} {title}`, tagged with its goal, in the
// section (Past due, November 2026, …) its due day puts it in.

/** What the last sync agreed a linked item looks like, in TickTick's terms. */
export interface TickTickSnapshot {
  /** As TickTick shows it: `{emoji} {title}`. */
  title: string
  content: string
  completed?: boolean
  /** The due day, YYYY-MM-DD in the connection's time zone. */
  due?: string | null
  /** The goal's tag (its title, lowercased: TickTick lowercases tags). */
  goal?: string | null
  /** The section the task was last put in (a `SectionKey`). */
  section?: string | null
  /** Legacy: until November 2026 a task was a subtask of its goal's task. */
  parent?: string | null
}

// One row per user. The access token is encrypted with a key derived from
// AUTH_SECRET (server/ticktick/crypto.ts); TickTick issues no refresh token,
// so a token it stops accepting means connecting again (`needsReauth`).
export const tickTickConnections = pgTable('ticktick_connections', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => createId()),
  userId: uuid('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  accessToken: text('access_token').notNull(),
  // The list everything syncs into. Null until one is picked.
  projectId: text('project_id'),
  projectName: text('project_name'),
  // Where captures go (services/captures.ts): a list the user picked for them,
  // or null for TickTick's own Inbox. Never the sync's list.
  captureProjectId: text('capture_project_id'),
  captureProjectName: text('capture_project_name'),
  // The IANA zone due dates are read in: an Anansi date is a day, a TickTick
  // all-day date is that day's midnight somewhere.
  timeZone: text('time_zone')
    .notNull()
    .$defaultFn(() => 'UTC'),
  needsReauth: boolean('needs_reauth').notNull().default(false),
  lastSyncedAt: timestamp('last_synced_at'),
  lastError: text('last_error'),
  ...timestamps,
})

// A task and the TickTick task it is. No FK to tasks on purpose: the link
// outlives a local delete, which is how the sync learns to delete the TickTick
// side. `kind = 'goal'` rows are legacy (goals were TickTick tasks until
// November 2026); the sync removes them and their TickTick tasks.
export const tickTickLinks = pgTable(
  'ticktick_links',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'goal' | 'task'>().notNull(),
    localId: text('local_id').notNull(),
    remoteId: text('remote_id').notNull(),
    snapshot: jsonb('snapshot').$type<TickTickSnapshot>().notNull(),
    // open: in the list's undone tasks. closed: completed there, absent from
    // them, looked up once. gone: deleted or moved out of the list, looked up
    // once; nothing syncs until it shows up again.
    remoteState: text('remote_state').$type<'open' | 'closed' | 'gone'>().notNull().default('open'),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('ticktick_links_local_unique').on(t.userId, t.kind, t.localId),
    uniqueIndex('ticktick_links_remote_unique').on(t.userId, t.remoteId),
  ],
)

// The Life tab: chapters of the user's life, past or planned ("Primary school",
// "Living in SF", "Starting a family"). They may overlap and may link goals.
// A null start is "since I was born", a null end "until the end" (the birth
// date plus the life expectancy), so an open-ended chapter is the rest of a
// life rather than an undefined one. Past or future is never stored: it
// follows from the dates and today.
export const lifeChapters = pgTable(
  'life_chapters',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    emoji: text('emoji'),
    color: text('color').notNull(),
    notes: text('notes'),
    startDay: text('start_day'),
    endDay: text('end_day'),
    ...timestamps,
  },
  (t) => [index('life_chapters_user_idx').on(t.userId)],
)

export const lifeChapterGoals = pgTable(
  'life_chapter_goals',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    chapterId: text('chapter_id')
      .notNull()
      .references(() => lifeChapters.id, { onDelete: 'cascade' }),
    goalId: text('goal_id')
      .notNull()
      .references(() => goals.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('life_chapter_goals_pair_unique').on(t.chapterId, t.goalId),
    index('life_chapter_goals_goal_idx').on(t.goalId),
  ],
)

// Views: named selections of chapters ("Education", "Where I lived", "Family"),
// so the grid shows a few at a time instead of every chapter at once.
export const lifeViews = pgTable(
  'life_views',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    emoji: text('emoji'),
    orderIdx: integer('order_idx').notNull().default(0),
    ...timestamps,
  },
  (t) => [index('life_views_user_idx').on(t.userId)],
)

export const lifeViewChapters = pgTable(
  'life_view_chapters',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    viewId: text('view_id')
      .notNull()
      .references(() => lifeViews.id, { onDelete: 'cascade' }),
    chapterId: text('chapter_id')
      .notNull()
      .references(() => lifeChapters.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('life_view_chapters_pair_unique').on(t.viewId, t.chapterId)],
)
