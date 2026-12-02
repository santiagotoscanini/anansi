// A person's contact card: what Anansi keeps about how to reach someone, and
// how it stays in step with the card in the iPhone's Contacts.
//
// The details live on `people`: `nickname` (a column of its own, since
// mentions answer to it too) and `contact` (phones, emails, addresses,
// company, job title). The birthday is the person's important date labelled
// "Birthday", so Pulse sees it like any other date.
//
// Linking a person to a card happens on the phone, which alone can read
// Contacts. From then on every sync is a three-way merge (`mergeContact`)
// between what Anansi has, what the card has, and what the two last agreed on
// (`people.contact_link.snapshot`): a field changed on one side takes that
// side, a field changed on both keeps Anansi's. Pure; the phone only sends the
// card and writes back what the server answers.
import { z } from 'zod'

const text = (max: number) => z.string().trim().max(max)

export const labeledValueSchema = z.object({
  /** "mobile", "home", "work", or the user's own word. */
  label: text(60).nullable().optional(),
  value: text(320).min(1),
})

export const postalAddressSchema = z.object({
  label: text(60).nullable().optional(),
  street: text(400).nullable().optional(),
  city: text(120).nullable().optional(),
  state: text(120).nullable().optional(),
  postalCode: text(40).nullable().optional(),
  country: text(120).nullable().optional(),
})

export const birthdaySchema = z.object({
  month: z.number().int().min(1).max(12),
  day: z.number().int().min(1).max(31),
  year: z.number().int().min(1800).max(3000).nullable().optional(),
})

/** What `people.contact` holds. */
export const contactDetailsSchema = z.object({
  phones: z.array(labeledValueSchema).max(30).default([]),
  emails: z.array(labeledValueSchema).max(30).default([]),
  addresses: z.array(postalAddressSchema).max(10).default([]),
  organization: text(200).nullable().optional(),
  jobTitle: text(200).nullable().optional(),
})

/** Everything that syncs with a card: the details, the nickname, the birthday. */
export const contactFieldsSchema = contactDetailsSchema.extend({
  nickname: text(100).nullable().optional(),
  birthday: birthdaySchema.nullable().optional(),
})

export type LabeledValue = z.infer<typeof labeledValueSchema>
export type PostalAddress = z.infer<typeof postalAddressSchema>
export type Birthday = z.infer<typeof birthdaySchema>
export type ContactDetails = z.infer<typeof contactDetailsSchema>
export type ContactFields = z.infer<typeof contactFieldsSchema>
/** A card as it may come in: lists left out are empty. */
export type ContactInput = z.input<typeof contactFieldsSchema>

/** The link to one card in the phone's Contacts, and the last state both agreed on. */
export const contactLinkSchema = z.object({
  /** The card's identifier on the phone (`CNContact.identifier`). */
  contactId: z.string().min(1).max(200),
  snapshot: contactFieldsSchema,
  syncedAt: z.string(),
})
export type ContactLink = z.infer<typeof contactLinkSchema>

const blank = (s: string | null | undefined) => {
  const t = s?.trim()
  return t === undefined || t === '' ? null : t
}

const labeled = (list: readonly LabeledValue[] | undefined): LabeledValue[] =>
  (list ?? []).flatMap((v) => {
    const value = v.value.trim()
    return value ? [{ label: blank(v.label), value }] : []
  })

const ADDRESS_PARTS = ['street', 'city', 'state', 'postalCode', 'country'] as const

const addresses = (list: readonly PostalAddress[] | undefined): PostalAddress[] =>
  (list ?? []).flatMap((a) => {
    const out: PostalAddress = { label: blank(a.label) }
    for (const k of ADDRESS_PARTS) out[k] = blank(a[k])
    return ADDRESS_PARTS.some((k) => out[k]) ? [out] : []
  })

/** One canonical form: trimmed, empties dropped, every key present. */
export function normalizeContact(f: ContactInput | null | undefined): Required<ContactFields> {
  const b = f?.birthday
  return {
    nickname: blank(f?.nickname),
    phones: labeled(f?.phones),
    emails: labeled(f?.emails),
    addresses: addresses(f?.addresses),
    organization: blank(f?.organization),
    jobTitle: blank(f?.jobTitle),
    birthday: b ? { month: b.month, day: b.day, year: b.year ?? null } : null,
  }
}

/** Only the details, as `people.contact` keeps them; null when there are none. */
export function contactDetails(f: ContactInput): ContactDetails | null {
  const n = normalizeContact(f)
  const d: ContactDetails = {
    phones: n.phones,
    emails: n.emails,
    addresses: n.addresses,
    organization: n.organization,
    jobTitle: n.jobTitle,
  }
  return d.phones.length || d.emails.length || d.addresses.length || d.organization || d.jobTitle ? d : null
}

export const CONTACT_KEYS = [
  'nickname',
  'phones',
  'emails',
  'addresses',
  'organization',
  'jobTitle',
  'birthday',
] as const satisfies readonly (keyof ContactFields)[]

type Key = (typeof CONTACT_KEYS)[number]

/** A phone number by its digits (and a leading +), so "+598 99 123 456" is "+59899123456". */
export const phoneKey = (v: string) => v.replace(/(?!^\+)[^\d]/g, '')

const sameKey: Record<Key, (a: unknown) => string> = {
  nickname: (a) => JSON.stringify(a),
  organization: (a) => JSON.stringify(a),
  jobTitle: (a) => JSON.stringify(a),
  birthday: (a) => JSON.stringify(a),
  // A label is the card's to name ("_$!<Mobile>!$_" or the user's word), so
  // lists compare by what is in them, in order.
  phones: (a) => JSON.stringify((a as LabeledValue[]).map((v) => phoneKey(v.value))),
  emails: (a) => JSON.stringify((a as LabeledValue[]).map((v) => v.value.toLowerCase())),
  addresses: (a) =>
    JSON.stringify((a as PostalAddress[]).map((x) => ADDRESS_PARTS.map((k) => x[k]?.toLowerCase() ?? ''))),
}

export function sameField(key: Key, a: unknown, b: unknown): boolean {
  return sameKey[key](a) === sameKey[key](b)
}

/** The keys on which two cards differ. */
export function contactChanges(a: ContactInput, b: ContactInput): Key[] {
  const x = normalizeContact(a)
  const y = normalizeContact(b)
  return CONTACT_KEYS.filter((k) => !sameField(k, x[k], y[k]))
}

/** Both lists, Anansi's first, each entry once. */
function union<T>(key: Key, a: T[], b: T[]): T[] {
  const out = [...a]
  for (const item of b) if (!out.some((o) => sameField(key, [o], [item]))) out.push(item)
  return out
}

/**
 * The card both sides should hold after a sync.
 *
 *   - `base` null (a first sync, or a link to another card): lists are joined,
 *     Anansi's entries first; any other field is Anansi's when it has one, the
 *     card's otherwise.
 *   - Otherwise, field by field: Anansi changed it since `base`, Anansi's;
 *     else the card's (which is `base` again when neither changed).
 */
export function mergeContact(
  base: ContactInput | null,
  anansi: ContactInput,
  phone: ContactInput,
): Required<ContactFields> {
  const a = normalizeContact(anansi)
  const p = normalizeContact(phone)
  const b = base ? normalizeContact(base) : null
  const out = { ...a }
  const set = <K extends Key>(k: K, v: Required<ContactFields>[K]) => {
    out[k] = v
  }
  for (const k of CONTACT_KEYS) {
    if (b) {
      if (sameField(k, a[k], b[k])) set(k, p[k])
    } else if (k === 'phones' || k === 'emails') {
      set(k, union(k, a[k], p[k]))
    } else if (k === 'addresses') {
      set(k, union(k, a[k], p[k]))
    } else if (a[k] === null) {
      set(k, p[k])
    }
  }
  return out
}

/** The labels the phone sends, in words a person reads. */
export function labelName(label: string | null | undefined): string {
  if (!label) return ''
  const m = /^_\$!<(.+)>!\$_$/.exec(label)
  return (m ? m[1]! : label).toLowerCase()
}

/** "Calle Uno 123, Montevideo, Uruguay": an address on one line. */
export function addressLine(a: PostalAddress): string {
  return [a.street, [a.postalCode, a.city].filter(Boolean).join(' '), a.state, a.country]
    .map((s) => s?.replace(/\n+/g, ', ').trim())
    .filter(Boolean)
    .join(', ')
}

/** Is this important date the person's birthday? */
export const isBirthdayLabel = (label: string) => /^(birthday|cumpleaños|cumpleanos|cumple)$/i.test(label.trim())

/** What the phone sends on a sync: the card's id and the card as it is now. */
export const contactSyncInputSchema = z.object({
  contactId: z.string().min(1).max(200),
  fields: contactFieldsSchema,
})
export type ContactSyncInput = z.infer<typeof contactSyncInputSchema>
