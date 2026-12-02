// Full-fidelity backup: export everything the user owns (DB rows + the bytes of
// their sync and journal attachments, read from the bucket), import wipes their data
// wholesale inside a transaction and rewrites it under the importing user's id.
//
// The format is strict — no back-compat shims. `version: 1` is the contract.
import { and, eq, inArray } from 'drizzle-orm'
import { db } from '~/lib/data'
import {
  attachments,
  bucketListItemPeople,
  bucketListItems,
  captures,
  captureTerms,
  connections,
  files,
  goalValues,
  goals,
  healthDays,
  importantDates,
  journalEntries,
  journalMentions,
  lifeChapterGoals,
  lifeChapters,
  lifeViewChapters,
  lifeViews,
  nextBids,
  openQuestionGoals,
  openQuestionNotes,
  openQuestionPeople,
  openQuestions,
  people,
  peopleToGroups,
  personGroups,
  personalityResults,
  selfListItems,
  syncItemBlocks,
  syncItemMentions,
  syncTemplateItems,
  syncTemplates,
  taskMentions,
  taskReferents,
  tasks,
  tasksToGroups,
  trackingItems,
  userSelf,
  users,
  values,
  weeklySync,
  weeklySyncItems,
} from '~/lib/data/schema'
import { isEmojiGlyph, isOurStorageImageUrl } from '~/lib/emoji-utils'
import { mentionedIds } from '~/lib/mentions'
import { parsePersonalityResult } from '~/lib/personality'
import type { Backup } from '~/lib/api/types'
import { AppError } from './errors'
import { MAX_UPLOAD_BYTES } from '~/lib/image-upload'
import { discardFiles, readFile, removeObjectsOf, saveFile } from './files'
import { requestSync } from '~/server/ticktick/runner'

/**
 * On import a backup is user-supplied JSON — never trust its emoji columns. An
 * emoji glyph or a URL we issued ourselves is accepted; anything else (an
 * external URL pasted under the old loose schema, a hand-edited backup) is
 * dropped to null. Same predicate as the live zod validator, so import policy
 * matches mutation policy.
 */
function safeEmoji(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  if (isEmojiGlyph(value) || isOurStorageImageUrl(value)) return value
  return null
}

/**
 * Strips the user-discriminator column from rows that carry one; the import
 * path re-inserts everything under the caller's own userId.
 */
function stripUser<T extends { userId?: string }>(row: T): Omit<T, 'userId'> {
  const rest: Record<string, unknown> = { ...row }
  delete rest.userId
  return rest as Omit<T, 'userId'>
}

export async function exportAll(userId: string) {
  const [userRow] = await db.select().from(users).where(eq(users.id, userId)).limit(1)
  if (!userRow) throw new AppError('NOT_FOUND', 'User not found')

  const valuesRows = await db.select().from(values).where(eq(values.userId, userId))
  const goalsRows = await db.select().from(goals).where(eq(goals.userId, userId))
  const goalIds = goalsRows.map((g) => g.id)

  const tasksRows = goalIds.length ? await db.select().from(tasks).where(inArray(tasks.goalId, goalIds)) : []
  const connectionsRows = goalIds.length
    ? await db.select().from(connections).where(inArray(connections.source, goalIds))
    : []
  const goalValuesRows = goalIds.length
    ? await db.select().from(goalValues).where(inArray(goalValues.goalId, goalIds))
    : []

  // Tracking items are user-owned, so they're queried by userId, not goalId —
  // an unscoped item (goalId IS NULL) would otherwise be missed.
  const trackingItemsRows = await db.select().from(trackingItems).where(eq(trackingItems.userId, userId))
  const trackingItemIds = trackingItemsRows.map((t) => t.id)

  const weeklySyncRows = await db.select().from(weeklySync).where(eq(weeklySync.userId, userId))
  const weeklySyncIds = weeklySyncRows.map((ws) => ws.id)

  const weeklySyncItemsRows = weeklySyncIds.length
    ? await db.select().from(weeklySyncItems).where(inArray(weeklySyncItems.weeklySyncId, weeklySyncIds))
    : []
  const weeklySyncItemIds = weeklySyncItemsRows.map((wsi) => wsi.id)
  const syncItemBlockRows = weeklySyncItemIds.length
    ? await db.select().from(syncItemBlocks).where(inArray(syncItemBlocks.weeklySyncItemId, weeklySyncItemIds))
    : []
  const healthDayRows = await db.select().from(healthDays).where(eq(healthDays.userId, userId))

  const syncTemplateRows = await db.select().from(syncTemplates).where(eq(syncTemplates.userId, userId))
  const syncTemplateIds = syncTemplateRows.map((t) => t.id)

  const syncTemplateItemRows = syncTemplateIds.length
    ? await db.select().from(syncTemplateItems).where(inArray(syncTemplateItems.templateId, syncTemplateIds))
    : []

  const journalEntryRows = await db.select().from(journalEntries).where(eq(journalEntries.userId, userId))
  const journalEntryIds = journalEntryRows.map((e) => e.id)
  // The people tagged on a day; the ones named in it are read back out of the text.
  const journalTagRows = journalEntryIds.length
    ? await db
        .select({ entryId: journalMentions.entryId, personId: journalMentions.personId })
        .from(journalMentions)
        .where(and(inArray(journalMentions.entryId, journalEntryIds), eq(journalMentions.tagged, true)))
    : []

  // An attachment is exported with its parent: a sync item or a journal entry.
  const attachmentsOf = (parentType: string, parentIds: string[]) =>
    parentIds.length
      ? db
          .select()
          .from(attachments)
          .where(
            and(
              eq(attachments.userId, userId),
              eq(attachments.parentType, parentType),
              inArray(attachments.parentId, parentIds),
            ),
          )
      : Promise.resolve([] as (typeof attachments.$inferSelect)[])
  const attachmentRows = [
    ...(await attachmentsOf('weekly_sync_item', weeklySyncItemIds)),
    ...(await attachmentsOf('journal_entry', journalEntryIds)),
  ]

  const peopleRows = await db.select().from(people).where(eq(people.userId, userId))
  const [userSelfRow] = await db.select().from(userSelf).where(eq(userSelf.userId, userId)).limit(1)
  const personGroupRows = await db.select().from(personGroups).where(eq(personGroups.userId, userId))
  const personIds = peopleRows.map((p) => p.id)

  const peopleToGroupsRows = personIds.length
    ? await db.select().from(peopleToGroups).where(inArray(peopleToGroups.personId, personIds))
    : []

  const nextBidsRows = personIds.length
    ? await db.select().from(nextBids).where(inArray(nextBids.personId, personIds))
    : []

  const importantDateRows = personIds.length
    ? await db.select().from(importantDates).where(inArray(importantDates.personId, personIds))
    : []

  const bucketListRows = await db.select().from(bucketListItems).where(eq(bucketListItems.userId, userId))
  const selfListItemRows = await db.select().from(selfListItems).where(eq(selfListItems.userId, userId))

  const bucketListItemPeopleRows = bucketListRows.length
    ? await db
        .select()
        .from(bucketListItemPeople)
        .where(
          inArray(
            bucketListItemPeople.bucketItemId,
            bucketListRows.map((b) => b.id),
          ),
        )
    : []

  // The two task junctions carry no userId, so ownership comes from the join
  // back to tasks → goals.
  const taskReferentsRows = goalIds.length
    ? await db
        .select({
          id: taskReferents.id,
          taskId: taskReferents.taskId,
          personId: taskReferents.personId,
          createdAt: taskReferents.createdAt,
        })
        .from(taskReferents)
        .innerJoin(tasks, eq(taskReferents.taskId, tasks.id))
        .where(inArray(tasks.goalId, goalIds))
    : []

  const tasksToGroupsRows = goalIds.length
    ? await db
        .select({
          id: tasksToGroups.id,
          taskId: tasksToGroups.taskId,
          groupId: tasksToGroups.groupId,
          createdAt: tasksToGroups.createdAt,
        })
        .from(tasksToGroups)
        .innerJoin(tasks, eq(tasksToGroups.taskId, tasks.id))
        .where(inArray(tasks.goalId, goalIds))
    : []

  // Open questions are user-owned; their notes and links come by question id.
  const openQuestionRows = await db.select().from(openQuestions).where(eq(openQuestions.userId, userId))
  const openQuestionIds = openQuestionRows.map((q) => q.id)
  const openQuestionNoteRows = openQuestionIds.length
    ? await db.select().from(openQuestionNotes).where(inArray(openQuestionNotes.questionId, openQuestionIds))
    : []
  const openQuestionGoalRows = openQuestionIds.length
    ? await db.select().from(openQuestionGoals).where(inArray(openQuestionGoals.questionId, openQuestionIds))
    : []
  const openQuestionPersonRows = openQuestionIds.length
    ? await db.select().from(openQuestionPeople).where(inArray(openQuestionPeople.questionId, openQuestionIds))
    : []
  const personalityRows = await db.select().from(personalityResults).where(eq(personalityResults.userId, userId))
  const captureTermRows = await db.select().from(captureTerms).where(eq(captureTerms.userId, userId))
  const lifeChapterRows = await db.select().from(lifeChapters).where(eq(lifeChapters.userId, userId))
  const lifeChapterGoalRows = lifeChapterRows.length
    ? await db
        .select()
        .from(lifeChapterGoals)
        .where(
          inArray(
            lifeChapterGoals.chapterId,
            lifeChapterRows.map((c) => c.id),
          ),
        )
    : []
  const lifeViewRows = await db.select().from(lifeViews).where(eq(lifeViews.userId, userId))
  const lifeViewChapterRows = lifeViewRows.length
    ? await db
        .select()
        .from(lifeViewChapters)
        .where(
          inArray(
            lifeViewChapters.viewId,
            lifeViewRows.map((v) => v.id),
          ),
        )
    : []
  const captureRows = await db
    .select({ capture: captures, file: files })
    .from(captures)
    .leftJoin(files, eq(captures.fileId, files.id))
    .where(eq(captures.userId, userId))

  // Pull the bytes of every attachment out of the bucket and base64-encode
  // them, one at a time (each is at most an upload's 10 MB). A file whose bytes
  // are missing is skipped rather than fatal — a partial backup beats no
  // backup. attachments.fileId is a NOT NULL FK, so the row always exists; the
  // object is missing only if it was deleted out of band, which the API
  // doesn't allow.
  const exportedFiles: { attachmentId: string; data: string }[] = []
  for (const a of attachmentRows) {
    // A video or a recording is past what a backup file can carry, and past what
    // an import takes back: its row is exported, its bytes are not.
    if ((a.sizeBytes ?? 0) > MAX_UPLOAD_BYTES) {
      console.warn(`[backup.export] attachment ${a.id} is ${a.sizeBytes} bytes, left out of the backup`)
      continue
    }
    const bytes = await readFile(a.fileId)
    if (!bytes) {
      console.warn(`[backup.export] missing file skipped for attachment ${a.id} (fileId ${a.fileId})`)
      continue
    }
    exportedFiles.push({ attachmentId: a.id, data: Buffer.from(bytes).toString('base64') })
  }

  // A capture's audio, by the same rule: past an upload's 10 MB only the row goes.
  const exportedCaptureFiles: { captureId: string; data: string }[] = []
  for (const { capture, file } of captureRows) {
    if (!file || file.sizeBytes > MAX_UPLOAD_BYTES) continue
    const bytes = await readFile(file.id)
    if (!bytes) continue
    exportedCaptureFiles.push({ captureId: capture.id, data: Buffer.from(bytes).toString('base64') })
  }

  return {
    version: 1 as const,
    exportedAt: new Date(),
    user: {
      name: userRow.name,
      email: userRow.email,
      birthDate: userRow.birthDate,
      lifeExpectancyYears: userRow.lifeExpectancyYears,
    },
    values: valuesRows.map(stripUser),
    goals: goalsRows.map(stripUser),
    tasks: tasksRows,
    connections: connectionsRows,
    goalValues: goalValuesRows,
    trackingItems: trackingItemsRows.map(stripUser),
    weeklySync: weeklySyncRows.map(stripUser),
    weeklySyncItems: weeklySyncItemsRows,
    syncTemplates: syncTemplateRows.map(stripUser),
    syncTemplateItems: syncTemplateItemRows,
    attachments: attachmentRows.map(stripUser),
    files: exportedFiles,
    people: peopleRows.map(stripUser),
    userSelf: userSelfRow ? stripUser(userSelfRow) : null,
    taskReferents: taskReferentsRows,
    personGroups: personGroupRows.map(stripUser),
    peopleToGroups: peopleToGroupsRows,
    tasksToGroups: tasksToGroupsRows,
    nextBids: nextBidsRows,
    importantDates: importantDateRows,
    bucketListItems: bucketListRows.map(stripUser),
    bucketListItemPeople: bucketListItemPeopleRows,
    selfListItems: selfListItemRows.map(stripUser),
    journalEntries: journalEntryRows.map((e) => ({
      ...stripUser(e),
      people: journalTagRows.filter((m) => m.entryId === e.id).map((m) => m.personId),
    })),
    openQuestions: openQuestionRows.map(stripUser),
    openQuestionNotes: openQuestionNoteRows,
    openQuestionGoals: openQuestionGoalRows,
    openQuestionPeople: openQuestionPersonRows,
    personalityResults: personalityRows.map(stripUser),
    syncItemBlocks: syncItemBlockRows,
    healthDays: healthDayRows.map(stripUser),
    captures: captureRows.map(({ capture, file }) => {
      const { fileId: _fileId, userId: _userId, ...rest } = capture
      return {
        ...rest,
        audio: file
          ? { fileId: file.id, fileName: file.fileName, mimeType: file.mimeType, sizeBytes: file.sizeBytes }
          : null,
      }
    }),
    captureFiles: exportedCaptureFiles,
    captureTerms: captureTermRows.map(stripUser),
    lifeChapters: lifeChapterRows.map(stripUser),
    lifeChapterGoals: lifeChapterGoalRows,
    lifeViews: lifeViewRows.map(stripUser),
    lifeViewChapters: lifeViewChapterRows,
    // Touched-but-unused — harmless extra context for a future v2 importer.
    // Part of the shipped payload shape, so it stays.
    _trackingItemIds: trackingItemIds,
  }
}

/**
 * Destructive: deletes everything the user owns, then rewrites it from the
 * backup. `confirmReplace` lives in the service signature rather than only in
 * the transport schema deliberately — the guard should travel with the
 * operation, so no future caller can trigger the wipe without opting in.
 *
 * The single transaction is the real safety property: the deletes and every
 * insert commit together or not at all, so a malformed payload that fails
 * halfway leaves the user's data exactly as it was.
 */
export async function importAll(userId: string, input: { backup: Backup; confirmReplace: boolean }) {
  if (input.confirmReplace !== true) {
    throw new AppError('BAD_REQUEST', 'Refusing to replace data without confirmReplace')
  }
  const b = input.backup

  // The files of the attachments being replaced. Their rows go inside the
  // transaction; their bytes leave the bucket only once it has committed, so a
  // rolled-back import still has every attachment it started with. Photos of
  // people and the avatar are not in a backup and are left alone: the
  // restored people still name their photos by URL.
  const held = await db
    .select({ id: attachments.id, fileId: attachments.fileId })
    .from(attachments)
    .where(eq(attachments.userId, userId))
  // A backup names every attachment but carries the bytes only of the ones up
  // to 10 MB: a video is past what the file can hold. When the backup names
  // such an attachment and this account still holds that very attachment, its
  // file stays where it is and the restored row points at it again. Without
  // this an import would quietly delete every video of the account it is
  // restoring. (Into another account there is nothing to keep: those rows are
  // skipped, as before.)
  const carried = new Set(b.files.map((f) => f.attachmentId))
  const inBackup = new Set(b.attachments.map((a) => a.id))
  const keptFileOf = new Map(
    held.filter((a) => inBackup.has(a.id) && !carried.has(a.id)).map((a) => [a.id, a.fileId] as const),
  )
  // A capture's audio follows the same rule: one the backup names without its
  // bytes, still held here as the same file, stays.
  const heldCaptures = await db
    .select({ id: captures.id, fileId: captures.fileId })
    .from(captures)
    .where(eq(captures.userId, userId))
  const carriedCaptures = new Set(b.captureFiles.map((f) => f.captureId))
  const backupAudio = new Map(b.captures.map((c) => [c.id, c.audio?.fileId ?? null] as const))
  const keptCaptureFileOf = new Map(
    heldCaptures
      .filter((c) => c.fileId && !carriedCaptures.has(c.id) && backupAudio.get(c.id) === c.fileId)
      .map((c) => [c.id, c.fileId!] as const),
  )
  const keptFiles = new Set([...keptFileOf.values(), ...keptCaptureFileOf.values()])
  const replaced = [...held.map((a) => a.fileId), ...heldCaptures.flatMap((c) => (c.fileId ? [c.fileId] : []))].filter(
    (fileId) => !keptFiles.has(fileId),
  )
  // The files this import writes, bytes first and rows in the transaction. If
  // it rolls back, their bytes are discarded with it.
  const written: string[] = []

  try {
    await db.transaction(async (tx) => {
      // Nuke. Cascades handle the children: tasks, connections, goalValues,
      // weeklySyncItems, syncTemplateItems, etc. The replaced attachments' file
      // rows go too; their bytes leave the bucket after the commit.
      await tx.delete(goals).where(eq(goals.userId, userId))
      await tx.delete(values).where(eq(values.userId, userId))
      await tx.delete(weeklySync).where(eq(weeklySync.userId, userId))
      await tx.delete(syncTemplates).where(eq(syncTemplates.userId, userId))
      await tx.delete(trackingItems).where(eq(trackingItems.userId, userId))
      await tx.delete(journalEntries).where(eq(journalEntries.userId, userId))
      await tx.delete(attachments).where(eq(attachments.userId, userId))
      if (replaced.length) await tx.delete(files).where(inArray(files.id, replaced))
      await tx.delete(people).where(eq(people.userId, userId))
      await tx.delete(userSelf).where(eq(userSelf.userId, userId))
      await tx.delete(selfListItems).where(eq(selfListItems.userId, userId))
      await tx.delete(personGroups).where(eq(personGroups.userId, userId))
      await tx.delete(bucketListItems).where(eq(bucketListItems.userId, userId))
      await tx.delete(openQuestions).where(eq(openQuestions.userId, userId))
      await tx.delete(personalityResults).where(eq(personalityResults.userId, userId))
      await tx.delete(healthDays).where(eq(healthDays.userId, userId))
      await tx.delete(captures).where(eq(captures.userId, userId))
      await tx.delete(captureTerms).where(eq(captureTerms.userId, userId))
      await tx.delete(lifeChapters).where(eq(lifeChapters.userId, userId))
      await tx.delete(lifeViews).where(eq(lifeViews.userId, userId))

      if (b.values.length) {
        await tx.insert(values).values(b.values.map((v) => ({ ...v, userId })))
      }

      // Goals go in with parentId nulled, then parents are fixed up in a second
      // pass — the export has no topological ordering, so a child can reference
      // a parent that hasn't been inserted yet.
      if (b.goals.length) {
        await tx.insert(goals).values(
          b.goals.map((g) => ({
            id: g.id,
            title: g.title,
            description: g.description,
            emoji: safeEmoji(g.emoji),
            parentId: null,
            positionX: g.positionX,
            positionY: g.positionY,
            status: g.status,
            userId,
            createdAt: g.createdAt,
            updatedAt: g.updatedAt,
          })),
        )
        for (const g of b.goals) {
          if (g.parentId) {
            // `updatedAt` is restated deliberately. Goals are inserted with
            // parentId null and re-linked in this second pass, so without it
            // `timestamps.$onUpdate` would stamp every parented goal with the
            // import time and the restore would quietly lose the backed-up value.
            // An explicit value always beats $onUpdate, which is what makes this
            // work.
            await tx.update(goals).set({ parentId: g.parentId, updatedAt: g.updatedAt }).where(eq(goals.id, g.id))
          }
        }
      }

      if (b.tasks.length) {
        await tx.insert(tasks).values(b.tasks.map((t) => ({ ...t, emoji: safeEmoji(t.emoji) })))
      }
      if (b.goalValues.length) await tx.insert(goalValues).values(b.goalValues)
      if (b.connections.length) await tx.insert(connections).values(b.connections)
      if (b.trackingItems.length) await tx.insert(trackingItems).values(b.trackingItems.map((t) => ({ ...t, userId })))
      if (b.syncTemplates.length) await tx.insert(syncTemplates).values(b.syncTemplates.map((t) => ({ ...t, userId })))
      if (b.syncTemplateItems.length) await tx.insert(syncTemplateItems).values(b.syncTemplateItems)
      if (b.weeklySync.length) await tx.insert(weeklySync).values(b.weeklySync.map((ws) => ({ ...ws, userId })))
      if (b.weeklySyncItems.length) await tx.insert(weeklySyncItems).values(b.weeklySyncItems)
      // A block whose sync item the backup lacks is dropped.
      const restoredSyncItems = new Set(b.weeklySyncItems.map((i) => i.id))
      const blocks = b.syncItemBlocks.filter((bl) => restoredSyncItems.has(bl.weeklySyncItemId))
      if (blocks.length) await tx.insert(syncItemBlocks).values(blocks)
      if (b.healthDays.length) await tx.insert(healthDays).values(b.healthDays.map((d) => ({ ...d, userId })))
      if (b.journalEntries.length) {
        await tx.insert(journalEntries).values(b.journalEntries.map(({ people: _tagged, ...e }) => ({ ...e, userId })))
      }

      // Attachments: for every blob in b.files, store a fresh file owned by the
      // importing user (bytes in the bucket, row in this transaction) and point
      // the attachment at it. Attachments without a matching blob are dropped —
      // partial backups stay partial, no dangling FKs.
      if (b.attachments.length) {
        const blobByAttachmentId = new Map(b.files.map((f) => [f.attachmentId, f.data] as const))
        type AttachmentInsert = typeof attachments.$inferInsert
        const attachmentRows: AttachmentInsert[] = []
        for (const a of b.attachments) {
          const base64 = blobByAttachmentId.get(a.id)
          if (!base64) {
            const kept = keptFileOf.get(a.id)
            if (kept) {
              // Its bytes never left the bucket: the row comes back, the file is the same one.
              attachmentRows.push({
                id: a.id,
                userId,
                parentType: a.parentType,
                parentId: a.parentId,
                fileName: a.fileName,
                fileType: a.fileType,
                fileId: kept,
                sizeBytes: a.sizeBytes,
                meta: a.meta,
                createdAt: a.createdAt,
              })
              continue
            }
            console.warn(`[backup.import] attachment ${a.id} skipped — no file blob in backup`)
            continue
          }
          const buf = Buffer.from(base64.replace(/^data:[^;]+;base64,/, ''), 'base64')
          const file = await saveFile(
            userId,
            {
              fileName: a.fileName,
              // The backup format predates a mime column on attachments — fall
              // back to octet-stream; the file route serves what it's given.
              mimeType: 'application/octet-stream',
              bytes: buf,
            },
            tx,
          )
          written.push(file.id)
          attachmentRows.push({
            id: a.id,
            userId,
            parentType: a.parentType,
            parentId: a.parentId,
            fileName: a.fileName,
            fileType: a.fileType,
            fileId: file.id,
            sizeBytes: a.sizeBytes,
            meta: a.meta,
            createdAt: a.createdAt,
          })
        }
        if (attachmentRows.length) await tx.insert(attachments).values(attachmentRows)
      }

      if (b.people.length) {
        await tx.insert(people).values(b.people.map((p) => ({ ...p, emoji: safeEmoji(p.emoji), userId })))
      }
      // Who each text mentions (journal days, tasks, sync notes), read back out
      // of the text. A mention of someone the backup does not hold stays as
      // text and is not indexed.
      const restoredPeople = new Set(b.people.map((p) => p.id))
      const named = (...texts: (string | null)[]) =>
        mentionedIds(texts.filter(Boolean).join('\n')).filter((personId) => restoredPeople.has(personId))
      const taskMentionRows = b.tasks.flatMap((t) =>
        named(t.title, t.description).map((personId) => ({ taskId: t.id, personId })),
      )
      if (taskMentionRows.length) await tx.insert(taskMentions).values(taskMentionRows)
      const blockTexts = new Map<string, string[]>()
      for (const bl of blocks)
        blockTexts.set(bl.weeklySyncItemId, [...(blockTexts.get(bl.weeklySyncItemId) ?? []), bl.content])
      const syncMentionRows = b.weeklySyncItems.flatMap((i) =>
        named(i.textContent, ...(blockTexts.get(i.id) ?? [])).map((personId) => ({ weeklySyncItemId: i.id, personId })),
      )
      if (syncMentionRows.length) await tx.insert(syncItemMentions).values(syncMentionRows)
      const mentionRows = b.journalEntries.flatMap((e) => {
        const tagged = new Set(e.people.filter((personId) => restoredPeople.has(personId)))
        const named = mentionedIds([e.content, ...e.highlights].join('\n')).filter(
          (personId) => restoredPeople.has(personId) && !tagged.has(personId),
        )
        return [
          ...[...tagged].map((personId) => ({ entryId: e.id, personId, tagged: true })),
          ...named.map((personId) => ({ entryId: e.id, personId })),
        ]
      })
      if (mentionRows.length) await tx.insert(journalMentions).values(mentionRows)
      if (b.userSelf) await tx.insert(userSelf).values({ ...b.userSelf, userId })
      if (b.taskReferents.length) await tx.insert(taskReferents).values(b.taskReferents)
      if (b.personGroups.length) await tx.insert(personGroups).values(b.personGroups.map((g) => ({ ...g, userId })))
      if (b.peopleToGroups.length) await tx.insert(peopleToGroups).values(b.peopleToGroups)
      if (b.tasksToGroups.length) await tx.insert(tasksToGroups).values(b.tasksToGroups)
      if (b.nextBids.length) await tx.insert(nextBids).values(b.nextBids)
      if (b.importantDates.length) await tx.insert(importantDates).values(b.importantDates)
      if (b.bucketListItems.length) {
        await tx.insert(bucketListItems).values(b.bucketListItems.map((it) => ({ ...it, userId })))
      }
      if (b.bucketListItemPeople.length) await tx.insert(bucketListItemPeople).values(b.bucketListItemPeople)
      if (b.selfListItems.length) {
        await tx.insert(selfListItems).values(b.selfListItems.map((it) => ({ ...it, userId })))
      }
      if (b.openQuestions.length) {
        await tx.insert(openQuestions).values(b.openQuestions.map((q) => ({ ...q, userId })))
      }
      if (b.openQuestionNotes.length) await tx.insert(openQuestionNotes).values(b.openQuestionNotes)
      // A link to a goal or a person the backup does not hold is dropped.
      const restoredGoals = new Set(b.goals.map((g) => g.id))
      const questionGoals = b.openQuestionGoals.filter((l) => restoredGoals.has(l.goalId))
      if (questionGoals.length) await tx.insert(openQuestionGoals).values(questionGoals)
      const questionPeople = b.openQuestionPeople.filter((l) => restoredPeople.has(l.personId))
      if (questionPeople.length) await tx.insert(openQuestionPeople).values(questionPeople)
      // Checked like any write: a result whose details do not fit its test
      // (a hand-edited backup) fails the import rather than landing.
      if (b.personalityResults.length) {
        await tx.insert(personalityResults).values(
          b.personalityResults.map((r) => {
            const parsed = parsePersonalityResult(r)
            if (!parsed.ok) throw new AppError('BAD_REQUEST', `Personality result ${r.id}: ${parsed.error}`)
            return { ...r, details: parsed.result.details, userId }
          }),
        )
      }
      // Captures, after the questions they may point at. A question the backup
      // does not hold is dropped from the capture, which keeps its words.
      if (b.captures.length) {
        const restoredQuestions = new Set(b.openQuestions.map((q) => q.id))
        const audioOf = new Map(b.captureFiles.map((f) => [f.captureId, f.data] as const))
        const rows: (typeof captures.$inferInsert)[] = []
        for (const c of b.captures) {
          const { audio, ...rest } = c
          let fileId: string | null = keptCaptureFileOf.get(c.id) ?? null
          const base64 = audioOf.get(c.id)
          if (!fileId && base64 && audio) {
            const file = await saveFile(
              userId,
              {
                fileName: audio.fileName,
                mimeType: audio.mimeType,
                bytes: Buffer.from(base64.replace(/^data:[^;]+;base64,/, ''), 'base64'),
              },
              tx,
            )
            written.push(file.id)
            fileId = file.id
          }
          rows.push({
            ...rest,
            // A backup from before server transcription: the rule 0013 applied.
            transcriptStatus:
              rest.transcriptStatus ?? (rest.kind === 'text' ? 'none' : rest.text === null ? 'pending' : 'done'),
            transcriptSource: rest.transcriptSource ?? (rest.kind === 'voice' && rest.text !== null ? 'phone' : null),
            userId,
            fileId,
            questionId: c.questionId && restoredQuestions.has(c.questionId) ? c.questionId : null,
          })
        }
        await tx.insert(captures).values(rows)
      }
      if (b.captureTerms.length) {
        await tx.insert(captureTerms).values(b.captureTerms.map((t) => ({ ...t, userId })))
      }
      // The Life tab. A link to a goal, chapter or view the backup lacks is dropped.
      if (b.user.birthDate !== undefined || b.user.lifeExpectancyYears !== undefined) {
        await tx
          .update(users)
          .set({
            ...(b.user.birthDate !== undefined ? { birthDate: b.user.birthDate } : {}),
            ...(b.user.lifeExpectancyYears !== undefined ? { lifeExpectancyYears: b.user.lifeExpectancyYears } : {}),
            updatedAt: new Date(),
          })
          .where(eq(users.id, userId))
      }
      if (b.lifeChapters.length) await tx.insert(lifeChapters).values(b.lifeChapters.map((c) => ({ ...c, userId })))
      if (b.lifeViews.length) await tx.insert(lifeViews).values(b.lifeViews.map((v) => ({ ...v, userId })))
      const restoredChapters = new Set(b.lifeChapters.map((c) => c.id))
      const restoredViews = new Set(b.lifeViews.map((v) => v.id))
      const restoredGoalIds = new Set(b.goals.map((g) => g.id))
      const chapterGoals = b.lifeChapterGoals.filter(
        (l) => restoredChapters.has(l.chapterId) && restoredGoalIds.has(l.goalId),
      )
      if (chapterGoals.length) await tx.insert(lifeChapterGoals).values(chapterGoals)
      const viewChapters = b.lifeViewChapters.filter(
        (l) => restoredViews.has(l.viewId) && restoredChapters.has(l.chapterId),
      )
      if (viewChapters.length) await tx.insert(lifeViewChapters).values(viewChapters)
    })
  } catch (err) {
    await discardFiles(written)
    throw err
  }
  await removeObjectsOf(replaced)
  // The goals and tasks were replaced: TickTick is brought in line with them.
  requestSync(userId)

  // `fileFailures` is always empty: a blob that cannot be stored fails the
  // whole import, which then leaves the user's data as it was. It stays in the
  // response because the import UI reads the key.
  const fileFailures: string[] = []

  return {
    success: true,
    counts: {
      values: b.values.length,
      goals: b.goals.length,
      tasks: b.tasks.length,
      connections: b.connections.length,
      goalValues: b.goalValues.length,
      trackingItems: b.trackingItems.length,
      weeklySync: b.weeklySync.length,
      weeklySyncItems: b.weeklySyncItems.length,
      syncTemplates: b.syncTemplates.length,
      syncTemplateItems: b.syncTemplateItems.length,
      attachments: b.attachments.length,
      files: b.files.length,
      people: b.people.length,
      userSelf: b.userSelf ? 1 : 0,
      taskReferents: b.taskReferents.length,
      personGroups: b.personGroups.length,
      peopleToGroups: b.peopleToGroups.length,
      tasksToGroups: b.tasksToGroups.length,
      selfListItems: b.selfListItems.length,
      importantDates: b.importantDates.length,
      journalEntries: b.journalEntries.length,
      openQuestions: b.openQuestions.length,
      personalityResults: b.personalityResults.length,
      syncItemBlocks: b.syncItemBlocks.length,
      healthDays: b.healthDays.length,
      captures: b.captures.length,
      // NOTE: nextBids, bucketListItems and bucketListItemPeople are imported
      // but deliberately absent from `counts` — that's the shipped shape and
      // the UI renders whatever keys it finds. Adding them is a UI change.
    },
    fileFailures,
  }
}
