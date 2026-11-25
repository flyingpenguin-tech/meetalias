import { sql } from './db'
import { provider as defaultProvider, ProviderAuthError, type CalendarEvent, type Provider } from './provider'
import { recordGoogleError } from './meetings'
import { zonedToUtc } from './time'

// Each person's own calendar events that weren't made in the app, copied into calendar_events by the sync loop.
const DAY = 864e5
export const PAST_DAYS = 30
export const AHEAD_DAYS = 90

/** A stored calendar event as the meeting list shows it. */
export type CalendarItem = {
  calendarId: string
  eventId: string
  icalUid: string
  title: string
  startsAt: Date
  endsAt: Date
  allDay: boolean
  location: string
  videoUrl: string
  openUrl: string
}

// links come from calendar data anyone can put in an invite: only https ever becomes an href
const https = (u: string) => (/^https:\/\//i.test(u) ? u.slice(0, 2000) : '')
const midnight = (d: Date, tz: string) => zonedToUtc(`${d.toISOString().slice(0, 10)}T00:00`, tz) ?? d

/** What one user's calendar listing returned; syncAll checks the app's own meetings against it instead of asking per meeting. */
export type Listing = { from: Date; to: Date; events: CalendarEvent[] }

/** Re-reads one user's calendar for the window and replaces what's stored for it. Null when the provider can't list. */
export async function syncUserCalendar(g: Provider, user: { id: number; timezone: string }, now = new Date(), calendarId = 'primary'): Promise<Listing | null> {
  if (!g.listEvents) return null
  const from = new Date(now.getTime() - PAST_DAYS * DAY)
  const to = new Date(now.getTime() + AHEAD_DAYS * DAY)
  const events = await g.listEvents(user.id, calendarId, from, to)
  // the app's own events (a series' occurrences share its iCalUID) are already in the list as meetings
  const mine = await sql<{ googleEventId: string; icalUid: string }[]>`SELECT google_event_id, ical_uid FROM meetings WHERE organizer_id = ${user.id}`
  const own = new Set(mine.flatMap((m) => [m.googleEventId, m.icalUid]).filter(Boolean))
  const keep = (e: CalendarEvent) => !e.cancelled && !e.declined && !own.has(e.eventId) && !own.has(e.icalUid)
  const rows = events.filter(keep).map((e) => ({
    user_id: user.id,
    calendar_id: calendarId,
    event_id: e.eventId,
    ical_uid: e.icalUid,
    title: e.title.slice(0, 500),
    starts_at: e.allDay ? midnight(e.start, user.timezone) : e.start,
    ends_at: e.allDay ? midnight(e.end, user.timezone) : e.end,
    all_day: e.allDay,
    location: e.location.slice(0, 500),
    video_url: https(e.videoUrl),
    open_url: https(e.openUrl),
  }))
  // whatever the provider no longer lists (deleted, cancelled, moved away) goes with the old copy
  await sql.begin(async (tx) => {
    await tx`DELETE FROM calendar_events WHERE user_id = ${user.id} AND calendar_id = ${calendarId}`
    for (let i = 0; i < rows.length; i += 1000) await tx`INSERT INTO calendar_events ${tx(rows.slice(i, i + 1000))} ON CONFLICT DO NOTHING`
  })
  return { from, to, events }
}

/** Every active user's primary calendar, one user at a time; one failing user doesn't stop the others. `listed`: each synced user's listing. */
export async function syncCalendars(g: Provider = defaultProvider, now = new Date()) {
  await sql`DELETE FROM calendar_events WHERE ends_at < ${new Date(now.getTime() - PAST_DAYS * DAY)} OR starts_at > ${new Date(now.getTime() + AHEAD_DAYS * DAY)}`
  const users = await sql<{ id: number; timezone: string }[]>`SELECT id, timezone FROM users WHERE refresh_token IS NOT NULL AND removed_at IS NULL ORDER BY id`
  const failed: number[] = []
  const listed = new Map<number, Listing>()
  for (const u of users) {
    const r = await syncOrRecord(g, u, now)
    if (r === false) failed.push(u.id)
    else if (r) listed.set(u.id, r)
  }
  return { users: users.length, failed, listed }
}

/** One user's sync: their listing (null if the provider can't list), or false if it failed (logged, or recorded as a lost Google/Microsoft connection). */
async function syncOrRecord(g: Provider, u: { id: number; timezone: string }, now: Date): Promise<Listing | null | false> {
  try {
    return await syncUserCalendar(g, u, now)
  } catch (e) {
    if (e instanceof ProviderAuthError) {
      // access is gone: what's stored can't be kept current, so it isn't shown as if it were
      await sql`DELETE FROM calendar_events WHERE user_id = ${u.id}`
      await recordGoogleError(u.id, e)
    } else console.error(`calendar sync for user ${u.id} failed`, e)
    return false
  }
}

/** Right after sign-in, so the list isn't empty until the next sync loop: waits at most `waitMs`, the rest goes on in the background. */
export async function syncAfterSignIn(userId: number, g: Provider = defaultProvider, waitMs = 3000) {
  const [u] = await sql<{ id: number; timezone: string }[]>`SELECT id, timezone FROM users WHERE id = ${userId} AND refresh_token IS NOT NULL AND removed_at IS NULL`
  if (!u) return
  await Promise.race([syncOrRecord(g, u, new Date()), new Promise((r) => setTimeout(r, waitMs))])
}

/** The user's own stored calendar events for the meeting list: upcoming = not over yet (soonest first), past = newest first. */
export async function listCalendarItems(userId: number, view: 'upcoming' | 'past', now = new Date()): Promise<CalendarItem[]> {
  return sql<CalendarItem[]>`
    SELECT calendar_id, event_id, ical_uid, title, starts_at, ends_at, all_day, location, video_url, open_url FROM calendar_events
    WHERE user_id = ${userId} AND ${view === 'upcoming' ? sql`ends_at >= ${now}` : sql`ends_at < ${now}`}
    ORDER BY starts_at ${view === 'upcoming' ? sql`ASC` : sql`DESC`}`
}

/** The user's own stored calendar events overlapping [from, to), in time order. */
export async function listCalendarItemsBetween(userId: number, from: Date, to: Date): Promise<CalendarItem[]> {
  return sql<CalendarItem[]>`
    SELECT calendar_id, event_id, ical_uid, title, starts_at, ends_at, all_day, location, video_url, open_url FROM calendar_events
    WHERE user_id = ${userId} AND starts_at < ${to} AND ends_at > ${from}
    ORDER BY starts_at
    LIMIT 1000`
}

/** Calendar events are only ever their owner's: never in another person's view (admins), and they have no client. */
export const showsOwnCalendar = (user: { id: number; isAdmin: boolean }, filter: { clientId?: number; organizerId?: number }) =>
  !filter.clientId && (!user.isAdmin || !filter.organizerId || filter.organizerId === user.id)

type Timed = { status: string; icalUid: string; next: { start: Date } | null }
/**
 * What's coming, wherever it was made, soonest first: live app meetings and timed calendar events. A calendar event
 * that is an app meeting already in `meetings` (a colleague's, which an admin sees) is left out; so are all-day events.
 */
export function upcomingTimeline<M extends Timed>(meetings: M[], events: CalendarItem[]) {
  const shown = new Set(meetings.map((m) => m.icalUid).filter(Boolean))
  return [
    ...meetings.filter((m) => m.status !== 'cancelled' && m.next).map((m) => ({ start: m.next!.start, meeting: m, event: undefined })),
    ...events.filter((e) => !e.allDay && !(e.icalUid && shown.has(e.icalUid))).map((e) => ({ start: e.startsAt, meeting: undefined, event: e })),
  ].sort((a, b) => a.start.getTime() - b.start.getTime())
}
