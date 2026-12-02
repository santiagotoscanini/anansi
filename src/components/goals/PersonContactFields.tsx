import { Link2, Plus, X } from 'lucide-react'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import { labelName, type ContactDetails, type ContactLink, type LabeledValue, type PostalAddress } from '~/lib/contact'
import { useUnlinkPersonContact } from '~/lib/mutations/people'

// A person's contact card in PersonModal: phones, emails, addresses, company
// and job title, edited in place and saved with the rest of the person. When
// the person syncs with a card in the iPhone's Contacts (linked on the phone),
// a line says so and offers to stop.

const input =
  'w-full min-w-0 rounded-lg border border-[var(--hairline)] bg-[var(--vellum)] px-3 py-1.5 text-sm text-[var(--ink)] outline-hidden transition-all placeholder:text-[var(--ink-4)] focus:border-[var(--hairline-2)]'
const labelInput = `${input} w-24 shrink-0 text-xs text-[var(--ink-2)]`
const sub = 'mb-1 block text-[10px] tracking-wider text-[var(--ink-4)] uppercase'
const addButton = 'inline-flex items-center gap-1 text-xs text-[var(--ink-3)] transition-colors hover:text-[var(--ink)]'
const removeButton =
  'shrink-0 rounded-md p-1 text-[var(--ink-4)] transition-colors hover:bg-[var(--vellum)] hover:text-[var(--rust)]'

export const emptyContact = (): ContactDetails => ({
  phones: [],
  emails: [],
  addresses: [],
  organization: null,
  jobTitle: null,
})

/** The card as the form edits it: every list there, labels in words. */
export function editableContact(c: ContactDetails | null | undefined): ContactDetails {
  const words = (l: LabeledValue) => ({ ...l, label: labelName(l.label) || null })
  return {
    phones: (c?.phones ?? []).map(words),
    emails: (c?.emails ?? []).map(words),
    addresses: (c?.addresses ?? []).map((a) => ({ ...a, label: labelName(a.label) || null })),
    organization: c?.organization ?? null,
    jobTitle: c?.jobTitle ?? null,
  }
}

function LabeledList({
  title,
  items,
  type,
  placeholder,
  addLabel,
  suggestions,
  onChange,
}: {
  title: string
  items: LabeledValue[]
  type: 'tel' | 'email'
  placeholder: string
  addLabel: string
  suggestions: string
  onChange: (items: LabeledValue[]) => void
}) {
  const { t } = useTranslation()
  const set = (i: number, patch: Partial<LabeledValue>) =>
    onChange(items.map((item, j) => (j === i ? { ...item, ...patch } : item)))
  return (
    <div>
      <span className={sub}>{title}</span>
      <div className="space-y-1.5">
        {items.map((item, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <input
              value={item.label ?? ''}
              onChange={(e) => set(i, { label: e.target.value || null })}
              placeholder={t('personModal.contactLabel')}
              list={suggestions}
              className={labelInput}
              aria-label={t('personModal.contactLabel')}
            />
            <input
              type={type}
              value={item.value}
              onChange={(e) => set(i, { value: e.target.value })}
              placeholder={placeholder}
              className={input}
            />
            <button
              type="button"
              onClick={() => onChange(items.filter((_, j) => j !== i))}
              className={removeButton}
              aria-label={t('common.delete')}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
        <button type="button" onClick={() => onChange([...items, { label: null, value: '' }])} className={addButton}>
          <Plus className="h-3 w-3" />
          {addLabel}
        </button>
      </div>
    </div>
  )
}

function Addresses({ items, onChange }: { items: PostalAddress[]; onChange: (items: PostalAddress[]) => void }) {
  const { t } = useTranslation()
  const set = (i: number, patch: Partial<PostalAddress>) =>
    onChange(items.map((item, j) => (j === i ? { ...item, ...patch } : item)))
  const field = (i: number, key: keyof PostalAddress, placeholder: string, className = '') => (
    <input
      value={items[i]?.[key] ?? ''}
      onChange={(e) => set(i, { [key]: e.target.value || null })}
      placeholder={placeholder}
      aria-label={placeholder}
      className={`${input} ${className}`}
    />
  )
  return (
    <div>
      <span className={sub}>{t('personModal.addresses')}</span>
      <div className="space-y-3">
        {items.map((_, i) => (
          <div key={i} className="flex items-start gap-1.5">
            <input
              value={items[i]?.label ?? ''}
              onChange={(e) => set(i, { label: e.target.value || null })}
              placeholder={t('personModal.contactLabel')}
              list="contact-address-labels"
              className={labelInput}
              aria-label={t('personModal.contactLabel')}
            />
            <div className="grid min-w-0 flex-1 grid-cols-2 gap-1.5">
              {field(i, 'street', t('personModal.street'), 'col-span-2')}
              {field(i, 'city', t('personModal.city'))}
              {field(i, 'postalCode', t('personModal.postalCode'))}
              {field(i, 'state', t('personModal.state'))}
              {field(i, 'country', t('personModal.country'))}
            </div>
            <button
              type="button"
              onClick={() => onChange(items.filter((_, j) => j !== i))}
              className={removeButton}
              aria-label={t('common.delete')}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
        <button type="button" onClick={() => onChange([...items, { label: null }])} className={addButton}>
          <Plus className="h-3 w-3" />
          {t('personModal.addAddress')}
        </button>
      </div>
    </div>
  )
}

export default function PersonContactFields({
  personId,
  value,
  link,
  onChange,
}: {
  personId: string | undefined
  value: ContactDetails
  link: ContactLink | null | undefined
  onChange: (value: ContactDetails) => void
}) {
  const { t, i18n } = useTranslation()
  const unlink = useUnlinkPersonContact()
  const patch = (p: Partial<ContactDetails>) => onChange({ ...value, ...p })

  return (
    <div className="space-y-4">
      <datalist id="contact-phone-labels">
        {['mobile', 'iPhone', 'home', 'work', 'main', 'other'].map((l) => (
          <option key={l} value={l} />
        ))}
      </datalist>
      <datalist id="contact-email-labels">
        {['home', 'work', 'school', 'iCloud', 'other'].map((l) => (
          <option key={l} value={l} />
        ))}
      </datalist>
      <datalist id="contact-address-labels">
        {['home', 'work', 'other'].map((l) => (
          <option key={l} value={l} />
        ))}
      </datalist>

      {link ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--ink-3)]">
          <Link2 className="h-3.5 w-3.5 text-[var(--moss)]" />
          <span>
            {t('personModal.contactLinked', {
              when: new Date(link.syncedAt).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }),
            })}
          </span>
          <button
            type="button"
            disabled={unlink.isPending || !personId}
            onClick={async () => {
              if (!personId || !confirm(t('personModal.unlinkContactConfirm'))) return
              try {
                await unlink.mutateAsync(personId)
              } catch {
                toast.error(t('personModal.updateFailed'))
              }
            }}
            className="underline-offset-2 hover:text-[var(--ink)] hover:underline disabled:opacity-50"
          >
            {t('personModal.unlinkContact')}
          </button>
        </div>
      ) : (
        <p className="text-xs text-[var(--ink-4)]">{t('personModal.contactNotLinked')}</p>
      )}

      <LabeledList
        title={t('personModal.phones')}
        items={value.phones}
        type="tel"
        placeholder="+598 99 123 456"
        addLabel={t('personModal.addPhone')}
        suggestions="contact-phone-labels"
        onChange={(phones) => patch({ phones })}
      />
      <LabeledList
        title={t('personModal.emails')}
        items={value.emails}
        type="email"
        placeholder="name@example.com"
        addLabel={t('personModal.addEmail')}
        suggestions="contact-email-labels"
        onChange={(emails) => patch({ emails })}
      />
      <Addresses items={value.addresses} onChange={(addresses) => patch({ addresses })} />

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="block">
          <span className={sub}>{t('personModal.organization')}</span>
          <input
            value={value.organization ?? ''}
            onChange={(e) => patch({ organization: e.target.value || null })}
            className={input}
          />
        </label>
        <label className="block">
          <span className={sub}>{t('personModal.jobTitle')}</span>
          <input
            value={value.jobTitle ?? ''}
            onChange={(e) => patch({ jobTitle: e.target.value || null })}
            className={input}
          />
        </label>
      </div>
      <p className="text-xs text-[var(--ink-4)]">{t('personModal.birthdayIsADate')}</p>
    </div>
  )
}
