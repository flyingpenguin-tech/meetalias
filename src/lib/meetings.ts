import { sql } from './db'
import { assertActive, brand, baseUrl, canUseBrand, noReplyFor, senderFor, type BrandKey } from './brand'
import { provider as defaultProvider, ProviderAuthError, type Provider } from './provider'
import { buildInviteEmail, buildNoticeEmail, type InviteKind } from './invite'
import { randomBytes } from 'node:crypto'
import { sign } from './crypto'
import { isSlugTaken, suggestSlug } from './slug'
import { SLUG_RE } from './slugify'
import { isValidTimeZone } from './time'
import { nextOccurrence, occurrencesBetween, parseRrule, seriesEnd, toRrule, type Repeat } from './recurrence'
import { EMAIL_RE, NotFoundError, ValidationError } from './errors'
import type { SessionUser } from './session'

export { NotFoundError, ValidationError }

export type Meeting = {
  id: number
  brand: BrandKey
  organizerId: number
  organizerEmail: string
  organizerName: string
  organizerPhotoVersion?: number | null
  /** Set when the organizer's Google access is broken (sync or an action failed). */
  organizerSyncError: string | null
  clientId: number | null
  clientName: string | null
  title: string
  description: string
  /** First occurrence for a series. */
  startsAt: Date
  endsAt: Date
  timezone: string
  googleEventId: string
  icalUid: string
  meetUrl: string
  slug: string
  status: 'scheduled' | 'rescheduled' | 'cancelled'
  source: 'staff' | 'booking'
  sequence: number
  recurrence: string | null
  seriesEndsAt: Date | null
  attendees: string[]
  meetingTypeId: number | null
  bookerName: string | null
  bookerEmail: string | null
  bookerTimezone: string | null
  bookerNote: string | null
  cancelReason: string | null
  clientReschedules: number
  typeName: string | null
  /** Current or next occurrence (= startsAt/endsAt for one-off meetings); null when a series is over. */
  next: { start: Date; end: Date } | null
}

export type MeetingInput = {
  title: string
  description: string
  start: Date | null
  durationMin: number
  timezone: string
  attendees: string[]
  clientId?: number | null
  repeat?: Repeat | null
}

/** Result of a change; Google + DB are done even when emailing failed. */
export type ChangeResult = { meeting: Meeting; emailError: string | null }

export function parseAttendees(raw: string): string[] {
  return raw.split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean)
}

async function validate(input: MeetingInput, organizerEmail: string, brand: BrandKey) {
  const f: Record<string, string> = {}
  if (!input.title.trim()) f.title = 'Title is required.'
  else if (input.title.length > 200) f.title = 'Title is too long.'
  if (!input.start || isNaN(input.start.getTime())) f.start = 'Start date and time are required.'
  if (!Number.isInteger(input.durationMin) || input.durationMin < 5 || input.durationMin > 600) f.duration = 'Duration must be 5–600 minutes.'
  if (!isValidTimeZone(input.timezone)) f.start = 'Unknown timezone.'
  const bad = input.attendees.filter((a) => !EMAIL_RE.test(a))
  if (bad.length) f.attendees = `Not valid email addresses: ${bad.join(', ')}`
  const r = input.repeat ?? null
  if (r && (!['daily', 'weekly'].includes(r.freq) || ![1, 2].includes(r.every) || (r.count !== null && (!Number.isInteger(r.count) || r.count < 2 || r.count > 520)))) {
    f.repeat = 'Number of meetings must be between 2 and 520, or empty for no end.'
  }
  if (input.clientId) {
    const [c] = await sql`SELECT 1 FROM clients WHERE id = ${input.clientId} AND brand = ${brand}`
    if (!c) f.client = 'Unknown client.'
  }
  if (Object.keys(f).length) throw new ValidationError(f)
  const start = input.start!
  const end = new Date(start.getTime() + input.durationMin * 60_000)
  return {
    title: input.title.trim(),
    description: input.description.trim(),
    start,
    end,
    timezone: input.timezone,
    // the organizer is on the event already; dedupe the rest
    attendees: [...new Set(input.attendees.map((a) => a.toLowerCase()))].filter((a) => a !== organizerEmail.toLowerCase()),
    clientId: input.clientId || null,
    recurrence: toRrule(r),
    seriesEndsAt: r ? seriesEnd(start, end, input.timezone, r) : null,
  }
}

const vanityUrl = (m: { brand: BrandKey; slug: string }) => `${baseUrl(m.brand)}/m/${m.slug}`
/** The meeting's page; absolute when it lives on another site (each site has its own sign-in). */
export const meetingHref = (m: { brand: BrandKey; id: number }, here: BrandKey) => `${m.brand === here ? '' : baseUrl(m.brand)}/meetings/${m.id}`

/** Client self-service link for public bookings: a signed meeting id, so every later email can include it again. */
export const manageUrl = (m: { id: number; brand: BrandKey; source: string }) =>
  m.source === 'booking' ? `${baseUrl(m.brand)}/b/${sign({ b: m.id }, 'booking')}` : null

/** SQL: end of the meeting or of its whole series ('infinity' for open-ended series). */
export const lastEnd = sql`(CASE WHEN m.recurrence IS NULL THEN m.ends_at ELSE COALESCE(m.series_ends_at, 'infinity') END)`

function withNext(m: Omit<Meeting, 'next'>, now = new Date()): Meeting {
  const r = parseRrule(m.recurrence)
  return { ...m, next: r ? nextOccurrence(m.startsAt, m.endsAt, m.timezone, r, now) : { start: m.startsAt, end: m.endsAt } }
}

/** Every matching meeting, unless `limit` is given (paging): then `order` decides which come first. */
async function loadMany(where: ReturnType<typeof sql>, order = sql`m.starts_at`, now = new Date(), limit?: number): Promise<Meeting[]> {
  const rows = await sql<Omit<Meeting, 'next'>[]>`
    SELECT m.*, u.email AS organizer_email, u.name AS organizer_name, CASE WHEN u.photo IS NOT NULL AND u.removed_at IS NULL THEN u.photo_version END AS organizer_photo_version, u.sync_error AS organizer_sync_error, c.name AS client_name, t.name AS type_name,
      COALESCE((SELECT array_agg(email ORDER BY email) FROM meeting_attendees WHERE meeting_id = m.id), '{}') AS attendees
    FROM meetings m JOIN users u ON u.id = m.organizer_id LEFT JOIN clients c ON c.id = m.client_id
      LEFT JOIN meeting_types t ON t.id = m.meeting_type_id
    WHERE ${where}
    ORDER BY ${order}, m.id
    ${limit ? sql`LIMIT ${limit}` : sql``}`
  return rows.map((m) => withNext(m, now))
}

export const loadMeeting = async (id: number) => (await loadMany(sql`m.id = ${id}`))[0] ?? null

/** Remember that the user's provider access is broken, so they get a re-login prompt and admins see it. */
export async function recordGoogleError(userId: number, e: ProviderAuthError) {
  const msg = e.shown ?? `${defaultProvider.words.name} access was revoked or has expired. Sign in again.`
  await sql`UPDATE users SET sync_error = ${msg}, sync_error_at = now() WHERE id = ${userId}`
}

/** Runs a Google call; on lost access records it for the user before rethrowing. */
async function asOrganizer<T>(userId: number, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (e instanceof ProviderAuthError) await recordGoogleError(userId, e)
    throw e
  }
}

/**
 * What a public booker sees as the meeting's name. Title and agenda of a booking hold the booker's own name and note;
 * repeating those in mail from our Gmail would let anyone send their text to any address, so booker mail never does.
 */
export const bookerTitle = (m: Pick<Meeting, 'typeName' | 'organizerName' | 'organizerEmail'>) =>
  `${m.typeName ?? 'Meeting'} with ${m.organizerName || m.organizerEmail}`

export async function email(g: Provider, m: Meeting, kind: InviteKind, to: string[]): Promise<string | null> {
  // the provider's own update and cancel notices already reached everyone
  if (!to.length || (g.sendsInvites && (kind === 'update' || kind === 'cancel'))) return null
  const shown = m.source === 'booking' ? { title: bookerTitle(m), description: '' } : {}
  try {
    await g.sendEmail(
      m.organizerId,
      buildInviteEmail({
        kind,
        brandName: brand(m.brand).name,
        accent: brand(m.brand).color,
        organizer: { email: senderFor(m.brand, m.organizerEmail), name: m.organizerName },
        ...(kind === 'reminder' && { from: noReplyFor(m.brand, { email: senderFor(m.brand, m.organizerEmail), name: m.organizerName }) }),
        to,
        meeting: { ...m, ...shown, vanityUrl: vanityUrl(m), manageUrl: manageUrl(m) },
        displayTz: m.bookerTimezone ?? m.timezone,
        // the provider's invite is the calendar entry; a second .ics would duplicate it
        ics: !g.sendsInvites,
      }),
    )
    return null
  } catch (e) {
    console.error(`sending ${kind} email for meeting ${m.id} failed`, e)
    if (e instanceof ProviderAuthError) await recordGoogleError(m.organizerId, e)
    return `The meeting was saved, but the ${kind} email could not be sent: ${(e as Error).message}`
  }
}

/** Short note to the organizer. Failures are logged, never thrown: the booking itself already happened. */
export async function notifyOrganizer(g: Provider, m: Meeting, subject: string, text: string) {
  try {
    await g.sendEmail(m.organizerId, buildNoticeEmail({ organizer: { email: m.organizerEmail, name: m.organizerName }, from: noReplyFor(m.brand, { email: m.organizerEmail, name: m.organizerName }), subject, text }))
  } catch (e) {
    console.error(`organizer notice for meeting ${m.id} failed`, e)
  }
}

export async function createMeeting(
  user: SessionUser,
  input: MeetingInput & { slug?: string },
  g: Provider = defaultProvider,
): Promise<ChangeResult> {
  const brand = user.brand
  assertActive(brand)
  const v = await validate(input, user.email, brand)
  let slug = input.slug?.trim().toLowerCase()
  if (slug) {
    if (!SLUG_RE.test(slug) || slug.length > 60) throw new ValidationError({ slug: 'Use lowercase letters, numbers and dashes.' })
    if (await isSlugTaken(slug)) throw new ValidationError({ slug: `“${slug}” is already taken.` })
  } else {
    const [c] = v.clientId ? await sql<{ name: string }[]>`SELECT name FROM clients WHERE id = ${v.clientId}` : []
    const withClient = c && !v.title.toLowerCase().includes(c.name.toLowerCase()) ? `${c.name} ${v.title}` : v.title
    slug = await suggestSlug(withClient)
  }

  const ev = await asOrganizer(user.id, () => g.createEvent(user.id, v))
  let id: number
  try {
    id = await sql.begin(async (tx) => {
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO meetings (brand, organizer_id, client_id, title, description, starts_at, ends_at, timezone,
                              recurrence, series_ends_at, google_event_id, ical_uid, meet_url, slug)
        VALUES (${brand}, ${user.id}, ${v.clientId}, ${v.title}, ${v.description}, ${v.start}, ${v.end}, ${v.timezone},
                ${v.recurrence}, ${v.seriesEndsAt}, ${ev.eventId}, ${ev.icalUid}, ${ev.meetUrl}, ${slug}) RETURNING id`
      for (const a of v.attendees) await tx`INSERT INTO meeting_attendees (meeting_id, email) VALUES (${row.id}, ${a})`
      await tx`UPDATE users SET timezone = ${v.timezone} WHERE id = ${user.id}`
      return row.id
    })
  } catch (e) {
    // don't leave an untracked Google event behind
    await g.cancelEvent(user.id, ev.eventId).catch((ce) => console.error('cleanup of Google event failed', ce))
    if ((e as { code?: string }).code === '23505') throw new ValidationError({ slug: `“${slug}” is already taken.` })
    throw e
  }
  const meeting = (await loadMeeting(id))!
  return { meeting, emailError: await email(g, meeting, 'invite', meeting.attendees) }
}

function canSee(user: SessionUser, m: Meeting) {
  return m.brand === user.brand && (user.isAdmin || m.organizerId === user.id)
}

export async function getMeeting(user: SessionUser, id: number): Promise<Meeting> {
  const m = await loadMeeting(id)
  if (!m || !canSee(user, m)) throw new NotFoundError()
  return m
}

/** `brands`: which sites to include (default: the one the user is on). */
export type MeetingFilter = { clientId?: number; organizerId?: number; brands?: BrandKey[] }

/** SQL: whose meetings `user` may see (theirs, or anyone's for admins), on the filter's sites. The list and the cancelled clean-up share it. */
const scope = (user: SessionUser, filter: MeetingFilter) => sql`
    m.brand IN ${sql(filter.brands ?? [user.brand])}
    AND ${user.isAdmin ? (filter.organizerId ? sql`m.organizer_id = ${filter.organizerId}` : sql`TRUE`) : sql`m.organizer_id = ${user.id}`}`

/** SQL: the meetings the list shows with `filter`. */
const visible = (user: SessionUser, filter: MeetingFilter) => sql`
    ${scope(user, filter)} AND m.google_event_id <> ''
    AND ${filter.clientId ? sql`m.client_id = ${filter.clientId}` : sql`TRUE`}`

export async function listMeetings(user: SessionUser, view: 'upcoming' | 'past', filter: MeetingFilter = {}, now = new Date()): Promise<Meeting[]> {
  const rows = await loadMany(sql`${visible(user, filter)}
    AND ${view === 'upcoming' ? sql`${lastEnd} >= ${now}` : sql`${lastEnd} < ${now}`}`, view === 'upcoming' ? sql`m.starts_at` : sql`m.starts_at DESC`, now)
  return view === 'upcoming'
    ? rows.sort((a, b) => (a.next?.start ?? a.startsAt).getTime() - (b.next?.start ?? b.startsAt).getTime())
    : rows.sort((a, b) => b.startsAt.getTime() - a.startsAt.getTime())
}

/** How many meetings `listMeetings` would return. */
export async function countMeetings(user: SessionUser, view: 'upcoming' | 'past', filter: MeetingFilter = {}, now = new Date()) {
  const [r] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM meetings m WHERE ${visible(user, filter)} AND ${view === 'upcoming' ? sql`${lastEnd} >= ${now}` : sql`${lastEnd} < ${now}`}`
  return r.n
}

/** Where a page of past meetings continues: the start and id of the last one shown, e.g. 2026-11-24T09:00:00.000Z_42. */
export type Cursor = { at: Date; id: number }
export const cursorText = (c: Cursor) => `${c.at.toISOString()}_${c.id}`
export function parseCursor(raw: unknown): Cursor | null {
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)_(\d{1,10})$/.exec(String(raw ?? ''))
  const at = m && new Date(m[1])
  return m && at && !isNaN(at.getTime()) && Number(m[2]) <= 2147483647 ? { at, id: Number(m[2]) } : null
}

/** Past meetings newest first, `limit` at a time, older than `before`; `older` is where the next page starts, or null at the end. */
export async function listPastPage(user: SessionUser, filter: MeetingFilter, before: Cursor | null, limit = 100, now = new Date()) {
  const rows = await loadMany(sql`${visible(user, filter)} AND ${lastEnd} < ${now}
    AND ${before ? sql`(m.starts_at, m.id) < (${before.at}, ${before.id})` : sql`TRUE`}`, sql`m.starts_at DESC, m.id DESC`, now, limit + 1)
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return { meetings: page, older: rows.length > limit && last ? cursorText({ at: last.startsAt, id: last.id }) : null }
}

/** Meetings in [from, to), one entry per occurrence for a series (each with `next` = that occurrence), in time order. */
export async function listMeetingsBetween(user: SessionUser, filter: MeetingFilter, from: Date, to: Date): Promise<Meeting[]> {
  const rows = await loadMany(sql`${visible(user, filter)}
    AND m.starts_at < ${to} AND ${lastEnd} > ${from}`)
  return rows
    .flatMap((m) => {
      const r = parseRrule(m.recurrence)
      return r ? occurrencesBetween(m.startsAt, m.endsAt, m.timezone, r, from, to).map((next) => ({ ...m, next })) : [{ ...m, next: { start: m.startsAt, end: m.endsAt } }]
    })
    .sort((a, b) => a.next!.start.getTime() - b.next!.start.getTime())
}

export async function updateMeeting(user: SessionUser, id: number, input: MeetingInput, g: Provider = defaultProvider): Promise<ChangeResult> {
  const old = await getMeeting(user, id)
  if (old.status === 'cancelled') throw new ValidationError({ title: 'Cancelled meetings cannot be edited.' })
  const v = await validate(input, old.organizerEmail, old.brand)
  const moved = v.start.getTime() !== old.startsAt.getTime() || v.end.getTime() !== old.endsAt.getTime() || v.recurrence !== old.recurrence

  // always act as the organizer, even when an admin edits; a series is changed as a whole
  await asOrganizer(old.organizerId, () => g.updateEvent(old.organizerId, old.googleEventId, v))
  await sql.begin(async (tx) => {
    await tx`
      UPDATE meetings SET title = ${v.title}, description = ${v.description}, starts_at = ${v.start}, ends_at = ${v.end},
        timezone = ${v.timezone}, client_id = ${v.clientId}, recurrence = ${v.recurrence}, series_ends_at = ${v.seriesEndsAt},
        sequence = sequence + 1, status = ${moved ? 'rescheduled' : old.status}
      WHERE id = ${id}`
    await tx`DELETE FROM meeting_attendees WHERE meeting_id = ${id}`
    for (const a of v.attendees) await tx`INSERT INTO meeting_attendees (meeting_id, email) VALUES (${id}, ${a})`
  })
  const meeting = (await loadMeeting(id))!
  const added = meeting.attendees.filter((a) => !old.attendees.includes(a))
  const kept = meeting.attendees.filter((a) => old.attendees.includes(a))
  const removed = old.attendees.filter((a) => !meeting.attendees.includes(a))
  // guests who already have it hear again only when the time changes; new guests get a first invite
  const errors = [
    moved && (await email(g, meeting, 'update', kept)),
    await email(g, meeting, 'invite', added),
    await email(g, meeting, 'cancel', removed),
  ].filter(Boolean)
  return { meeting, emailError: errors.join(' ') || null }
}

export const INSTANT_MINUTES = 30

/** A meeting from now for 30 minutes, no guests. Without `slug` its link is random: "instant-meeting-17" would hand the call to anyone guessing. */
export async function createInstantMeeting(user: SessionUser, g: Provider = defaultProvider, now = new Date(), slug = ''): Promise<ChangeResult> {
  return createMeeting(user, { title: 'Instant meeting', description: '', start: now, durationMin: INSTANT_MINUTES, timezone: user.timezone, attendees: [], clientId: null, slug: slug.trim() || `now-${randomBytes(6).toString('hex')}` }, g)
}

/** Ends a one-off meeting that is on right now: its end moves to now, so the calendar is free again. No emails. */
export async function endMeetingNow(user: SessionUser, id: number, g: Provider = defaultProvider, now = new Date()): Promise<Meeting> {
  const m = await getMeeting(user, id)
  if (m.status === 'cancelled' || m.recurrence || m.startsAt > now || m.endsAt <= now) throw new ValidationError({ form: 'Only a single meeting that is on right now can be ended.' })
  const end = new Date(Math.max(now.getTime(), m.startsAt.getTime() + 1000)) // a calendar event must end after it starts
  await asOrganizer(m.organizerId, () => g.updateEvent(m.organizerId, m.googleEventId, { title: m.title, description: m.description, start: m.startsAt, end, timezone: m.timezone, attendees: m.attendees, recurrence: null }))
  await sql`UPDATE meetings SET ends_at = ${end}, sequence = sequence + 1 WHERE id = ${id}`
  return (await loadMeeting(id))!
}

/**
 * Removes a meeting from the app and from the organizer's calendar. One still to come is cancelled first, so its guests
 * are told as with Cancel; one that's over leaves the calendar quietly. A series goes as a whole.
 */
export async function deleteMeeting(user: SessionUser, id: number, g: Provider = defaultProvider, now = new Date()): Promise<{ emailError: string | null }> {
  // the list shows every site the person may use, so delete works on those too, not only the site they're on
  const m = await loadMeeting(id)
  if (!m || !(user.isAdmin || m.organizerId === user.id) || !(m.brand === user.brand || canUseBrand(user.email, m.brand))) throw new NotFoundError()
  let emailError: string | null = null
  if (m.status !== 'cancelled') {
    const end = m.recurrence ? (m.seriesEndsAt ?? new Date(8.64e15)) : m.endsAt
    if (end > now) emailError = (await cancelLoaded(m, g)).emailError
    else await asOrganizer(m.organizerId, () => g.cancelEvent(m.organizerId, m.googleEventId))
  }
  await sql`DELETE FROM meetings WHERE id = ${id}` // attendees go with it
  return { emailError }
}

/** The cancelled meetings the list would show with `filter` (any period); they're already gone from the calendars. */
const cancelledWhere = (user: SessionUser, filter: MeetingFilter) => sql`m.status = 'cancelled' AND ${scope(user, filter)}`

export async function countCancelled(user: SessionUser, filter: MeetingFilter = {}) {
  const [r] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM meetings m WHERE ${cancelledWhere(user, filter)}`
  return r.n
}

/** Deletes them all at once; returns how many. */
export async function deleteCancelledMeetings(user: SessionUser, filter: MeetingFilter = {}) {
  return (await sql`DELETE FROM meetings m WHERE ${cancelledWhere(user, filter)} RETURNING id`).length
}

export async function cancelMeeting(user: SessionUser, id: number, g: Provider = defaultProvider): Promise<ChangeResult> {
  return cancelLoaded(await getMeeting(user, id), g)
}

async function cancelLoaded(old: Meeting, g: Provider): Promise<ChangeResult> {
  const id = old.id
  if (old.status === 'cancelled') return { meeting: old, emailError: null }
  await asOrganizer(old.organizerId, () => g.cancelEvent(old.organizerId, old.googleEventId))
  await sql`UPDATE meetings SET status = 'cancelled', sequence = sequence + 1 WHERE id = ${id}`
  const meeting = (await loadMeeting(id))!
  return { meeting, emailError: await email(g, meeting, 'cancel', meeting.attendees) }
}

/** Meet URL behind a vanity slug, or null when unknown or cancelled. A series keeps one link for all occurrences. */
export async function resolveSlug(slug: string): Promise<{ meetUrl: string; brand: BrandKey } | null> {
  const [m] = await sql<{ meetUrl: string; brand: BrandKey }[]>`SELECT meet_url, brand FROM meetings WHERE slug = ${slug} AND status <> 'cancelled' AND meet_url <> ''`
  return m ?? null
}

/** Users whose Google access is broken, with how many upcoming meetings they organize. Admin overview. */
export async function usersNeedingAttention(now = new Date()) {
  return sql<{ id: number; email: string; syncError: string; syncErrorAt: Date; upcoming: number }[]>`
    SELECT u.id, u.email, u.sync_error, u.sync_error_at,
      (SELECT count(*)::int FROM meetings m WHERE m.organizer_id = u.id AND m.status <> 'cancelled' AND ${lastEnd} >= ${now}) AS upcoming
    FROM users u WHERE u.sync_error IS NOT NULL AND u.removed_at IS NULL ORDER BY u.email`
}

export { vanityUrl }
