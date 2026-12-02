// One-off: take the metadata the diary importers wrote into the text of the
// journal (Day One's `**Metadata**` list and date lines, Obsidian's
// `Created at`, Apple Journal's captions after each picture, the `Personas:`
// line) and store it where it belongs: `journal_entries.meta`,
// `attachments.meta` and tagged `journal_mentions`. The text keeps only what
// was written. The rules are `liftImportedMeta` in src/lib/journal-meta.ts.
//
// Safe to run again: a day already lifted has nothing left to lift and is
// skipped. A day that already has meta keeps it (the lifted values only fill
// what is missing).
//
//   env -u DATABASE_URL npx tsx scripts/lift-journal-meta.ts            # dry run: what would change
//   env -u DATABASE_URL npx tsx scripts/lift-journal-meta.ts --apply    # write it
//   ... --show 2023-04-14                                               # print one day before and after
import { and, asc, eq, inArray } from 'drizzle-orm'
import { db } from '../src/lib/data'
import { attachments, journalEntries, journalMentions } from '../src/lib/data/schema'
import { compactMeta, liftImportedMeta, type AttachmentMeta, type JournalMeta } from '../src/lib/journal-meta'
import { mentionedIds } from '../src/lib/mentions'

const apply = process.argv.includes('--apply')
const show = new Set(process.argv.flatMap((a, i, all) => (all[i - 1] === '--show' ? [a] : [])))

const kindOf = (fileType: string) =>
  fileType === 'image' || fileType === 'video' || fileType === 'audio' ? fileType : 'other'

async function main() {
  const entries = await db.select().from(journalEntries).orderBy(asc(journalEntries.day))
  let days = 0
  let files = 0
  let tags = 0
  for (const e of entries) {
    const lifted = liftImportedMeta(e.content)
    if (lifted.content === e.content && !lifted.meta && lifted.people.length === 0) continue
    days++

    // A marker counts the day's files of its kind in the order they were
    // added, exactly as the screen draws it (MarkdownText).
    const rows = await db
      .select()
      .from(attachments)
      .where(and(eq(attachments.parentType, 'journal_entry'), eq(attachments.parentId, e.id)))
      .orderBy(asc(attachments.createdAt))
    const fileMeta = lifted.files.flatMap((f) => {
      const row = rows.filter((r) => kindOf(r.fileType) === f.kind)[f.n - 1]
      if (!row) return []
      return [{ id: row.id, meta: compactMeta({ ...f.meta, ...(row.meta ?? {}) }) as AttachmentMeta }]
    })
    // The listed people still named in the text are linked by their name;
    // the others become tagged, so the day stays theirs.
    const named = new Set(mentionedIds([lifted.content, ...e.highlights].join('\n')))
    const tagged = lifted.people.filter((id) => !named.has(id))
    const meta = compactMeta<JournalMeta>({ ...(lifted.meta ?? {}), ...(e.meta ?? {}) })

    files += fileMeta.length
    tags += tagged.length
    if (show.has(e.day) || (!apply && days <= 3)) {
      console.log(`\n===== ${e.day}\n--- before\n${e.content}\n--- after\n${lifted.content}`)
      console.log('meta', JSON.stringify(meta), '\ntagged', tagged, '\nfiles', JSON.stringify(fileMeta))
    }
    if (!apply) continue

    await db.transaction(async (tx) => {
      await tx
        .update(journalEntries)
        .set({ content: lifted.content, meta, updatedAt: e.updatedAt })
        .where(eq(journalEntries.id, e.id))
      for (const f of fileMeta) await tx.update(attachments).set({ meta: f.meta }).where(eq(attachments.id, f.id))
      // Untagged rows for people no longer named would vanish on the next
      // write anyway; turn the listed ones into tags now.
      if (tagged.length) {
        await tx
          .update(journalMentions)
          .set({ tagged: true })
          .where(and(eq(journalMentions.entryId, e.id), inArray(journalMentions.personId, tagged)))
        await tx
          .insert(journalMentions)
          .values(tagged.map((personId) => ({ entryId: e.id, personId, tagged: true })))
          .onConflictDoNothing()
      }
    })
  }
  console.log(
    `\n${apply ? 'Lifted' : 'Would lift'}: ${days} of ${entries.length} days, ${files} files' captions, ${tags} tagged people.`,
  )
  process.exit(0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
