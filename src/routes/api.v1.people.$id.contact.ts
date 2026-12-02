import { createFileRoute } from '@tanstack/react-router'
import { contactSyncInputSchema } from '~/lib/contact'
import { readJson, withApiKey } from '~/server/api/v1'
import * as people from '~/server/services/people'

// One person's card in the phone's Contacts. POST is a sync: the body is the
// card as it is now (`{ contactId, fields }`), the answer the merged card the
// phone writes back (`{ fields, syncedAt }`); the first one links the card.
// DELETE unlinks it, deleting nothing on either side.
export const Route = createFileRoute('/api/v1/people/$id/contact')({
  server: {
    handlers: {
      POST: ({ request, params }) =>
        withApiKey(request, async ({ userId }) =>
          people.syncContact(userId, params.id, await readJson(request, contactSyncInputSchema)),
        ),
      DELETE: ({ request, params }) => withApiKey(request, ({ userId }) => people.unlinkContact(userId, params.id)),
    },
  },
})
