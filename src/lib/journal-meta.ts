// What a journal day carries besides its words: when it was written, where,
// the weather, the steps, the app it came from, and for each file when and
// where it was taken. Pure: the schemas the services check it with, the line
// the screens show, and `liftImportedMeta`, which reads it back out of the text
// of a day imported from Day One, Obsidian or Apple Journal (where the
// importer wrote it as lines of text).
import { z } from 'zod'

// ── The shapes ──────────────────────────────────────────────────────────────

/** A wall-clock time, `HH:MM`, in the day's own zone (no instant: the day is the user's). */
const clockSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'a time, HH:MM')
/** A moment as the device's clock showed it, `YYYY-MM-DDTHH:MM`, no zone. */
const localMomentSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d$/, 'a moment, YYYY-MM-DDTHH:MM')

export const placeSchema = z.object({
  name: z.string().trim().min(1).max(300),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
})

export type Place = z.infer<typeof placeSchema>

export const journalSourceValues = ['day_one', 'apple_journal', 'obsidian'] as const

export const journalMetaSchema = z.object({
  /** When the day was written down, on the clock of the place it was written. */
  time: clockSchema.optional(),
  /** IANA zone of `time`, when known. */
  timeZone: z.string().min(1).max(64).optional(),
  place: placeSchema.optional(),
  weather: z
    .object({
      condition: z.string().trim().min(1).max(100).optional(),
      tempC: z.number().min(-90).max(70).optional(),
      windKph: z.number().min(0).max(500).optional(),
    })
    .optional(),
  steps: z.number().int().min(0).max(500_000).optional(),
  /** The app the day was imported from, and its id there. */
  source: z
    .object({
      app: z.enum(journalSourceValues),
      id: z.string().max(200).optional(),
    })
    .optional(),
})
export type JournalMeta = z.infer<typeof journalMetaSchema>

export const attachmentMetaSchema = z.object({
  /** When the picture was taken or the recording made, on the device's clock. */
  takenAt: localMomentSchema.optional(),
  place: placeSchema.optional(),
  /** One line about it: the song that was playing, the walk it belongs to. */
  caption: z.string().trim().min(1).max(500).optional(),
})
export type AttachmentMeta = z.infer<typeof attachmentMetaSchema>

/** Null for a meta with nothing in it, so a row never stores `{}`. */
export function compactMeta<T extends object>(meta: T | null | undefined): T | null {
  if (!meta) return null
  const kept = Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== undefined && v !== null))
  return Object.keys(kept).length ? (kept as T) : null
}

// ── Showing it ──────────────────────────────────────────────────────────────

const SOURCE_NAMES: Record<(typeof journalSourceValues)[number], string> = {
  day_one: 'Day One',
  apple_journal: 'Apple Journal',
  obsidian: 'Obsidian',
}

export function sourceName(app: (typeof journalSourceValues)[number]): string {
  return SOURCE_NAMES[app]
}

/** A place's name without the country when it only repeats the last part. */
export function shortPlace(name: string): string {
  const parts = name.split(',').map((p) => p.trim())
  // "Francisco Bicudo 3844, Montevideo, Montevideo, Uruguay": the city twice
  // and the country say little in a line that already has the street.
  const deduped = parts.filter((p, i) => i === 0 || p !== parts[i - 1])
  return (deduped.length > 2 ? deduped.slice(0, -1) : deduped).join(', ')
}

export function weatherLabel(w: NonNullable<JournalMeta['weather']>): string {
  const parts: string[] = []
  if (w.condition) parts.push(w.condition)
  if (w.tempC !== undefined) parts.push(`${Math.round(w.tempC)} °C`)
  return parts.join(', ')
}

// ── Reading it back out of imported text ────────────────────────────────────

export type LiftedMeta = {
  /** The text with the metadata lines taken out. */
  content: string
  meta: JournalMeta | null
  /** The people the importer listed under "Personas:", in order. */
  people: string[]
  /** Per media marker (`foto 2` → kind image, n 2): what its caption said. */
  files: { kind: 'image' | 'video' | 'audio' | 'other'; n: number; meta: AttachmentMeta }[]
}

/** `## Tuesday, 29 November 2022 at 8:35 AM` (Day One's date line). */
const DAY_ONE_DATE = /^#{1,3} [A-Z][a-z]+, \d{1,2} [A-Z][a-z]+ \d{4} at (\d{1,2}):(\d{2}) (AM|PM)\s*$/
/** `## miércoles, 4 de diciembre de 2024 (Apple Journal)`. */
const APPLE_DATE = /^#{1,3} [^,\n]+, \d{1,2} de [^\n]+ de \d{4} \(Apple Journal\)\s*$/
const CREATED_AT = /^Created at ([01]?\d|2[0-3]):([0-5]\d)\s*$/
const LUGAR = /^Lugar: (.+?)\s*$/
const COORDS = /^Coordenadas: (-?\d+(?:\.\d+)?), (-?\d+(?:\.\d+)?)\s*$/
const PERSONAS = /^Personas: ((?:@\[[^\]\n]+\]\(person:[a-z0-9]+\)(?:, )?)+)\s*$/
const PERSON_ID = /\(person:([a-z0-9]+)\)/g
const CAPTIONED = /^(\[(foto|video|audio|archivo) (\d{1,4})\]) · (.+)$/

const MARKER_KIND = { foto: 'image', video: 'video', audio: 'audio', archivo: 'other' } as const

/** The caption keys Apple Journal's exporter wrote after a marker. */
const CAPTION_KEYS = new Set([
  'Lugar',
  'Tomada',
  'Grabado',
  'Transcripción',
  'Actividad',
  'Escuchando',
  'Recorrido',
  'startTime',
  'endTime',
  'duration',
  'distance',
  'calories',
  'caloriesBurnt',
  'mindfulnessHeartRate',
  'steps',
  'activityType',
])

function to24h(h: number, m: string, half?: string): string {
  let hour = h % 12
  if (half === 'PM') hour += 12
  if (!half) hour = h
  return `${String(hour).padStart(2, '0')}:${m}`
}

function num(s: string | undefined): number | undefined {
  if (s === undefined) return undefined
  const n = Number(s.replace(/^\\/, ''))
  return Number.isFinite(n) ? n : undefined
}

/** `2024-09-23 08:22` → `2024-09-23T08:22`. */
function localMoment(s: string | undefined): string | undefined {
  const m = s?.trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/)
  return m ? `${m[1]}T${m[2]}` : undefined
}

/** `Mostly Clear, 15.46°C, 11.05 kph wind`. */
function parseWeather(s: string): JournalMeta['weather'] {
  const m = /^(.*?),\s*(-?[\d.]+)°C(?:,\s*([\d.]+) kph wind)?/.exec(s)
  if (!m) return { condition: s.trim() }
  const tempC = num(m[2])
  const windKph = num(m[3])
  return {
    ...(m[1]!.trim() ? { condition: m[1]!.trim() } : {}),
    ...(tempC !== undefined ? { tempC: Math.round(tempC * 10) / 10 } : {}),
    ...(windKph !== undefined ? { windKph: Math.round(windKph * 10) / 10 } : {}),
  }
}

/** Day One's `**Metadata**` list: the last one in `lines`, taken out, with its fields. */
function takeDayOneBlock(lines: string[]): { lines: string[]; fields: Map<string, string> } | null {
  const at = lines.findLastIndex((l) => l.trim() === '**Metadata**')
  if (at < 0) return null
  let start = at
  // The rule above it (and the blank line between, when there is one).
  for (let i = at - 1; i >= 0 && i >= at - 2; i--) {
    if (lines[i]!.trim() === '---') {
      start = i
      break
    }
    if (lines[i]!.trim() !== '') break
  }
  let end = at + 1
  const fields = new Map<string, string>()
  while (end < lines.length) {
    const line = lines[end]!
    const item = /^- ([A-Za-z_ ]+): (.*)$/.exec(line)
    if (item) fields.set(item[1]!, item[2]!)
    else if (line.trim() !== '') break
    else if (fields.size > 0 && !(lines[end + 1] ?? '').startsWith('- ')) break
    end++
  }
  if (fields.size === 0) return null
  return { lines: [...lines.slice(0, start), ...lines.slice(end)], fields }
}

/** Fill what `meta` does not have yet from one Day One list. */
function applyDayOne(meta: JournalMeta, fields: Map<string, string>) {
  const uuid = fields.get('dayone_uuid')
  meta.source ??= { app: 'day_one', ...(uuid ? { id: uuid } : {}) }
  if (meta.source.app === 'day_one' && !meta.source.id && uuid) meta.source.id = uuid
  const created = fields.get('Creation Date')?.match(/\('\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2}):\d{2}[^']*',\s*'([^']+)'\)/)
  if (created && !meta.timeZone) {
    // The list's time is exact to the minute and carries the zone; it wins
    // over the date line's, which says the same in AM/PM.
    meta.time = `${created[1]}:${created[2]}`
    meta.timeZone = created[3]
  }
  const name = fields.get('location name')?.trim()
  const coords = fields.get('location')?.match(/\[\\?(-?[\d.]+),\s*\\?(-?[\d.]+)\]/)
  if (name && !meta.place) meta.place = { name }
  if (meta.place && coords && meta.place.lat === undefined) {
    meta.place.lat = num(coords[1])
    meta.place.lng = num(coords[2])
  }
  const weather = fields.get('Weather')
  if (weather && !meta.weather) meta.weather = parseWeather(weather)
  const steps = num(fields.get('Steps'))
  if (steps !== undefined && meta.steps === undefined) meta.steps = Math.round(steps)
}

/** A captioned marker line: the fields after `[foto 1] · `. */
function parseCaption(rest: string): Map<string, string> {
  const fields = new Map<string, string>()
  let key: string | null = null
  for (const part of rest.split(' · ')) {
    const kv = /^([A-Za-zÁ-úñ]+): ?(.*)$/.exec(part)
    if (kv && CAPTION_KEYS.has(kv[1]!)) {
      key = kv[1]!
      fields.set(key, kv[2]!)
    } else if (key) {
      fields.set(key, `${fields.get(key)} · ${part}`)
    }
  }
  return fields
}

function minutesBetween(a: string | undefined, b: string | undefined): number | undefined {
  const x = a?.match(/(\d{2}):(\d{2})$/)
  const y = b?.match(/(\d{2}):(\d{2})$/)
  if (!x || !y) return undefined
  const d = Number(y[1]) * 60 + Number(y[2]) - (Number(x[1]) * 60 + Number(x[2]))
  return d > 0 ? d : undefined
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()

/** `Song · Artists · Album (Spotify)` → `♪ Song · Artists`, the album kept when it says something new. */
function songCaption(s: string): string {
  const parts = s.replace(/ \(Spotify\)$/, '').split(' · ')
  if (parts.length === 3 && fold(parts[2]!) === fold(parts[0]!)) parts.pop()
  return `♪ ${parts.join(' · ')}`
}

function captionMeta(fields: Map<string, string>): AttachmentMeta {
  const meta: AttachmentMeta = {}
  const takenAt = localMoment(fields.get('Tomada') ?? fields.get('Grabado'))
  if (takenAt) meta.takenAt = takenAt
  const place = fields.get('Lugar')?.trim()
  if (place) meta.place = { name: place }

  const song = fields.get('Escuchando')?.trim()
  const activity = fields.get('Actividad')?.trim()
  const transcript = fields.get('Transcripción')?.trim()
  if (song) {
    meta.caption = songCaption(song)
  } else if (activity) {
    const parts = [activity]
    const distance = fields.get('distance')?.match(/^([\d.]+)\s*KM$/i)
    if (distance) parts.push(`${Number(distance[1]).toFixed(1)} km`)
    const steps = num(fields.get('steps'))
    if (steps !== undefined) parts.push(`${Math.round(steps).toLocaleString('en-US')} steps`)
    const seconds = num(fields.get('duration'))
    const minutes =
      seconds !== undefined ? Math.round(seconds / 60) : minutesBetween(fields.get('startTime'), fields.get('endTime'))
    if (minutes) parts.push(`${minutes} min`)
    const kcal = fields.get('calories')?.match(/^([\d.]+)\s*CAL$/i)
    if (kcal) parts.push(`${Math.round(Number(kcal[1]))} kcal`)
    meta.caption = parts.join(' · ')
    if (!meta.takenAt) {
      const start = localMoment(fields.get('startTime'))
      if (start) meta.takenAt = start
    }
  } else if (transcript && /\p{L}/u.test(transcript)) {
    meta.caption = transcript.slice(0, 500)
  }
  return meta
}

/**
 * The head of one imported entry, from `from`: a title may come first, then the
 * date line, the place and the coordinates in any order, blank lines between.
 * Fills `meta` where it is still empty and answers the lines to drop.
 */
function liftHead(lines: string[], from: number, meta: JournalMeta): number[] {
  const head: number[] = []
  let place: Place | undefined
  let coords: [number | undefined, number | undefined] | undefined
  for (let i = from, seen = 0; i < lines.length && seen < 6; i++) {
    const line = lines[i]!
    if (line.trim() === '') continue
    seen++
    let m: RegExpExecArray | null
    if (i === 0 && (m = CREATED_AT.exec(line))) {
      meta.time ??= to24h(Number(m[1]), m[2]!)
      meta.source ??= { app: 'obsidian' }
    } else if ((m = DAY_ONE_DATE.exec(line))) {
      meta.time ??= to24h(Number(m[1]), m[2]!, m[3])
      meta.source ??= { app: 'day_one' }
    } else if (APPLE_DATE.test(line)) {
      meta.source ??= { app: 'apple_journal' }
    } else if ((m = LUGAR.exec(line))) {
      place = { name: m[1]! }
    } else if ((m = COORDS.exec(line))) {
      coords = [num(m[1]), num(m[2])]
    } else if (seen === 1 && /^#{1,3} /.test(line)) {
      continue // the title: the user's words, kept
    } else {
      break
    }
    head.push(i)
  }
  if (place && !meta.place) {
    meta.place = place
    if (coords?.[0] !== undefined && coords[1] !== undefined) {
      meta.place.lat = coords[0]
      meta.place.lng = coords[1]
    }
  }
  return head
}

/**
 * An Obsidian template section with nothing written under it: the heading and
 * the rule that closes it go.
 */
function dropEmptySections(lines: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    if (/^#{4,6} \S/.test(lines[i]!)) {
      let j = i + 1
      while (j < lines.length && lines[j]!.trim() === '') j++
      if (j >= lines.length || lines[j]!.trim() === '---' || /^#{1,6} /.test(lines[j]!)) {
        i = lines[j]?.trim() === '---' ? j : j - 1
        continue
      }
    }
    out.push(lines[i]!)
  }
  return out
}

/** Rules with nothing between them, or nothing after the last, go. */
function dropEmptyRules(lines: string[]): string[] {
  const out: string[] = []
  for (const line of lines) {
    if (line.trim() === '---') {
      let k = out.length - 1
      while (k >= 0 && out[k]!.trim() === '') k--
      if (k < 0 || out[k]!.trim() === '---') continue
    }
    out.push(line)
  }
  let k = out.length - 1
  while (k >= 0 && out[k]!.trim() === '') k--
  if (k >= 0 && out[k]!.trim() === '---') out.splice(k)
  return out
}

/**
 * Read the metadata an importer wrote as text back out of a day, and the text
 * without it. Only lines in the exact shapes the three importers wrote are
 * taken: Day One's date line, `Lugar:` and `Coordenadas:` at the head of an
 * entry and its `**Metadata**` list at the end; Obsidian's `Created at HH:MM`
 * first line and its template headings with nothing under them; Apple
 * Journal's date line and the ` · ` captions after a media marker (the marker
 * stays); and the `Personas:` line at the very end. A day can hold several
 * imported entries separated by `---`: each one's head is read, and the
 * first one's values win. Anything else is the user's writing and is left as
 * it is. A day with none of these comes back unchanged.
 */
export function liftImportedMeta(text: string): LiftedMeta {
  const meta: JournalMeta = {}
  const files: LiftedMeta['files'] = []
  let people: string[] = []
  let lines = text.replace(/\r\n/g, '\n').split('\n')

  // The end first: "Personas:" is the last line.
  let last = lines.length - 1
  while (last >= 0 && lines[last]!.trim() === '') last--
  const personas = last >= 0 ? PERSONAS.exec(lines[last]!) : null
  if (personas) {
    people = [...new Set([...personas[1]!.matchAll(PERSON_ID)].map((m) => m[1]!))]
    lines = lines.slice(0, last)
  }

  // The heads, in order, so the first entry's values win.
  const dropped = new Set<number>(liftHead(lines, 0, meta))
  lines.forEach((line, i) => {
    if (i > 0 && line.trim() === '---') for (const h of liftHead(lines, i + 1, meta)) dropped.add(h)
  })
  lines = lines.filter((_, i) => !dropped.has(i))

  // Day One's lists, the last first; applied first to last.
  const blocks: Map<string, string>[] = []
  for (let taken = takeDayOneBlock(lines); taken; taken = takeDayOneBlock(lines)) {
    lines = taken.lines
    blocks.unshift(taken.fields)
  }
  for (const fields of blocks) applyDayOne(meta, fields)

  // Captions after markers: the marker stays on its own line.
  lines = lines.map((line) => {
    const m = CAPTIONED.exec(line)
    if (!m) return line
    const fileMeta = captionMeta(parseCaption(m[4]!))
    files.push({ kind: MARKER_KIND[m[2] as keyof typeof MARKER_KIND], n: Number(m[3]), meta: fileMeta })
    return m[1]!
  })

  const kept = compactMeta(meta)
  if (!kept && people.length === 0 && files.length === 0) return { content: text, meta: null, people, files }
  if (meta.source?.app === 'obsidian') lines = dropEmptySections(lines)
  const content = dropEmptyRules(lines)
    .join('\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\s*\n/, '')
    .trimEnd()
  return { content, meta: kept, people, files: files.filter((f) => compactMeta(f.meta)) }
}

/**
 * One quiet line about a file: its caption, when it was taken and where. The
 * date shows only when it is not `day` (a picture taken the day before);
 * `formatDay` writes it in the reader's language.
 */
export function fileMetaLine(
  meta: AttachmentMeta | null | undefined,
  day?: string,
  formatDay: (day: string) => string = (d) => d,
): string {
  if (!meta) return ''
  const parts: string[] = []
  if (meta.caption) parts.push(meta.caption)
  if (meta.takenAt) {
    const [date = '', time = ''] = meta.takenAt.split('T')
    parts.push(day && date !== day ? `${formatDay(date)}, ${time}` : time)
  }
  if (meta.place) parts.push(shortPlace(meta.place.name))
  return parts.join(' · ')
}

/** A link to the place on a map, when it has coordinates. */
export function mapUrl(place: Place): string | null {
  if (place.lat === undefined || place.lng === undefined) return null
  return `https://www.openstreetmap.org/?mlat=${place.lat}&mlon=${place.lng}#map=16/${place.lat}/${place.lng}`
}
