import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { readJson, withApiKey } from '~/server/api/v1'
import * as people from '~/server/services/people'

// The people the user tracks, as the phone needs them: id, name, nickname and
// emoji (a glyph, or null: an uploaded photo is not sent, since its URL needs
// a browser session), and the Contacts card each one syncs with (`contactId`,
// null when none). Archived people are left out.
//
// POST adds someone, as the phone does for a card in Contacts that is nobody
// in Anansi yet: they start in To process.
const view = (p: {
  id: string
  name: string
  nickname: string | null
  emoji: string | null
  contactLink: { contactId: string } | null
}) => ({
  id: p.id,
  name: p.name,
  nickname: p.nickname,
  emoji: p.emoji?.startsWith('/') ? null : p.emoji,
  contactId: p.contactLink?.contactId ?? null,
})

const newPerson = z.object({
  name: z.string().trim().min(1).max(200),
  nickname: z.string().max(100).nullable().optional(),
})

export const Route = createFileRoute('/api/v1/people')({
  server: {
    handlers: {
      GET: ({ request }) =>
        withApiKey(request, async ({ userId }) =>
          (await people.list(userId)).map(view).sort((a, b) => a.name.localeCompare(b.name)),
        ),
      POST: ({ request }) =>
        withApiKey(request, async ({ userId }) => {
          const body = await readJson(request, newPerson)
          return view(await people.create(userId, { ...body, category: 'to_process', boardOrder: 0, groupIds: [] }))
        }),
    },
  },
})
