import { sql } from './db'
import { baseUrl, brand as brandInfo, canUseBrand, noReplyFor, senderFor, type BrandKey } from './brand'
import { sign, verify } from './crypto'
import { provider as defaultProvider, ProviderAuthError, type Provider } from './provider'
import { EMAIL_RE, NotFoundError, ValidationError } from './errors'
import { email, loadMeeting, manageUrl, notifyOrganizer, recordGoogleError, type Meeting } from './meetings'
import { FREE_MAIL, matchClient } from './clients'
import { buildNoticeEmail } from './invite'
import { allow } from './ratelimit'
import { suggestSlug } from './slug'
import { computeSlots, type HoursRange, type Interval } from './slots'
import { formatRange, isValidTimeZone } from './time'
import type { MeetingType } from './settings'
import { LIMITS } from './limits'

export class SlotTakenError extends Error {
  constructor() {
    super('That time was just taken. Please pick another.')
  }
}

export type Host = { id: number; email: string; name: string; timezone: string; handle: string; photoVersion?: number | null; headline?: string }

const DAY = 24 * 3600_000

/** Only lost access is the host's problem to fix; other Google errors are passing. */
const noteAuth = (userId: number, e: unknown) => (e instanceof ProviderAuthError ? recordGoogleError(userId, e) : Promise.resolve())

export async function findHost(brand: BrandKey, handle: string): Promise<{ host: Host; types: MeetingType[]; page: { title: string; intro: string } } | null> {
  const [row] = await sql<(Host & { pageId: number; title: string; intro: string })[]>`
    SELECT u.id, u.email, u.name, u.headline, u.timezone, p.handle, p.id AS page_id, p.title, p.intro,
      CASE WHEN u.photo IS NOT NULL THEN u.photo_version END AS photo_version FROM booking_pages p JOIN users u ON u.id = p.user_id
    WHERE p.brand = ${brand} AND p.handle = ${handle.toLowerCase()} AND u.removed_at IS NULL`
  // an archived brand takes no new bookings
  if (!row || !canUseBrand(row.email, brand) || brandInfo(brand).archived) return null
  const { pageId, title, intro, ...host } = row
  const types = await sql<MeetingType[]>`SELECT * FROM meeting_types WHERE page_id = ${pageId} AND active ORDER BY duration_min, name`
  return { host, types, page: { title, intro } }
}

export async function findBookable(brand: BrandKey, handle: string, typeSlug: string): Promise<{ host: Host; type: MeetingType } | null> {
  const found = await findHost(brand, handle)
  const type = found?.types.find((t) => t.slug === typeSlug)
  return found && type ? { host: found.host, type } : null
}

/** A brand where this handle (and meeting type, if given) can be booked; for redirecting a link opened on the wrong domain. */
export async function bookableBrand(handle: string, typeSlug?: string): Promise<BrandKey | null> {
  const rows = await sql<{ brand: BrandKey; email: string }[]>`
    SELECT p.brand, u.email FROM booking_pages p JOIN users u ON u.id = p.user_id JOIN meeting_types t ON t.page_id = p.id
    WHERE p.handle = ${handle.toLowerCase()} AND u.removed_at IS NULL AND t.active AND (${typeSlug ?? null}::text IS NULL OR t.slug = ${typeSlug ?? null})
    ORDER BY p.brand`
  return rows.find((r) => canUseBrand(r.email, r.brand) && !brandInfo(r.brand).archived)?.brand ?? null
}

async function slotsFor(host: Host, type: MeetingType, from: Date, to: Date, g: Provider, now: Date, ignore?: Interval, ignoreHold = 0): Promise<Date[]> {
  const hours = await sql<HoursRange[]>`SELECT weekday, start_min, end_min FROM availability WHERE user_id = ${host.id} AND brand = ${type.brand}`
  if (!hours.length) return []
  const pad = (type.durationMin + type.bufferMin) * 60_000
  const [a, b] = [new Date(from.getTime() - pad), new Date(to.getTime() + pad)]
  let busy: Interval[]
  try {
    busy = await g.freeBusy(host.id, a, b)
  } catch (e) {
    await noteAuth(host.id, e)
    throw e
  }
  // when rescheduling, the booking's own time is not a conflict; cut it out, as free/busy merges it with touching events
  if (ignore) busy = busy.flatMap((b) => [
    { start: b.start, end: new Date(Math.min(b.end.getTime(), ignore.start.getTime())) },
    { start: new Date(Math.max(b.start.getTime(), ignore.end.getTime())), end: b.end },
  ]).filter((b) => b.end > b.start)
  // times waiting for a booker's confirmation are hidden from everyone else
  const held = await sql<Interval[]>`
    SELECT starts_at AS start, ends_at AS end FROM booking_holds
    WHERE organizer_id = ${host.id} AND expires_at > ${now} AND id <> ${ignoreHold} AND starts_at < ${b} AND ends_at > ${a}`
  return computeSlots({ hours, timezone: host.timezone, ...type, busy: [...busy, ...held], now, from, to })
}

/** Free start times for a booking page, at most 31 days at a time. */
export async function availableSlots(brand: BrandKey, handle: string, typeSlug: string, from: Date, to: Date, opts: { token?: string } = {}, g: Provider = defaultProvider, now = new Date()) {
  const b = await findBookable(brand, handle, typeSlug)
  if (!b) throw new NotFoundError()
  if (!(to > from) || to.getTime() - from.getTime() > 32 * DAY) throw new ValidationError({ range: 'Ask for at most a month.' }) // a month plus a DST hour
  // never ask Google about times nobody can book anyway
  from = new Date(Math.max(from.getTime(), now.getTime()))
  to = new Date(Math.min(to.getTime(), now.getTime() + b.type.horizonDays * DAY))
  if (!(to > from)) return []
  if (!opts.token && (await hostIsFull(b.host, brand, g))) return []
  const own = opts.token ? await bookingByToken(opts.token) : null
  if (!own || own.organizerId !== b.host.id) return slotsFor(b.host, b.type, from, to, g, now)
  // a booking moves with its own length, even if the type's changed since
  return slotsFor(b.host, { ...b.type, durationMin: lengthMin(own) }, from, to, g, now, { start: own.startsAt, end: own.endsAt })
}

const lengthMin = (m: { startsAt: Date; endsAt: Date }) => Math.round((m.endsAt.getTime() - m.startsAt.getTime()) / 60_000)

async function assertBookable(host: Host, type: MeetingType, start: Date, g: Provider, now: Date, ignore?: Interval, ignoreHold = 0) {
  const ok = await slotsFor(host, type, start, new Date(start.getTime() + 1), g, now, ignore, ignoreHold)
  if (ok.length !== 1 || ok[0].getTime() !== start.getTime()) throw new SlotTakenError()
}

export type BookingInput = { start: Date; name: string; email: string; company: string; note: string; timezone: string }

/** Bot protection: public bookings per host in any 24 hours; above it the booking page shows no free times. */
export const DAILY_BOOKINGS_PER_HOST = LIMITS.BOOKINGS_PER_DAY
/** Bot protection: upcoming public bookings with one host per booker email, and per company email domain. */
export const UPCOMING_PER_EMAIL = LIMITS.UPCOMING_PER_EMAIL
export const UPCOMING_PER_DOMAIN = LIMITS.UPCOMING_PER_DOMAIN
export const BUSY_TODAY = 'No more times can be booked online today. Please try again tomorrow or contact us by email.'
/** How long a requested time stays reserved for the booker to click the emailed link. */
export const HOLD_MINUTES = LIMITS.BOOKING_HOLD_MINUTES
export const ALREADY_SENT = `We already emailed a confirmation link to this address. Please check your inbox (and spam folder), or try again in ${HOLD_MINUTES} minutes.`
export const HOLD_GONE = 'This time is no longer available. Please pick another time.'
export const UNAVAILABLE = 'Booking is temporarily unavailable. Please try again later or contact us by email.'
/** Public requests (book, reschedule, cancel) per host per hour that passed every check: each sends ~2 emails from the
 *  host's own mailbox, so bots can't use up the sending limit (Gmail ~2000 a day per account) staff need. */
export const PUBLIC_ACTIONS_PER_HOUR = LIMITS.HOST_ACTIONS_PER_HOUR
/** Spent last, right before mail goes out, so junk requests never use a host's budget. */
function spendBudget(hostId: number, now: Date) {
  if (!allow(`public-actions:${hostId}`, PUBLIC_ACTIONS_PER_HOUR, 3600_000, now.getTime())) throw new ValidationError({ form: UNAVAILABLE })
}
const TOO_MANY_UPCOMING = 'You already have upcoming meetings booked with us. Please use the link in your confirmation email to change one, or contact us by email.'

/** True when the host took their daily share of public bookings; the first time per day, the host gets one alert. */
async function hostIsFull(host: Host, brand: BrandKey, g: Provider): Promise<boolean> {
  const [{ n }] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM meetings
    WHERE organizer_id = ${host.id} AND source = 'booking' AND created_at > now() - interval '24 hours'`
  if (n < DAILY_BOOKINGS_PER_HOST) return false
  const [claimed] = await sql`
    UPDATE users SET booking_full_alert_at = now() WHERE id = ${host.id}
      AND (booking_full_alert_at IS NULL OR booking_full_alert_at < now() - interval '24 hours') RETURNING id`
  if (claimed) {
    const mime = buildNoticeEmail({
      organizer: { email: host.email, name: host.name },
      from: noReplyFor(brand, { email: host.email, name: host.name }),
      subject: 'Online booking paused for today',
      text: `${n} meetings were booked on your public booking page in the last 24 hours, the daily maximum.\n\n` +
        `Your booking page shows no free times until older bookings fall out of the 24-hour window. ` +
        `If these bookings look fake, cancel them in the app and pause your meeting types in Booking settings.\n`,
    })
    await g.sendEmail(host.id, mime).catch((e) => console.error(`daily-limit alert for user ${host.id} failed`, e))
  }
  return true
}

/** Max client reschedules per booking; after that the client has to contact the organizer. */
export const MAX_RESCHEDULES = LIMITS.MAX_RESCHEDULES

// control characters would break emails and calendar files; the note keeps its line breaks
const oneLine = (s: string) => s.replace(/[\x00-\x1f\x7f]/g, ' ')
const multiLine = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f]/g, ' ')

function validateBooker(i: BookingInput) {
  const f: Record<string, string> = {}
  if (!i.name.trim()) f.name = 'Please enter your name.'
  if (!EMAIL_RE.test(i.email.trim())) f.email = 'Please enter a valid email address.'
  if (isNaN(i.start.getTime())) f.start = 'Please pick a time.'
  if (i.note.length > 2000) f.note = 'Note is too long (max 2000 characters).'
  if (Object.keys(f).length) throw new ValidationError(f)
}

const isOverlap = (e: unknown) => (e as { code?: string }).code === '23P01'

export type Hold = {
  id: number; brand: BrandKey; organizerId: number; meetingTypeId: number; startsAt: Date; endsAt: Date; expiresAt: Date
  bookerName: string; bookerEmail: string; bookerTimezone: string; bookerCompany: string; bookerNote: string
}

export const holdToken = (id: number) => sign({ h: id }, 'hold')

/** The hold behind an emailed confirmation link, or null when the token is invalid or the hold is gone. */
export async function holdByToken(token: string): Promise<(Hold & { typeName: string; host: Host; typeSlug: string }) | null> {
  const h = verify<{ h: number }>(token, 'hold')?.h
  if (typeof h !== 'number' || !Number.isSafeInteger(h) || h < 1 || h > 2147483647) return null
  return holdById(h)
}

async function holdById(id: number) {
  const [row] = await sql<(Hold & { typeName: string; typeSlug: string; hostName: string; hostEmail: string; hostTimezone: string; handle: string })[]>`
    SELECT h.*, t.name AS type_name, t.slug AS type_slug, p.handle, u.name AS host_name, u.email AS host_email, u.timezone AS host_timezone
    FROM booking_holds h JOIN meeting_types t ON t.id = h.meeting_type_id JOIN booking_pages p ON p.id = t.page_id JOIN users u ON u.id = h.organizer_id
    WHERE h.id = ${id}`
  if (!row) return null
  const { hostName, hostEmail, hostTimezone, handle, ...hold } = row
  return { ...hold, host: { id: hold.organizerId, name: hostName, email: hostEmail, timezone: hostTimezone, handle } }
}

/** Unexpired holds for the meeting list, newest bookings first. `organizerId` null = everyone's (admins). */
export async function listHolds(brands: BrandKey[], organizerId: number | null, now = new Date()) {
  return sql<(Hold & { typeName: string })[]>`
    SELECT h.*, t.name AS type_name FROM booking_holds h JOIN meeting_types t ON t.id = h.meeting_type_id
    WHERE h.brand IN ${sql(brands)} AND h.expires_at > ${new Date(now.getTime() - DAY)} AND ${organizerId === null ? sql`TRUE` : sql`h.organizer_id = ${organizerId}`}
    ORDER BY h.starts_at`
}

/** Step 1 of a public booking: reserve the time for HOLD_MINUTES and email the booker a link to confirm it.
 *  Nothing reaches the host's calendar until they click, so a bot needs working inboxes to take times. */
export async function requestBooking(brand: BrandKey, handle: string, typeSlug: string, input: BookingInput, g: Provider = defaultProvider, now = new Date()) {
  const b = await findBookable(brand, handle, typeSlug)
  if (!b) throw new NotFoundError()
  input = { ...input, name: oneLine(input.name), company: oneLine(input.company), note: multiLine(input.note) }
  validateBooker(input)
  const { host, type } = b
  const bookerEmail = input.email.trim().toLowerCase()
  const name = input.name.trim().slice(0, 200)
  const tz = isValidTimeZone(input.timezone) ? input.timezone : host.timezone
  if (await hostIsFull(host, brand, g)) throw new ValidationError({ form: BUSY_TODAY })
  await sql`DELETE FROM booking_holds WHERE expires_at < ${new Date(now.getTime() - DAY)}` // booker details aren't kept for long
  // few links at a time per address (one by default), so a bot can't make the host's Gmail mail strangers over and over
  const [{ pending }] = await sql<{ pending: number }[]>`SELECT count(*)::int AS pending FROM booking_holds WHERE booker_email = ${bookerEmail} AND expires_at > ${now}`
  if (pending >= LIMITS.CONFIRMATION_LINKS_PER_EMAIL) throw new ValidationError({ form: ALREADY_SENT })
  // shortcut: counted before the insert, so two parallel bookings can both pass; the per-IP limit keeps that small.
  const domain = bookerEmail.split('@')[1]
  const [{ byEmail, byDomain }] = await sql<{ byEmail: number; byDomain: number }[]>`
    SELECT count(*) FILTER (WHERE email = ${bookerEmail})::int AS by_email,
           count(*) FILTER (WHERE split_part(email, '@', 2) = ${domain})::int AS by_domain
    FROM (SELECT booker_email AS email FROM meetings
          WHERE organizer_id = ${host.id} AND source = 'booking' AND status <> 'cancelled' AND ends_at > ${now}
          UNION ALL
          SELECT booker_email FROM booking_holds WHERE organizer_id = ${host.id} AND expires_at > ${now}) x`
  if (byEmail >= UPCOMING_PER_EMAIL || (!FREE_MAIL.has(domain) && byDomain >= UPCOMING_PER_DOMAIN)) {
    throw new ValidationError({ form: TOO_MANY_UPCOMING })
  }
  await assertBookable(host, type, input.start, g, now)
  spendBudget(host.id, now)

  const start = input.start
  const end = new Date(start.getTime() + type.durationMin * 60_000)
  const expires = new Date(now.getTime() + HOLD_MINUTES * 60_000)
  let id: number
  try {
    id = await sql.begin(async (tx) => {
      // an expired hold gives its time up to whoever asks next
      await tx`DELETE FROM booking_holds WHERE organizer_id = ${host.id} AND expires_at <= ${now} AND starts_at < ${end} AND ends_at > ${start}`
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO booking_holds (brand, organizer_id, meeting_type_id, starts_at, ends_at, booker_name, booker_email, booker_timezone,
                                   booker_company, booker_note, expires_at)
        VALUES (${brand}, ${host.id}, ${type.id}, ${start}, ${end}, ${name}, ${bookerEmail}, ${tz}, ${input.company.trim()}, ${input.note.trim()}, ${expires})
        RETURNING id`
      return row.id
    })
  } catch (e) {
    if (isOverlap(e)) throw new SlotTakenError()
    throw e
  }

  // fixed text only: the booker's own words never go out from the host's Gmail
  const hostName = host.name || host.email
  const mime = buildNoticeEmail({
    organizer: { email: senderFor(brand, host.email), name: host.name },
    from: noReplyFor(brand, { email: senderFor(brand, host.email), name: host.name }),
    to: bookerEmail,
    subject: `Confirm your booking: ${type.name} with ${hostName}`,
    text: `Someone asked to book “${type.name}” with ${hostName}:\n\n${formatRange(start, end, tz)}\n\n` +
      `To confirm, open this link within ${HOLD_MINUTES} minutes:\n${baseUrl(brand)}/c/${holdToken(id)}\n\n` +
      `If this wasn't you, ignore this email and nothing will be booked.\n`,
  })
  try {
    await g.sendEmail(host.id, mime)
  } catch (e) {
    await sql`DELETE FROM booking_holds WHERE id = ${id}` // no link went out, so free the time
    await noteAuth(host.id, e).catch(() => {})
    throw e
  }
  return { holdId: id }
}

/** Step 2: turn a hold into a real booking (Google event, invite, organizer notice). A late click still books if the time is free.
 *  `byHost`: the organizer confirms for the booker from the app, so the daily limit doesn't apply. */
export async function confirmBooking(holdId: number, g: Provider = defaultProvider, now = new Date(), opts: { byHost?: boolean } = {}) {
  const h = await holdById(holdId)
  if (!h) throw new ValidationError({ form: HOLD_GONE })
  const [type] = await sql<MeetingType[]>`SELECT * FROM meeting_types WHERE id = ${h.meetingTypeId}`
  const host = h.host
  if (!opts.byHost && (await hostIsFull(host, h.brand, g))) throw new ValidationError({ form: BUSY_TODAY })
  try {
    // the type may have been paused meanwhile; the booker already has this time, so only check it's still free
    await assertBookable(host, { ...type, active: true }, h.startsAt, g, now, undefined, h.id)
  } catch (e) {
    if (e instanceof SlotTakenError) throw new ValidationError({ form: HOLD_GONE })
    throw e
  }
  const { startsAt: start, endsAt: end, bookerEmail, bookerName: name, bookerNote: description, brand } = h
  const title = `${type.name}: ${name}`

  // claim: deleting the hold in the same transaction makes a double click book only once
  let id = 0
  for (let attempt = 0; !id; attempt++) {
    // a parallel booking can grab the same random link; then just try again
    const slug = await suggestSlug(`${name} ${type.name}`)
    try {
      id = await sql.begin(async (tx) => {
        const gone = await tx`DELETE FROM booking_holds WHERE id = ${h.id} RETURNING id`
        if (!gone.length) throw new ValidationError({ form: HOLD_GONE })
        const [row] = await tx<{ id: number }[]>`
          INSERT INTO meetings (brand, organizer_id, meeting_type_id, title, description, starts_at, ends_at, timezone, source,
                                booker_name, booker_email, booker_timezone, booker_note, google_event_id, ical_uid, meet_url, slug)
          VALUES (${brand}, ${host.id}, ${type.id}, ${title}, ${description}, ${start}, ${end}, ${host.timezone}, 'booking',
                  ${name}, ${bookerEmail}, ${h.bookerTimezone}, ${description || null}, '', '', '', ${slug})
          RETURNING id`
        await tx`INSERT INTO meeting_attendees (meeting_id, email, name) VALUES (${row.id}, ${bookerEmail}, ${name})`
        return row.id
      })
    } catch (e) {
      if (isOverlap(e)) throw new ValidationError({ form: HOLD_GONE })
      const slugClash = (e as { constraint_name?: string }).constraint_name === 'meetings_slug_key'
      if (!slugClash || attempt >= 3) throw e
    }
  }

  try {
    const ev = await g.createEvent(host.id, { title, description, start, end, timezone: host.timezone, attendees: [bookerEmail], recurrence: null })
    await sql`UPDATE meetings SET google_event_id = ${ev.eventId}, ical_uid = ${ev.icalUid}, meet_url = ${ev.meetUrl} WHERE id = ${id}`
  } catch (e) {
    // release the meeting and give the booker their hold back, so the link can be tried again
    await sql.begin(async (tx) => {
      await tx`DELETE FROM meetings WHERE id = ${id}`
      await tx`INSERT INTO booking_holds ${tx({
        id: h.id, brand, organizerId: h.organizerId, meetingTypeId: h.meetingTypeId, startsAt: start, endsAt: end, bookerName: name, bookerEmail,
        bookerTimezone: h.bookerTimezone, bookerCompany: h.bookerCompany, bookerNote: description, expiresAt: h.expiresAt,
      })} ON CONFLICT DO NOTHING`
    }).catch((err) => console.error(`restoring hold ${h.id} failed`, err))
    await noteAuth(host.id, e).catch(() => {})
    throw e
  }

  const company = h.bookerCompany
  const clientId = await matchClient(brand, { email: bookerEmail, name, company })
  await sql`UPDATE meetings SET client_id = ${clientId} WHERE id = ${id}`
  const meeting = (await loadMeeting(id))!
  const emailError = await email(g, meeting, 'invite', meeting.attendees)
  await notifyOrganizer(g, meeting, `New booking: ${title}`,
    `${name} <${bookerEmail}>${company ? ` from ${company}` : ''} booked “${type.name}”${opts.byHost ? ' (you confirmed it for them)' : ''}.\n\n` +
    `${formatRange(start, end, host.timezone)}\n${description ? `\nNote: ${description}\n` : ''}`)
  return { meeting, emailError, token: manageUrl(meeting)!.split('/b/')[1] }
}

/** The organizer (or an admin) drops a hold; the time is free again and nobody is emailed. */
export async function discardHold(user: { id: number; isAdmin: boolean }, holdId: number) {
  await sql`DELETE FROM booking_holds WHERE id = ${holdId} AND ${user.isAdmin ? sql`TRUE` : sql`organizer_id = ${user.id}`}`
}

/** Hold for the organizer's own confirm button: theirs (or any, for admins), or null. */
export async function ownHold(user: { id: number; isAdmin: boolean }, holdId: number) {
  const h = await holdById(holdId)
  return h && (user.isAdmin || h.organizerId === user.id) ? h : null
}

/** The booking behind a self-service token, or null when the token is invalid. */
export async function bookingByToken(token: string): Promise<Meeting | null> {
  const b = verify<{ b: number }>(token, 'booking')?.b
  if (typeof b !== 'number' || !Number.isSafeInteger(b) || b < 1 || b > 2147483647) return null
  const m = await loadMeeting(b)
  return m && m.source === 'booking' && m.googleEventId ? m : null
}

export const RESCHEDULE_LIMIT = 'This meeting has been moved several times already. To change it again, please reply to your invitation email and contact the organizer.'

/** Why a booking can't be changed any more, or null if it can. */
export function lockedReason(m: Meeting, now = new Date()): string | null {
  if (m.status === 'cancelled') return 'This meeting has been cancelled.'
  if (m.endsAt < now) return 'This meeting has already taken place.'
  return null
}

async function changeable(token: string, now: Date) {
  const m = await bookingByToken(token)
  if (!m) throw new NotFoundError()
  const locked = lockedReason(m, now)
  if (locked) throw new ValidationError({ form: locked })
  const [type] = m.meetingTypeId ? await sql<MeetingType[]>`SELECT * FROM meeting_types WHERE id = ${m.meetingTypeId}` : []
  const [host] = await sql<Host[]>`
    SELECT u.id, u.email, u.name, u.timezone, coalesce(p.handle, '') AS handle FROM users u
    LEFT JOIN booking_pages p ON p.id = ${type?.pageId ?? null} WHERE u.id = ${m.organizerId}`
  return { m, type, host }
}

export async function rescheduleBooking(token: string, start: Date, g: Provider = defaultProvider, now = new Date()) {
  const { m, type, host } = await changeable(token, now)
  if (m.clientReschedules >= MAX_RESCHEDULES) throw new ValidationError({ form: RESCHEDULE_LIMIT })
  if (!type) throw new ValidationError({ form: 'This meeting type no longer exists. Please contact the organizer.' })
  if (isNaN(start.getTime())) throw new ValidationError({ start: 'Please pick a time.' })
  await assertBookable(host, { ...type, active: true, durationMin: lengthMin(m) }, start, g, now, { start: m.startsAt, end: m.endsAt })
  const end = new Date(start.getTime() + (m.endsAt.getTime() - m.startsAt.getTime()))
  spendBudget(m.organizerId, now)

  try {
    await sql`UPDATE meetings SET starts_at = ${start}, ends_at = ${end}, status = 'rescheduled', sequence = sequence + 1,
      client_reschedules = client_reschedules + 1 WHERE id = ${m.id}`
  } catch (e) {
    if (isOverlap(e)) throw new SlotTakenError()
    throw e
  }
  try {
    await g.updateEvent(m.organizerId, m.googleEventId, {
      title: m.title, description: m.description, start, end, timezone: m.timezone, attendees: m.attendees, recurrence: null,
    })
  } catch (e) {
    // put the old time back so the DB keeps matching Google
    await sql`UPDATE meetings SET starts_at = ${m.startsAt}, ends_at = ${m.endsAt}, status = ${m.status}, sequence = ${m.sequence},
      client_reschedules = ${m.clientReschedules} WHERE id = ${m.id}`
    await noteAuth(m.organizerId, e).catch(() => {})
    throw e
  }
  const meeting = (await loadMeeting(m.id))!
  const emailError = await email(g, meeting, 'update', meeting.attendees)
  await notifyOrganizer(g, meeting, `Rescheduled by client: ${m.title}`,
    `${m.bookerName} <${m.bookerEmail}> moved “${m.title}”.\n\nWas: ${formatRange(m.startsAt, m.endsAt, host.timezone)}\nNow: ${formatRange(start, end, host.timezone)}\n`)
  return { meeting, emailError }
}

export async function cancelBooking(token: string, reason: string, g: Provider = defaultProvider, now = new Date()) {
  const { m, host } = await changeable(token, now)
  const why = reason.trim().slice(0, 1000)
  spendBudget(m.organizerId, now)
  try {
    await g.cancelEvent(m.organizerId, m.googleEventId, why || undefined)
  } catch (e) {
    await noteAuth(m.organizerId, e).catch(() => {})
    throw e
  }
  await sql`UPDATE meetings SET status = 'cancelled', cancel_reason = ${why || null}, sequence = sequence + 1 WHERE id = ${m.id}`
  const meeting = (await loadMeeting(m.id))!
  const emailError = await email(g, meeting, 'cancel', meeting.attendees)
  await notifyOrganizer(g, meeting, `Cancelled by client: ${m.title}`,
    `${m.bookerName} <${m.bookerEmail}> cancelled “${m.title}” (${formatRange(m.startsAt, m.endsAt, host.timezone)}).\n${why ? `\nReason: ${why}\n` : ''}`)
  return { meeting, emailError }
}

/** A crash between claiming a booking and creating its calendar event leaves a meeting with no event that still blocks the time; the sync loop drops those.
 *  shortcut: if the event was created but its id never saved, that event stays in the host's calendar only; rare enough not to chase. */
export async function sweepUnfinishedBookings(now = new Date()): Promise<number> {
  const gone = await sql`DELETE FROM meetings WHERE source = 'booking' AND google_event_id = '' AND created_at < ${new Date(now.getTime() - 15 * 60_000)} RETURNING id`
  for (const { id } of gone) console.error(`meeting ${id}: booking never got a calendar event; removed`)
  return gone.length
}
