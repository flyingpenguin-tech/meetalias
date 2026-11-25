import Link from 'next/link'
import { meetingHref, vanityUrl, type Meeting } from '@/lib/meetings'
import { brand } from '@/lib/brand'
import { describeRepeat, parseRrule } from '@/lib/recurrence'
import type { SessionUser } from '@/lib/session'
import { CopyLink } from './CopyLink'
import { HoldActions } from './HoldActions'
import { confirmHoldAction, deleteAction, discardHoldAction } from './actions'
import { ConfirmButton } from './ConfirmButton'
import type { Hold } from '@/lib/booking'
import { provider } from '@/lib/provider'
import type { CalendarItem } from '@/lib/calendar'

/** "Today", "Tomorrow" or "Monday, 23 November" for a day in `tz`. */
export function dayLabel(d: Date, tz: string, now = new Date()) {
  const key = (x: Date) => x.toLocaleDateString('en-CA', { timeZone: tz })
  if (key(d) === key(now)) return 'Today'
  if (key(d) === key(new Date(now.getTime() + 864e5))) return 'Tomorrow'
  if (key(d) === key(new Date(now.getTime() - 864e5))) return 'Yesterday'
  const sameYear = d.toLocaleDateString('en-GB', { timeZone: tz, year: 'numeric' }) === now.toLocaleDateString('en-GB', { timeZone: tz, year: 'numeric' })
  return d.toLocaleDateString('en-GB', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', ...(!sameYear && { year: 'numeric' }) })
}

/** Meetings grouped by day, each row with its time on the left; `holds` (bookings waiting for the booker's email click) and
 *  `events` (the person's own calendar events not made here, read-only) sit at their time. `past`: newest first.
 *  Each day folds; days before `foldBefore` (YYYY-MM-DD in the person's timezone) start folded. */
export function MeetingList({ meetings, holds = [], events = [], past, foldBefore, user, empty, hideClient, showSite }: { meetings: Meeting[]; holds?: (Hold & { typeName: string })[]; events?: CalendarItem[]; past?: boolean; foldBefore?: string; user: SessionUser; empty: React.ReactNode; hideClient?: boolean; showSite?: boolean }) {
  if (!meetings.length && !holds.length && !events.length) return <div className="empty"><p className="muted">{empty}</p></div>
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: user.timezone, hour: '2-digit', minute: '2-digit' })
  type Item = Meeting | (Hold & { typeName: string; hold: true }) | (CalendarItem & { cal: true })
  const startOf = (m: Item) => ('hold' in m || 'cal' in m ? m.startsAt : (m.next?.start ?? m.startsAt))
  const items: Item[] = [...meetings, ...holds.map((h) => ({ ...h, hold: true as const })), ...events.map((e) => ({ ...e, cal: true as const }))]
  // meetings come sorted; mixed in, everything is sorted by time again
  if (holds.length || events.length) items.sort((a, b) => (startOf(a).getTime() - startOf(b).getTime()) * (past ? -1 : 1))
  const dayKey = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: user.timezone })
  const groups = new Map<string, Item[]>()
  for (const m of items) {
    const key = dayKey(startOf(m))
    groups.set(key, [...(groups.get(key) ?? []), m])
  }
  const now = new Date()
  const todayKey = dayKey(now)
  const endOf = (m: Item) => ('hold' in m || 'cal' in m ? m.endsAt : (m.next?.end ?? m.endsAt))
  const row = (m: Item) => {
    if ('cal' in m) {
      // shortcut: an all-day event spanning several days shows on its first day only; repeat it per day if people ask
      return (
        <li key={`c${m.calendarId}:${m.eventId}`} className={`mitem calendar${m.allDay ? ' allday' : ''}`}>
          <div className="mtime">
            {m.allDay ? <strong>All day</strong> : <><strong>{time.format(m.startsAt)}</strong><span>{time.format(m.endsAt)}</span></>}
          </div>
          <div className="mbody">
            <div className="mtitle">
              <strong>{m.title || 'Busy'}</strong>
              <span className="badge calendar">Calendar</span>
            </div>
            <div className="muted mmeta">
              {m.location}
              {m.location && m.openUrl && ' · '}
              {m.openUrl && <a href={m.openUrl} target="_blank" rel="noopener noreferrer">Open in {provider.words.calendar}</a>}
            </div>
          </div>
          {m.videoUrl && <div className="mact"><a href={m.videoUrl} target="_blank" rel="noopener noreferrer">Join</a></div>}
        </li>
      )
    }
    if ('hold' in m) {
      const who = `${m.bookerName} <${m.bookerEmail}>`
      return (
        <li key={`h${m.id}`} className={`mitem pending${showSite ? ' sited' : ''}`} style={showSite ? ({ '--site': brand(m.brand).color } as React.CSSProperties) : undefined}>
          <div className="mtime">
            <strong>{time.format(m.startsAt)}</strong>
            <span>{time.format(m.endsAt)}</span>
          </div>
          <div className="mbody">
            <div className="mtitle">
              <strong>{m.typeName}: {m.bookerName}</strong>
              {showSite && <span className="site-tag" style={{ '--site': brand(m.brand).color } as React.CSSProperties}>{brand(m.brand).name}</span>}
              {m.expiresAt > now ? <span className="badge pending">waiting for confirmation</span> : <span className="badge cancelled">link expired</span>}
            </div>
            <div className="muted mmeta">{m.bookerEmail} · {m.expiresAt > now ? `held until ${time.format(m.expiresAt)}` : `not confirmed by ${time.format(m.expiresAt)}; Confirm still books it if the time is free`}</div>
          </div>
          <div className="mact">
            <HoldActions confirm={confirmHoldAction.bind(null, m.id)} discard={discardHoldAction.bind(null, m.id)} label={who} />
          </div>
        </li>
      )
    }
    const repeat = parseRrule(m.recurrence)
    const when = m.next ?? { start: m.startsAt, end: m.endsAt }
    const meta = [
      !hideClient && m.clientName,
      user.isAdmin && m.organizerId !== user.id && (m.organizerName || m.organizerEmail),
      m.attendees.length ? `${m.attendees.length} guest${m.attendees.length === 1 ? '' : 's'}` : 'No guests',
    ].filter(Boolean)
    return (
      <li key={`${m.id}:${when.start.getTime()}`} className={`mitem ${m.status}${showSite ? ' sited' : ''}`} style={showSite ? ({ '--site': brand(m.brand).color } as React.CSSProperties) : undefined}>
        <div className="mtime">
          <strong>{time.format(when.start)}</strong>
          <span>{time.format(when.end)}</span>
        </div>
        <div className="mbody">
          <div className="mtitle">
            <Link href={meetingHref(m, user.brand)}><strong>{m.title}</strong></Link>
            {showSite && <span className="site-tag" style={{ '--site': brand(m.brand).color } as React.CSSProperties}>{brand(m.brand).name}</span>}
            {m.status !== 'scheduled' && <span className={`badge ${m.status}`}>{m.status}</span>}
            {repeat && <span className="badge">{describeRepeat(repeat)}</span>}
            {m.source === 'booking' && <span className="badge booked">booked</span>}
          </div>
          <div className="muted mmeta">{meta.join(' · ')}</div>
          {user.isAdmin && m.organizerSyncError && m.status !== 'cancelled' && (
            <div className="error">Organizer’s {provider.words.name} access is broken — this meeting can’t be changed until they sign in again.</div>
          )}
        </div>
        <div className="mact">
          {m.status !== 'cancelled' && endOf(m) > now && <CopyLink url={vanityUrl(m)} />}
          {/* cancelled or over: removable right here; upcoming ones from their page, where Cancel tells the guests */}
          {(m.status === 'cancelled' || endOf(m) <= now) && (
            <form action={deleteAction.bind(null, m.id)}>
              <ConfirmButton className="link danger" confirm="Delete" aria-label={`Delete ${m.title}`} title="Delete"
                message={`Delete “${m.title}”? It is removed from the app${m.status === 'cancelled' ? '' : ' and your calendar'}.`}>×</ConfirmButton>
            </form>
          )}
        </div>
      </li>
    )
  }
  // today's meetings that are over get their own folded section above Today, which keeps only what's still to come
  const sections = [...groups].flatMap(([key, items]) => {
    const label = dayLabel(startOf(items[0]), user.timezone)
    const past = key < todayKey
    const open = !(foldBefore && past)
    if (key !== todayKey) return [{ key, label, items, open, over: past }]
    const earlier = items.filter((m) => endOf(m) <= now)
    const rest = items.filter((m) => endOf(m) > now)
    return [
      ...(earlier.length ? [{ key: `${key}-earlier`, label: 'Earlier today', items: earlier, open: false, over: true }] : []),
      ...(rest.length ? [{ key, label, items: rest, open, over: false }] : []),
    ]
  })
  return (
    <div className="mgroups">
      {sections.map((g) => (
        // a native fold: no script, nothing remembered; every visit starts with past days and earlier today folded
        <details key={g.key} className="mgroup" open={g.open}>
          <summary className={`mday${g.label === 'Today' ? ' today' : ''}`}>{g.label}<span className="mcount">{g.items.length}</span></summary>
          <ul className={`mlist${g.over ? ' over' : ''}`}>{g.items.map(row)}</ul>
        </details>
      ))}
    </div>
  )
}
