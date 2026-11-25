import { sql } from './db'
import { baseUrl, brand as brandOf, brandKeys, noReplyFor, type BrandKey } from './brand'
import { adminEmails, expiryWarning, secretExpiry } from './install'
import { provider as defaultProvider, type Provider } from './provider'
import { buildNoticeEmail } from './invite'
import { email, listMeetings, loadMeeting, vanityUrl } from './meetings'
import { formatRange, utcToZonedInput, zonedToUtc } from './time'

const DAY = 864e5

/**
 * Emails bookers ~24h before their meeting. Only bookings made more than a day ahead (otherwise the invite is
 * recent enough). Claimed before sending, so a crash never sends twice; a reschedule re-arms it.
 */
export async function sendReminders(g: Provider = defaultProvider, now = new Date()): Promise<number> {
  const due = await sql<{ id: number }[]>`
    UPDATE meetings SET reminded_for = starts_at
    WHERE source = 'booking' AND status <> 'cancelled' AND google_event_id <> ''
      AND starts_at > ${now} AND starts_at <= ${new Date(now.getTime() + DAY)}
      AND created_at <= starts_at - interval '24 hours'
      AND reminded_for IS DISTINCT FROM starts_at
    RETURNING id`
  for (const { id } of due) {
    const m = await loadMeeting(id)
    if (m) await email(g, m, 'reminder', m.attendees)
  }
  return due.length
}

const nextDate = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + DAY).toISOString().slice(0, 10)

/** Once a day after their chosen time (`digest_at`, local), users who opted in get today's meetings and yesterday's new bookings. Skipped when both are empty. */
export async function sendDigests(g: Provider = defaultProvider, now = new Date()): Promise<number> {
  const users = await sql<{ id: number; email: string; name: string; timezone: string; digestAt: string; digestSentOn: string | null; isAdmin: boolean }[]>`
    SELECT id, email, name, timezone, digest_at, digest_sent_on::text, is_admin FROM users WHERE digest AND refresh_token IS NOT NULL`
  // admins read it on day 30 and day 7 before the secret expires
  const expiry = await secretExpiry(now)
  const renew = expiry && (expiry.daysLeft === 30 || expiry.daysLeft === 7) ? expiryWarning(expiry) : null
  let sent = 0
  for (const u of users) {
    const local = utcToZonedInput(now, u.timezone)
    const today = local.slice(0, 10)
    if (local.slice(11, 16) < u.digestAt || u.digestSentOn === today) continue
    const [claimed] = await sql`UPDATE users SET digest_sent_on = ${today} WHERE id = ${u.id} AND digest_sent_on IS DISTINCT FROM ${today}::date RETURNING id`
    if (!claimed) continue

    const dayStart = zonedToUtc(`${today}T00:00`, u.timezone)!
    const dayEnd = zonedToUtc(`${nextDate(today)}T00:00`, u.timezone)!
    const lines: string[] = []
    let count = 0
    for (const brand of brandKeys()) {
      const user = { id: u.id, email: u.email, name: u.name, timezone: u.timezone, isAdmin: false, brand }
      const todays = (await listMeetings(user, 'upcoming', {}, dayStart)).filter((m) => m.status !== 'cancelled' && m.next && m.next.start < dayEnd)
      if (!todays.length) continue
      count += todays.length
      lines.push(brandOf(brand).name)
      for (const m of todays) {
        const who = [m.clientName, m.attendees.length ? `${m.attendees.length} guest${m.attendees.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')
        const hm = (d: Date) => utcToZonedInput(d, u.timezone).slice(11, 16)
        lines.push(`  ${hm(m.next!.start)}–${hm(m.next!.end)}  ${m.title}${who ? ` (${who})` : ''}\n    ${vanityUrl(m)}`)
      }
      lines.push('')
    }
    const booked = await sql<{ title: string; startsAt: Date; endsAt: Date; bookerName: string; bookerEmail: string; brand: BrandKey }[]>`
      SELECT title, starts_at, ends_at, booker_name, booker_email, brand FROM meetings
      WHERE organizer_id = ${u.id} AND source = 'booking' AND status <> 'cancelled' AND created_at > ${new Date(now.getTime() - DAY)}
      ORDER BY starts_at`
    const notice = renew && (u.isAdmin || adminEmails(process.env).includes(u.email)) ? `${renew}\n${baseUrl(brandKeys()[0])}/admin/google\n\n` : ''
    if (!lines.length && !booked.length && !notice) continue
    const text = [
      notice,
      lines.length ? `Today (${u.timezone})\n\n${lines.join('\n')}` : 'No meetings today.\n',
      booked.length ? `\nNew bookings in the last 24 hours\n\n${booked.map((b) => `  ${b.bookerName} <${b.bookerEmail}> · ${brandOf(b.brand).name}\n    ${formatRange(b.startsAt, b.endsAt, u.timezone)}`).join('\n')}\n` : '',
    ].join('')
    try {
      // one email covers all sites, so it comes from the default site's alias
      await g.sendEmail(u.id, buildNoticeEmail({ organizer: { email: u.email, name: u.name }, from: noReplyFor(brandKeys()[0], { email: u.email, name: u.name }), subject: count ? `Today: ${count} meeting${count === 1 ? '' : 's'}` : booked.length ? `${booked.length} new booking${booked.length === 1 ? '' : 's'}` : 'Renew the Microsoft secret', text }))
      sent++
    } catch (e) {
      console.error(`morning digest for user ${u.id} failed`, e)
    }
  }
  return sent
}
