// Personal CRM. People are first a reflection surface: the fields are prompts
// (appreciation, my needs, legacy message). Each also carries a contact card
// (nickname, phones, emails, addresses, company, the "Birthday" date), which
// can sync both ways with a card in the iPhone's Contacts: see ~/lib/contact.
//
// Also home to the two person-ownership guards the next-bids, important-dates
// and bucket-list services share. People own no rows themselves; every child
// table (next_bids, important_dates, …) proves ownership by joining back here.
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm'
import { db } from '~/lib/data'
import {
  bucketListItemPeople,
  bucketListItems,
  goals,
  importantDates,
  people,
  peopleToGroups,
  taskReferents,
  tasks,
} from '~/lib/data/schema'
import type { CreatePerson, PersonCategory, UpdatePerson } from '~/lib/api/types'
import {
  contactChanges,
  contactDetails,
  contactSyncInputSchema,
  isBirthdayLabel,
  mergeContact,
  normalizeContact,
  type ContactFields,
  type ContactInput,
  type ContactLink,
  type ContactSyncInput,
} from '~/lib/contact'
import { decodeImageUpload, UploadValidationError } from '~/lib/image-upload'
import { checkRateLimit } from '~/lib/rate-limit'
import { AppError } from './errors'
import { fileUrl } from './file-refs'
import { releaseFile, saveFile } from './files'

/**
 * Two ownership guards, because the callers genuinely want different things and
 * collapsing them would be a client-visible change:
 *
 *   - `ownsPerson` — for reads. A list endpoint returns `[]` for a person the
 *     caller doesn't own, so an unauthorised id is indistinguishable from a
 *     person with nothing attached.
 *   - `assertOwnsPerson` — for writes, where silently succeeding on someone
 *     else's row would be worse than an error.
 *
 * Both are NOT_FOUND-shaped rather than FORBIDDEN, so neither leaks existence.
 */
export async function ownsPerson(userId: string, personId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.id, personId), eq(people.userId, userId)))
    .limit(1)
  return row !== undefined
}

export async function assertOwnsPerson(userId: string, personId: string) {
  if (!(await ownsPerson(userId, personId))) {
    throw new AppError('NOT_FOUND', 'Person not found or access denied')
  }
}

export async function list(userId: string, input?: { includeArchived?: boolean }) {
  const rows = await db.select().from(people).where(eq(people.userId, userId))
  const visible = input?.includeArchived ? rows : rows.filter((p) => p.archivedAt === null)
  if (visible.length === 0) return [] as ((typeof rows)[number] & { groupIds: string[] })[]

  // Hydrate group memberships so the directory can render group chips
  // without a per-row query.
  const memberships = await db
    .select()
    .from(peopleToGroups)
    .where(
      inArray(
        peopleToGroups.personId,
        visible.map((p) => p.id),
      ),
    )
  return visible.map((p) => ({
    ...p,
    groupIds: memberships.filter((m) => m.personId === p.id).map((m) => m.groupId),
  }))
}

export async function getById(userId: string, id: string) {
  const [row] = await db
    .select()
    .from(people)
    .where(and(eq(people.id, id), eq(people.userId, userId)))
    .limit(1)
  if (!row) return null
  const memberships = await db.select().from(peopleToGroups).where(eq(peopleToGroups.personId, row.id))
  return { ...row, groupIds: memberships.map((m) => m.groupId) }
}

export async function create(userId: string, input: CreatePerson) {
  const { groupIds, ...rest } = input
  const [newPerson] = await db
    .insert(people)
    .values({ ...rest, ...cleanCard(rest), userId })
    .returning()
  if (!newPerson) throw new AppError('INTERNAL_SERVER_ERROR', 'Failed to create person')
  if (groupIds?.length) {
    await db.insert(peopleToGroups).values(groupIds.map((groupId) => ({ personId: newPerson.id, groupId })))
  }
  return newPerson
}

/**
 * `groupIds` is replace-set: omit to leave memberships untouched, `[]` clears.
 * A new `emoji` that replaces an uploaded photo releases the old photo's file.
 */
export async function update(userId: string, input: UpdatePerson) {
  const { id, groupIds, ...fields } = input
  const updateData = { ...fields, ...cleanCard(fields) }
  const [prev] =
    updateData.emoji === undefined
      ? []
      : await db
          .select({ emoji: people.emoji })
          .from(people)
          .where(and(eq(people.id, id), eq(people.userId, userId)))
          .limit(1)
  const [updated] = await db
    .update(people)
    // updatedAt restated — see services/connections.ts update.
    .set({ ...updateData, updatedAt: new Date() })
    .where(and(eq(people.id, id), eq(people.userId, userId)))
    .returning()

  if (groupIds !== undefined) {
    await db.delete(peopleToGroups).where(eq(peopleToGroups.personId, id))
    if (groupIds.length > 0) {
      await db.insert(peopleToGroups).values(groupIds.map((groupId) => ({ personId: id, groupId })))
    }
  }
  if (updated && prev && prev.emoji !== updated.emoji) await releaseFile(userId, prev.emoji)
  return updated
}

const blankToNull = (s: string | null) => {
  const t = s?.trim()
  return t === undefined || t === '' ? null : t
}

/** A blank nickname is none; contact details are stored in their one form (null when empty). */
function cleanCard(p: { nickname?: string | null; contact?: CreatePerson['contact'] }) {
  const out: { nickname?: string | null; contact?: ReturnType<typeof contactDetails> } = {}
  if (p.nickname !== undefined) out.nickname = blankToNull(p.nickname)
  if (p.contact !== undefined) out.contact = p.contact ? contactDetails(p.contact) : null
  return out
}

/** Archiving is the preferred removal — `remove` is only for wrong entries. */
export async function archive(userId: string, id: string) {
  const [updated] = await db
    .update(people)
    .set({ archivedAt: new Date() })
    .where(and(eq(people.id, id), eq(people.userId, userId)))
    .returning()
  return updated
}

export async function unarchive(userId: string, id: string) {
  const [updated] = await db
    .update(people)
    .set({ archivedAt: null })
    .where(and(eq(people.id, id), eq(people.userId, userId)))
    .returning()
  return updated
}

/** Hard delete. An uploaded photo goes with the person: its file, bytes included. */
export async function remove(userId: string, id: string) {
  const [removed] = await db
    .delete(people)
    .where(and(eq(people.id, id), eq(people.userId, userId)))
    .returning({ emoji: people.emoji })
  if (removed) await releaseFile(userId, removed.emoji)
  return { success: true }
}

/**
 * Lightweight drag-drop endpoint — updates only category + boardOrder without
 * requiring the full person payload, and without triggering validation on the
 * other reflection fields.
 */
export async function setCategory(
  userId: string,
  input: { id: string; category: PersonCategory; boardOrder?: number },
) {
  const [updated] = await db
    .update(people)
    .set({
      category: input.category,
      boardOrder: input.boardOrder ?? 0,
    })
    .where(and(eq(people.id, input.id), eq(people.userId, userId)))
    .returning()
  return updated
}

/**
 * Tasks where this person is a referent — used by PersonModal to show the
 * action surface alongside the reflection fields.
 */
export async function getTasksAsReferent(userId: string, personId: string) {
  // Verify the person belongs to the user (prevents enumeration via task refs).
  if (!(await ownsPerson(userId, personId))) return []

  return await db
    .select({
      taskId: tasks.id,
      taskTitle: tasks.title,
      completed: tasks.completed,
      goalId: goals.id,
      goalTitle: goals.title,
      goalEmoji: goals.emoji,
    })
    .from(taskReferents)
    .innerJoin(tasks, eq(taskReferents.taskId, tasks.id))
    .innerJoin(goals, eq(tasks.goalId, goals.id))
    .where(and(eq(taskReferents.personId, personId), eq(goals.userId, userId), eq(goals.status, 'active')))
}

/**
 * Bucket list items the person is named on. Mirror of getTasksAsReferent — used
 * by PersonModal to surface the cross-link from the People side.
 */
export async function getBucketListItemsAsParticipant(userId: string, personId: string) {
  // Verify the person belongs to the user (prevents enumeration via junction rows).
  if (!(await ownsPerson(userId, personId))) return []

  return await db
    .select({
      id: bucketListItems.id,
      content: bucketListItems.content,
      completedAt: bucketListItems.completedAt,
    })
    .from(bucketListItemPeople)
    .innerJoin(bucketListItems, eq(bucketListItemPeople.bucketItemId, bucketListItems.id))
    .where(and(eq(bucketListItemPeople.personId, personId), eq(bucketListItems.userId, userId)))
    .orderBy(asc(bucketListItems.createdAt))
}

/**
 * Upload a picture for a person, as a file (services/files.ts); the returned
 * URL is a `/api/files/{id}` pointer the caller stashes in `people.emoji` (the
 * column already accepts URL-typed values via Avatar.tsx). The photo it
 * replaces is released by `update`; a photo uploaded and never saved onto a
 * person (a modal cancelled after the pick) stays behind unnamed.
 */
export async function uploadImage(userId: string, input: { fileName: string; data: string }) {
  const rl = checkRateLimit('people.uploadImage', `user:${userId}`, { limit: 20, windowMs: 60_000 })
  if (!rl.allowed) throw new AppError('TOO_MANY_REQUESTS', 'Too many uploads, slow down')

  let decoded
  try {
    decoded = decodeImageUpload(input.data)
  } catch (err) {
    if (err instanceof UploadValidationError) throw new AppError('BAD_REQUEST', err.message)
    throw err
  }

  const file = await saveFile(userId, {
    fileName: input.fileName,
    mimeType: decoded.mime ?? 'application/octet-stream',
    bytes: decoded.buffer,
  })
  return { url: fileUrl(file.id) }
}

// ── The contact card, and the iPhone's Contacts ──────────────────────────────

async function birthdayDate(personId: string) {
  const rows = await db.select().from(importantDates).where(eq(importantDates.personId, personId))
  return rows.find((r) => isBirthdayLabel(r.label)) ?? null
}

async function ownedPerson(userId: string, personId: string) {
  const [row] = await db
    .select()
    .from(people)
    .where(and(eq(people.id, personId), eq(people.userId, userId)))
    .limit(1)
  if (!row) throw new AppError('NOT_FOUND', 'Person not found or access denied')
  return row
}

type PersonRow = typeof people.$inferSelect

async function fieldsOf(person: PersonRow): Promise<Required<ContactFields>> {
  const b = await birthdayDate(person.id)
  return normalizeContact({
    ...(person.contact ?? {}),
    nickname: person.nickname,
    birthday: b ? { month: b.month, day: b.day, year: b.year } : null,
  })
}

/** What syncs with a card: the nickname, the details and the birthday. */
export async function contactFields(userId: string, personId: string) {
  return fieldsOf(await ownedPerson(userId, personId))
}

/** Writes the fields that differ; the birthday is the person's "Birthday" date. */
async function writeFields(person: PersonRow, before: ContactInput, next: Required<ContactFields>) {
  const changed = contactChanges(before, next)
  if (changed.some((k) => k !== 'birthday')) {
    await db
      .update(people)
      .set({ nickname: next.nickname, contact: contactDetails(next), updatedAt: new Date() })
      .where(eq(people.id, person.id))
  }
  if (!changed.includes('birthday')) return
  const row = await birthdayDate(person.id)
  const b = next.birthday
  if (!b) {
    if (row) await db.delete(importantDates).where(eq(importantDates.id, row.id))
  } else if (row) {
    await db
      .update(importantDates)
      .set({ month: b.month, day: b.day, year: b.year ?? null, updatedAt: new Date() })
      .where(eq(importantDates.id, row.id))
  } else {
    await db
      .insert(importantDates)
      .values({ personId: person.id, label: 'Birthday', month: b.month, day: b.day, year: b.year ?? null })
  }
}

/**
 * One sync with a card in the phone's Contacts (the phone's only way in):
 * `fields` is the card as it is now. Merged with Anansi's side against the
 * last agreed state (`mergeContact`), stored, and answered: the phone writes
 * the answer back onto the card. A first sync, or a sync with another card
 * than the linked one, links it. A card linked to someone else is refused.
 */
export async function syncContact(userId: string, personId: string, input: ContactSyncInput) {
  const { contactId, fields } = contactSyncInputSchema.parse(input)
  const person = await ownedPerson(userId, personId)
  const [taken] = await db
    .select({ id: people.id, name: people.name })
    .from(people)
    .where(
      and(eq(people.userId, userId), ne(people.id, personId), sql`${people.contactLink}->>'contactId' = ${contactId}`),
    )
    .limit(1)
  if (taken) throw new AppError('CONFLICT', `That contact is linked to ${taken.name}. Unlink it there first.`)

  const anansi = await fieldsOf(person)
  const base = person.contactLink?.contactId === contactId ? person.contactLink.snapshot : null
  const merged = mergeContact(base, anansi, fields)
  await writeFields(person, anansi, merged)
  const link: ContactLink = { contactId, snapshot: merged, syncedAt: new Date().toISOString() }
  await db.update(people).set({ contactLink: link }).where(eq(people.id, personId))
  return { fields: merged, syncedAt: link.syncedAt }
}

/** The person stops syncing with their card. Nothing is deleted on either side. */
export async function unlinkContact(userId: string, personId: string) {
  await ownedPerson(userId, personId)
  await db.update(people).set({ contactLink: null, updatedAt: new Date() }).where(eq(people.id, personId))
  return { success: true }
}
