import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  compactMeta,
  fileMetaLine,
  journalMetaSchema,
  liftImportedMeta,
  mapUrl,
  shortPlace,
  weatherLabel,
} from './journal-meta.ts'

const P1 = 'abc123def456ghi789jkl012'
const P2 = 'zzz999yyy888xxx777www666'

test('a Day One day: the date line, the place and the list come out, the title stays', () => {
  const text = [
    '# A quiet morning',
    '## Tuesday, 29 November 2022 at 8:35 PM',
    'Lugar: Calle Uno 123, Montevideo, Montevideo, Uruguay',
    'Coordenadas: -34.85, -56.19',
    '',
    '- Woke up early.',
    '',
    '---',
    '**Metadata**',
    '- dayone_uuid: ED941F9E',
    "- Creation Date: ('2022-11-29T20:35:15-03:00', 'America/Montevideo')",
    '- location name: Calle Uno 123, Montevideo, Montevideo, Uruguay',
    '- location: [\\-34.85,-56.19]',
    '- GPS: https://www.google.com/maps/search/?api=1&query=-34.85,-56.19',
    '- Weather: Mostly Clear, 15.279999732971191°C, 10.600000381469727 kph wind',
    '- Steps: 1415',
    '',
    `Personas: @[Ana](person:${P1}), @[Bea](person:${P2})`,
  ].join('\n')
  const r = liftImportedMeta(text)
  assert.equal(r.content, '# A quiet morning\n\n- Woke up early.')
  assert.deepEqual(r.meta, {
    time: '20:35',
    timeZone: 'America/Montevideo',
    source: { app: 'day_one', id: 'ED941F9E' },
    place: { name: 'Calle Uno 123, Montevideo, Montevideo, Uruguay', lat: -34.85, lng: -56.19 },
    weather: { condition: 'Mostly Clear', tempC: 15.3, windKph: 10.6 },
    steps: 1415,
  })
  assert.deepEqual(r.people, [P1, P2])
  assert.ok(journalMetaSchema.safeParse(r.meta).success)
})

test('an Obsidian day: the time, and the template headings left empty', () => {
  const text = [
    'Created at 22:04',
    '',
    '###### Highlights',
    '* A good day',
    '',
    '---',
    '###### Goals I moved',
    '',
    '---',
    '###### Feelings',
    '',
    '---',
    '',
    `Personas: @[Ana](person:${P1})`,
  ].join('\n')
  const r = liftImportedMeta(text)
  assert.equal(r.content, '###### Highlights\n* A good day')
  assert.deepEqual(r.meta, { time: '22:04', source: { app: 'obsidian' } })
  assert.deepEqual(r.people, [P1])
})

test('an Apple Journal day: captions become the files’ own, the markers stay', () => {
  const text = [
    '# Evening walk',
    '## martes, 24 de setiembre de 2024 (Apple Journal)',
    '[foto 1] · Lugar: Montevideo, Montevideo · Tomada: 2024-09-23 08:22',
    '[foto 2] · Escuchando: Tumba · Thomy DJ · Tumba (Spotify)',
    '[foto 3] · Actividad: Outdoor Walk · startTime: 2024-09-24 19:31 · endTime: 2024-09-24 20:04 · duration: 1954.7 · distance: 2.91KM · calories: 171CAL · Recorrido: [archivo 1]',
    '[audio 1] · Transcripción: . · Grabado: 2024-12-04 20:20',
    '',
    'off to therapy',
  ].join('\n')
  const r = liftImportedMeta(text)
  assert.equal(r.content, '# Evening walk\n[foto 1]\n[foto 2]\n[foto 3]\n[audio 1]\n\noff to therapy')
  assert.deepEqual(r.meta, { source: { app: 'apple_journal' } })
  assert.deepEqual(r.files, [
    { kind: 'image', n: 1, meta: { takenAt: '2024-09-23T08:22', place: { name: 'Montevideo, Montevideo' } } },
    { kind: 'image', n: 2, meta: { caption: '♪ Tumba · Thomy DJ' } },
    {
      kind: 'image',
      n: 3,
      meta: { caption: 'Outdoor Walk · 2.9 km · 33 min · 171 kcal', takenAt: '2024-09-24T19:31' },
    },
    { kind: 'audio', n: 1, meta: { takenAt: '2024-12-04T20:20' } },
  ])
})

test('a day that joined two imported entries: each head goes, the first one wins', () => {
  const text = [
    '# Morning',
    '## Monday, 28 November 2022 at 9:08 AM',
    '',
    'one',
    '',
    '---',
    '',
    '# Night',
    '## Monday, 28 November 2022 at 11:08 PM',
    'Lugar: Somewhere 1, City, City, Country',
    '',
    'two',
  ].join('\n')
  const r = liftImportedMeta(text)
  assert.equal(r.content, '# Morning\n\none\n\n---\n\n# Night\n\ntwo')
  assert.deepEqual(r.meta, {
    time: '09:08',
    source: { app: 'day_one' },
    place: { name: 'Somewhere 1, City, City, Country' },
  })
})

test('words that only look like metadata are the user’s and stay', () => {
  for (const text of [
    'Today I wrote about Lugar: the place I grew up.\nLugar: home',
    'Created at noon, this one',
    '# Title\n\nSome text\n\nPersonas: everyone I met',
    'The list:\n- Weather: nice\n- Steps: many',
  ]) {
    const r = liftImportedMeta(text)
    assert.equal(r.content, text)
    assert.equal(r.meta, null)
    assert.deepEqual(r.people, [])
  }
})

test('showing it', () => {
  assert.equal(shortPlace('Calle Uno 123, Montevideo, Montevideo, Uruguay'), 'Calle Uno 123, Montevideo')
  assert.equal(shortPlace('Montevideo, Montevideo'), 'Montevideo')
  assert.equal(shortPlace('Rio de Janeiro, RJ'), 'Rio de Janeiro, RJ')
  assert.equal(weatherLabel({ condition: 'Clear', tempC: 15.6 }), 'Clear, 16 °C')
  assert.equal(compactMeta({}), null)
  assert.deepEqual(compactMeta({ time: '10:00', place: undefined }), { time: '10:00' })
})

test('a file’s line', () => {
  assert.equal(fileMetaLine(null), '')
  assert.equal(
    fileMetaLine(
      { takenAt: '2024-11-07T19:38', place: { name: 'Montevideo, Montevideo' } },
      '2024-11-09',
      () => '7 Nov',
    ),
    '7 Nov, 19:38 · Montevideo',
  )
  assert.equal(fileMetaLine({ caption: '♪ Tumba', takenAt: '2024-11-09T08:00' }, '2024-11-09'), '♪ Tumba · 08:00')
  assert.equal(mapUrl({ name: 'x' }), null)
  assert.match(mapUrl({ name: 'x', lat: -34.9, lng: -56.2 })!, /mlat=-34.9&mlon=-56.2/)
})
