import { randomBytes } from 'node:crypto'
import { formatRange, offsetAt, utcToZonedInput } from './time'
import { describeRepeat, parseRrule } from './recurrence'

/** `reminder` is a plain email (no calendar card): the event is already in the guest's calendar. */
export type InviteKind = 'invite' | 'update' | 'cancel' | 'reminder'

export type InviteMeeting = {
  icalUid: string
  sequence: number
  title: string
  description: string
  startsAt: Date
  endsAt: Date
  timezone: string
  vanityUrl: string
  recurrence?: string | null
  /** Client self-service link (public bookings). */
  manageUrl?: string | null
}

type Person = { email: string; name: string }

const icsDate = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
const icsLocal = (d: Date, tz: string) => utcToZonedInput(d, tz).replace(/[-:]/g, '') + '00'
// RFC 5545 TEXT: escape \ ; , and every newline form; other control characters are dropped
const icsText = (s: string) =>
  s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n').replace(/[\x00-\x1f\x7f]/g, '')
// parameter values (CN=) can't be escaped, only quoted: drop quotes and control characters
const icsParam = (s: string) => `"${s.replace(/["\x00-\x1f\x7f]/g, '')}"`

// RFC 5545: lines over 75 octets are folded with CRLF + space
function fold(line: string): string {
  const out: string[] = []
  let cur = ''
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > (out.length ? 74 : 75)) {
      out.push(cur)
      cur = ''
    }
    cur += ch
  }
  out.push(cur)
  return out.join('\r\n ')
}

const pad = (n: number) => String(n).padStart(2, '0')
const icsOffset = (ms: number) => {
  const min = Math.round(ms / 60_000)
  return `${min < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(min) / 60))}${pad(Math.abs(min) % 60)}`
}
const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']

/** Day of month of the `n`th (or last, n = -1) weekday `wd` in month `m` (1-12). */
function nthWeekday(y: number, m: number, wd: number, n: number) {
  if (n > 0) return 1 + ((wd - new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 7) % 7) + (n - 1) * 7
  const last = new Date(Date.UTC(y, m, 0))
  return last.getUTCDate() - ((last.getUTCDay() - wd + 7) % 7)
}

/**
 * RFC 5545 VTIMEZONE for `tz`, as yearly rules ("last Sunday of March") read from the DST switches in `year`.
 * shortcut: zones whose switches aren't an nth weekday (Iran, Morocco) get an approximate rule; fine for the zones clients use.
 */
export function vtimezone(tz: string, year: number): string[] {
  const off = (t: number) => offsetAt(t, tz)
  const switches: { at: number; from: number; to: number }[] = []
  for (let t = Date.UTC(year, 0, 1); t < Date.UTC(year + 1, 0, 1); t += 864e5) {
    if (off(t) === off(t + 864e5)) continue
    // zones switch at most once a day: narrow it down to the minute
    let lo = t / 60_000, hi = lo + 1440
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2)
      if (off(mid * 60_000) === off(t)) lo = mid
      else hi = mid
    }
    switches.push({ at: hi * 60_000, from: off(t), to: off(hi * 60_000) })
  }
  const block = (kind: string, start: string, from: number, to: number, rule?: string) =>
    [`BEGIN:${kind}`, `DTSTART:${start}`, `TZOFFSETFROM:${icsOffset(from)}`, `TZOFFSETTO:${icsOffset(to)}`, ...(rule ? [rule] : []), `END:${kind}`]
  const fixed = off(Date.UTC(year, 0, 1))
  const parts = switches.length
    ? switches.flatMap((s) => {
        // DTSTART is the wall-clock time of the switch, before it happens
        const local = new Date(s.at + s.from)
        const m = local.getUTCMonth() + 1
        const wd = local.getUTCDay()
        const n = local.getUTCDate() + 7 > new Date(Date.UTC(year, m, 0)).getUTCDate() ? -1 : Math.ceil(local.getUTCDate() / 7)
        const start = `1970${pad(m)}${pad(nthWeekday(1970, m, wd, n))}T${pad(local.getUTCHours())}${pad(local.getUTCMinutes())}00`
        return block(s.to > s.from ? 'DAYLIGHT' : 'STANDARD', start, s.from, s.to, `RRULE:FREQ=YEARLY;BYMONTH=${m};BYDAY=${n}${DAYS[wd]}`)
      })
    : block('STANDARD', '19700101T000000', fixed, fixed)
  return ['BEGIN:VTIMEZONE', `TZID:${tz}`, ...parts, 'END:VTIMEZONE']
}

export function buildIcs(m: InviteMeeting, organizer: Person, attendees: string[], kind: InviteKind): string {
  const method = kind === 'cancel' ? 'CANCEL' : 'REQUEST'
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//MeetAlias//MeetAlias//EN',
    'CALSCALE:GREGORIAN',
    `METHOD:${method}`,
    // RFC 5545 needs a VTIMEZONE for every TZID used; Outlook shows wrong times without one
    ...(m.recurrence ? vtimezone(m.timezone, m.startsAt.getUTCFullYear()) : []),
    'BEGIN:VEVENT',
    // Google's iCalUID, so calendars merge this with the Google event instead of duplicating it
    `UID:${m.icalUid}`,
    `SEQUENCE:${m.sequence}`,
    `DTSTAMP:${icsDate(new Date())}`,
    // a series must repeat in local time, or every occurrence shifts an hour after a DST switch; a one-off is exact in UTC
    ...(m.recurrence
      ? [`DTSTART;TZID=${m.timezone}:${icsLocal(m.startsAt, m.timezone)}`, `DTEND;TZID=${m.timezone}:${icsLocal(m.endsAt, m.timezone)}`, m.recurrence]
      : [`DTSTART:${icsDate(m.startsAt)}`, `DTEND:${icsDate(m.endsAt)}`]),
    `SUMMARY:${icsText(m.title)}`,
    `DESCRIPTION:${icsText(`${m.description ? m.description + '\n\n' : ''}Join: ${m.vanityUrl}`)}`,
    `LOCATION:${icsText(m.vanityUrl)}`,
    `URL:${m.vanityUrl}`,
    `ORGANIZER;CN=${icsParam(organizer.name || organizer.email)}:mailto:${organizer.email}`,
    ...attendees.map((a) => `ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${a}`),
    `STATUS:${kind === 'cancel' ? 'CANCELLED' : 'CONFIRMED'}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ]
  return lines.map(fold).join('\r\n') + '\r\n'
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const header = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`)
// a plain name goes in quotes: unquoted, a comma ("Acme, Inc.") would split it into two addresses
const address = (p: Person) => {
  const name = p.name.replace(/["\\]/g, '')
  return name ? `${/^[\x20-\x7e]*$/.test(name) ? `"${name}"` : header(name)} <${p.email}>` : p.email
}
const b64 = (s: string) => Buffer.from(s).toString('base64').replace(/.{76}/g, '$&\r\n')

const HEADLINE: Record<InviteKind, string> = {
  invite: 'You are invited',
  update: 'Meeting updated',
  cancel: 'Meeting cancelled',
  reminder: 'Coming up soon',
}

/** Branded invite/update/cancel email with the .ics inline (calendar card) and attached. */
export function buildInviteEmail(opts: {
  kind: InviteKind
  brandName: string
  /** The brand's accent colour, for the Join button. */
  accent?: string
  organizer: Person
  /** Sender, when not the organizer (reminders come from the site's no-reply alias). */
  from?: Person
  to: string[]
  meeting: InviteMeeting
  /** Timezone to show times in; defaults to the meeting's. */
  displayTz?: string
  /** False: a plain branded note without the calendar card, when the provider sends the real invite. */
  ics?: boolean
}): string {
  const { kind, brandName, organizer, to, meeting: m } = opts
  const repeat = describeRepeat(parseRrule(m.recurrence ?? null))
  const when = `${repeat ? `${repeat}, starting ` : ''}${formatRange(m.startsAt, m.endsAt, opts.displayTz ?? m.timezone)}`
  const manage = kind !== 'cancel' && m.manageUrl
  const subject = `${{ invite: 'Invitation', update: 'Updated', cancel: 'Cancelled', reminder: 'Reminder' }[kind]}: ${m.title} — ${when}`
  const join = kind === 'cancel' ? '' : `Join: ${m.vanityUrl}\n`
  const text = `${HEADLINE[kind]}\n\n${m.title}\n${when}\n${join}${m.description ? `\n${m.description}\n` : ''}${manage ? `\nNeed to reschedule or cancel? ${m.manageUrl}\n` : ''}\nOrganizer: ${organizer.name} <${organizer.email}>\n— ${brandName}\n`
  const html = `<!doctype html><html><body style="margin:0;background:#f4f5f7;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2330">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:12px;padding:32px">
<tr><td style="font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:#5b6475">${esc(brandName)}</td></tr>
<tr><td style="padding-top:8px;font-size:15px;color:#5b6475">${HEADLINE[kind]}</td></tr>
<tr><td style="padding-top:4px;font-size:22px;font-weight:600${kind === 'cancel' ? ';text-decoration:line-through' : ''}">${esc(m.title)}</td></tr>
<tr><td style="padding-top:12px;font-size:15px">${esc(when)}</td></tr>
${kind === 'cancel' ? '' : `<tr><td style="padding-top:24px"><a href="${esc(m.vanityUrl)}" style="display:inline-block;background:${esc(opts.accent ?? '#1d4ed8')};color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600">Join meeting</a></td></tr>
<tr><td style="padding-top:8px;font-size:13px;color:#5b6475">${esc(m.vanityUrl)}</td></tr>`}
${m.description ? `<tr><td style="padding-top:24px;font-size:15px;white-space:pre-wrap">${esc(m.description)}</td></tr>` : ''}
${manage ? `<tr><td style="padding-top:24px;font-size:14px">Need to change plans? <a href="${esc(m.manageUrl!)}">Reschedule or cancel</a></td></tr>` : ''}
<tr><td style="padding-top:24px;font-size:13px;color:#5b6475">Organizer: ${esc(organizer.name || organizer.email)} &lt;${esc(organizer.email)}&gt;</td></tr>
</table></td></tr></table></body></html>`

  const head = [`From: ${address(opts.from ?? organizer)}`, `To: ${to.join(', ')}`, `Subject: ${header(subject)}`, 'MIME-Version: 1.0']
  const part = (type: string, body: string) => [`Content-Type: ${type}`, 'Content-Transfer-Encoding: base64', '', b64(body)]
  const alt = `alt_${randomBytes(8).toString('hex')}`
  const texts = [`--${alt}`, ...part('text/plain; charset=UTF-8', text), `--${alt}`, ...part('text/html; charset=UTF-8', html)]
  if (kind === 'reminder' || opts.ics === false) return [...head, `Content-Type: multipart/alternative; boundary="${alt}"`, '', ...texts, `--${alt}--`, ''].join('\r\n')

  const ics = buildIcs(m, organizer, to, kind)
  const method = kind === 'cancel' ? 'CANCEL' : 'REQUEST'
  const mixed = `mixed_${randomBytes(8).toString('hex')}`
  return [
    ...head,
    `Content-Type: multipart/mixed; boundary="${mixed}"`,
    '',
    `--${mixed}`,
    `Content-Type: multipart/alternative; boundary="${alt}"`,
    '',
    ...texts,
    `--${alt}`,
    ...part(`text/calendar; charset=UTF-8; method=${method}`, ics),
    `--${alt}--`,
    `--${mixed}`,
    `Content-Type: application/ics; name="invite.ics"`,
    'Content-Disposition: attachment; filename="invite.ics"',
    'Content-Transfer-Encoding: base64',
    '',
    b64(ics),
    `--${mixed}--`,
    '',
  ].join('\r\n')
}

/** Plain-text note to the organizer (new booking, client rescheduled/cancelled), or from them to `to`. */
export function buildNoticeEmail(opts: { organizer: Person; from?: Person; to?: string; subject: string; text: string }): string {
  return [
    `From: ${address(opts.from ?? opts.organizer)}`,
    `To: ${opts.to ?? opts.organizer.email}`,
    `Subject: ${header(opts.subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(opts.text),
    '',
  ].join('\r\n')
}
