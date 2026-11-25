import { sql } from './db'
import { provider as defaultProvider, ProviderAuthError, type EventState, type Provider } from './provider'
import { lastEnd, recordGoogleError } from './meetings'
import { parseRrule, seriesEnd } from './recurrence'
import { LIMITS } from './limits'
import { sweepUnfinishedBookings } from './booking'
import type { Listing } from './calendar'

type Row = { id: number; organizerId: number; googleEventId: string; title: string; startsAt: Date; endsAt: Date; timezone: string; recurrence: string | null }

/**
 * Re-reads every active app-created event from Google and copies over time changes and deletions made directly in
 * Google Calendar. Sends no emails. Records per-user errors (e.g. revoked access) and clears them on success.
 * shortcut: a series is compared as a whole; single moved/cancelled occurrences stay in Google only. Read event instances if that matters.
 */
export async function syncAll(g: Provider = defaultProvider, now = new Date(), listed = new Map<number, Listing>()) {
  const rows = await sql<Row[]>`
    SELECT m.id, m.organizer_id, m.google_event_id, m.title, m.starts_at, m.ends_at, m.timezone, m.recurrence
    FROM meetings m JOIN users u ON u.id = m.organizer_id
    WHERE m.status <> 'cancelled' AND m.google_event_id <> '' AND ${lastEnd} >= ${now} AND u.removed_at IS NULL`
  const byOrganizer = Map.groupBy(rows, (r) => r.organizerId)
  let changed = 0
  let asked = 0
  const failed: number[] = []

  for (const [userId, meetings] of byOrganizer) {
    try {
      const listing = listed.get(userId)
      const byId = new Map(listing?.events.map((e) => [e.eventId, e]))
      for (const m of meetings) {
        // a one-off inside the listed window is read from the listing (it lists one event per occurrence, so not series);
        // one missing from it was deleted or moved out of the window, and is asked about like any other.
        // The listing can predate an edit made in the app since, so it only ever confirms "unchanged"; a difference is asked again.
        const covered = listing && !m.recurrence && m.startsAt < listing.to && m.endsAt > listing.from
        const seen = covered ? byId.get(m.googleEventId) : undefined
        const same = seen && !seen.cancelled && seen.title === m.title && seen.start.getTime() === m.startsAt.getTime() && seen.end.getTime() === m.endsAt.getTime()
        let ev: EventState | null | undefined = same ? seen : undefined
        if (!ev) {
          asked++
          ev = await g.getEvent(userId, m.googleEventId)
        }
        if (!ev || ev.cancelled) {
          await sql`UPDATE meetings SET status = 'cancelled', sequence = sequence + 1 WHERE id = ${m.id}`
          changed++
          continue
        }
        const moved = ev.start.getTime() !== m.startsAt.getTime() || ev.end.getTime() !== m.endsAt.getTime()
        if (moved || ev.title !== m.title) {
          const r = parseRrule(m.recurrence)
          // keep our SEQUENCE ahead of Google's, so later update emails aren't ignored as stale
          await sql`
            UPDATE meetings SET title = ${ev.title || m.title}, starts_at = ${ev.start}, ends_at = ${ev.end},
              series_ends_at = ${r ? seriesEnd(ev.start, ev.end, m.timezone, r) : null},
              status = ${moved ? sql`'rescheduled'` : sql`status`}, sequence = sequence + 1
            WHERE id = ${m.id}`
          changed++
        }
      }
      await sql`UPDATE users SET sync_error = NULL, sync_error_at = NULL WHERE id = ${userId} AND sync_error IS NOT NULL`
    } catch (e) {
      console.error(`sync for user ${userId} failed`, e)
      // only lost access is the user's to fix; an outage or a network blip just waits for the next run
      if (e instanceof ProviderAuthError) await recordGoogleError(userId, e)
      failed.push(userId)
    }
  }
  return { checked: rows.length, changed, failed, asked }
}

const INTERVAL = LIMITS.SYNC_MINUTES * 60_000

const LOCK = 7_340_212 // any constant, unlike the migration lock in db/migrate.mjs

/** Runs `fn` unless another process (e.g. the old container during a deploy) holds the lock; the lock dies with its connection. */
export async function exclusively(fn: () => Promise<void>): Promise<boolean> {
  const conn = await sql.reserve()
  try {
    const [{ locked }] = await conn<{ locked: boolean }[]>`SELECT pg_try_advisory_lock(${LOCK}) AS locked`
    if (!locked) return false
    try {
      await fn()
    } finally {
      await conn`SELECT pg_advisory_unlock(${LOCK})`
    }
    return true
  } finally {
    conn.release()
  }
}

/** Starts the periodic sync in this server process. Overlapping runs, here or in another process, are skipped. */
export function startSyncLoop() {
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      if (!(await exclusively(work))) console.log('calendar sync skipped: another process is running it')
    } catch (e) {
      console.error('calendar sync lock failed', e)
    } finally {
      running = false
    }
  }
  const work = async () => {
    await sweepUnfinishedBookings().catch((e) => console.error('booking sweep crashed', e))
    // everyone's calendar for the window, for the meeting list; syncAll then checks the app's meetings against the same listing
    let listed: Map<number, Listing> | undefined
    try {
      const { syncCalendars } = await import('./calendar')
      const r = await syncCalendars()
      listed = r.listed
      if (r.failed.length) console.log('calendar events sync', { users: r.users, failed: r.failed })
    } catch (e) {
      console.error('calendar events sync crashed', e)
    }
    try {
      const r = await syncAll(defaultProvider, new Date(), listed)
      if (r.changed || r.failed.length) console.log('calendar sync', r)
    } catch (e) {
      console.error('calendar sync crashed', e)
    }
    // after the sync, so reminders and digests see times moved in Google Calendar
    try {
      const { sendDigests, sendReminders } = await import('./notify')
      const [reminders, digests] = [await sendReminders(), await sendDigests()]
      if (reminders || digests) console.log('notifications', { reminders, digests })
    } catch (e) {
      console.error('notifications crashed', e)
    }
  }
  setTimeout(tick, 30_000)
  setInterval(tick, INTERVAL)
}
