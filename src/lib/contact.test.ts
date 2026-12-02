import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addressLine,
  contactChanges,
  contactDetails,
  isBirthdayLabel,
  labelName,
  mergeContact,
  normalizeContact,
  phoneKey,
} from './contact.ts'

const card = (over: object = {}) => normalizeContact({ phones: [], emails: [], addresses: [], ...over })

test('the one form: trimmed, empties dropped, every key there', () => {
  assert.deepEqual(
    normalizeContact({ nickname: '  ', phones: [{ label: ' mobile ', value: ' +1 555 ' }, { value: '  ' }] }),
    {
      nickname: null,
      phones: [{ label: 'mobile', value: '+1 555' }],
      emails: [],
      addresses: [],
      organization: null,
      jobTitle: null,
      birthday: null,
    },
  )
  assert.equal(contactDetails({ nickname: 'Bo' }), null)
  assert.deepEqual(contactDetails({ organization: 'Acme' })?.organization, 'Acme')
})

test('a phone number is its digits', () => {
  assert.equal(phoneKey('+598 99-123 (456)'), '+59899123456')
  assert.deepEqual(
    contactChanges({ phones: [{ value: '099 123' }] }, { phones: [{ value: '099123', label: 'home' }] }),
    [],
  )
  assert.deepEqual(contactChanges({ emails: [{ value: 'A@x.io' }] }, { emails: [{ value: 'a@x.io' }] }), [])
  assert.deepEqual(contactChanges({ nickname: 'Bo' }, { nickname: 'Bea' }), ['nickname'])
})

test('a first sync joins the lists and fills what Anansi lacks', () => {
  const merged = mergeContact(
    null,
    card({ nickname: 'Bo', phones: [{ value: '111' }], organization: null }),
    card({ nickname: 'Bea', phones: [{ value: '1 1 1' }, { value: '222' }], organization: 'Acme', jobTitle: 'Chef' }),
  )
  assert.equal(merged.nickname, 'Bo')
  assert.deepEqual(
    merged.phones.map((p) => p.value),
    ['111', '222'],
  )
  assert.equal(merged.organization, 'Acme')
  assert.equal(merged.jobTitle, 'Chef')
})

test('later syncs: the side that changed wins, Anansi on a tie', () => {
  const base = card({ nickname: 'Bo', emails: [{ value: 'bo@x.io' }], birthday: { month: 3, day: 4 } })
  // Changed on the phone only.
  const phone = { ...base, emails: [{ value: 'bea@x.io' }] }
  assert.deepEqual(mergeContact(base, base, phone).emails, [{ label: null, value: 'bea@x.io' }])
  // Changed in Anansi only: the phone gets it.
  const anansi = { ...base, nickname: 'Bee' }
  assert.equal(mergeContact(base, anansi, base).nickname, 'Bee')
  // Both changed: Anansi's.
  assert.equal(mergeContact(base, anansi, { ...base, nickname: 'Beatrix' }).nickname, 'Bee')
  // Removed on the phone.
  assert.equal(mergeContact(base, base, { ...base, birthday: null }).birthday, null)
  // Nothing changed: nothing changes.
  assert.deepEqual(mergeContact(base, base, base), base)
})

test('words for people', () => {
  assert.equal(labelName('_$!<Mobile>!$_'), 'mobile')
  assert.equal(labelName('Casa'), 'casa')
  assert.equal(labelName(null), '')
  assert.equal(
    addressLine({ street: 'Calle Uno 123\nApto 2', city: 'Montevideo', postalCode: '11300', country: 'Uruguay' }),
    'Calle Uno 123, Apto 2, 11300 Montevideo, Uruguay',
  )
  assert.ok(isBirthdayLabel('Birthday'))
  assert.ok(isBirthdayLabel(' cumpleaños '))
  assert.ok(!isBirthdayLabel('Anniversary'))
})
