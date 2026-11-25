import Link from 'next/link'
import { toId } from '@/lib/errors'
import { requireUser, seats } from '@/lib/session'
import { expiryWarning, secretExpiry } from '@/lib/install'
import { sql } from '@/lib/db'
import { cookies } from 'next/headers'
import { countCancelled, listMeetings, listMeetingsBetween, meetingHref, usersNeedingAttention, vanityUrl } from '@/lib/meetings'
import { brand, brandKeys, canUseBrand } from '@/lib/brand'
import { listClients } from '@/lib/clients'
import { listHolds } from '@/lib/booking'
import { MeetingList, dayLabel } from './MeetingList'
import { FilterSelect } from './FilterSelect'
import { CopyLink } from './CopyLink'
import { provider } from '@/lib/provider'
import { listCalendarItems, listCalendarItemsBetween, showsOwnCalendar, upcomingTimeline } from '@/lib/calendar'
import { isRange, periodOf, RANGE_COOKIE, RANGES, todayIn, validDate } from '@/lib/period'
import { RangeTabs } from './RangeTabs'
import { PeriodPicker } from './PeriodPicker'
import { deleteCancelledAction, instantMeetingAction } from './actions'
import { InstantForm } from './InstantForm'
import { Popover } from './ui'
import { ConfirmButton } from './ConfirmButton'
import { NOTICES } from './notices'

function greeting(tz: string, now: Date) {
  const h = Number(now.toLocaleString('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }))
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

function relative(d: Date, now: Date) {
  const min = Math.round((d.getTime() - now.getTime()) / 60_000)
  if (min <= 0) return 'happening now'
  if (min < 60) return `in ${min} min`
  if (min < 24 * 60) return `in ${Math.round(min / 60)} h`
  const days = Math.round(min / 1440)
  return `in ${days} day${days === 1 ? '' : 's'}`
}

export default async function Home({ searchParams }: { searchParams: Promise<{ range?: string; date?: string; client?: string; organizer?: string; site?: string; notice?: string }> }) {
  const user = await requireUser()
  const sp = await searchParams
  const now = new Date()
  // Day / Week / Month, stepped with ◀ ▶; the last choice is remembered (RangeTabs), Week by default
  const saved = (await cookies()).get(RANGE_COOKIE)?.value
  const range = isRange(sp.range) ? sp.range : isRange(saved) ? saved : 'week'
  const todayDate = todayIn(user.timezone, now)
  const date = validDate(sp.date) ?? todayDate
  const period = periodOf(range, date, user.timezone)
  // every site this person can use, in one list; colour-coded when there is more than one
  const sites = brandKeys().filter((b) => canUseBrand(user.email, b))
  const site = sites.find((b) => b === sp.site)
  const filter = { clientId: toId(sp.client) ?? undefined, organizerId: toId(sp.organizer) ?? undefined, brands: site ? [site] : sites }
  const own = showsOwnCalendar(user, filter)
  const [cancelledCount, meetings, upcoming, holds, clients, staff, attention, seat, aliases, expiry, calendar, calendarAhead] = await Promise.all([
    countCancelled(user, filter),
    listMeetingsBetween(user, filter, period.from, period.to),
    // Next up and the counters are always counted from now, whatever period is shown
    listMeetings(user, 'upcoming', filter, now),
    // holds have no client yet, so a client filter hides them
    !filter.clientId ? listHolds(filter.brands, user.isAdmin ? (filter.organizerId ?? null) : user.id, now) : [],
    listClients(user.brand),
    user.isAdmin ? sql<{ id: number; email: string }[]>`SELECT id, email FROM users ORDER BY email` : [],
    user.isAdmin ? usersNeedingAttention() : [],
    user.isAdmin ? seats() : null,
    user.isAdmin ? sql<{ domain: string; address: string }[]>`SELECT domain, address FROM alias_warnings ORDER BY domain` : [],
    user.isAdmin ? secretExpiry(now).then(expiryWarning) : null,
    own ? listCalendarItemsBetween(user.id, period.from, period.to) : [],
    own ? listCalendarItems(user.id, 'upcoming', now) : [],
  ])
  // a colleague's app meeting this person is invited to is in the list already (admins see everyone's)
  const shown = new Set(meetings.map((m) => m.icalUid).filter(Boolean))
  const events = calendar.filter((e) => !e.icalUid || !shown.has(e.icalUid))
  const href = (r: string, d: string) => `/?${new URLSearchParams({ range: r, ...(d !== todayDate && { date: d }), ...(sp.client && { client: sp.client }), ...(sp.organizer && { organizer: sp.organizer }), ...(site && { site }) })}`
  const live = upcomingTimeline(upcoming, calendarAhead)
  const shownHolds = holds.filter((h) => h.startsAt < period.to && h.endsAt > period.from)
  const next = live[0]
  const today = live.filter((c) => dayLabel(c.start, user.timezone, now) === 'Today').length
  const week = live.filter((c) => c.start.getTime() < now.getTime() + 7 * 864e5).length
  const firstName = (user.name || user.email).split(/[\s@.]/)[0]

  return (
    <>
      <div className="page-head">
        <div>
          <p className="eyebrow">{greeting(user.timezone, now)}, {firstName[0].toUpperCase() + firstName.slice(1)}</p>
          <h1>{user.isAdmin ? 'All meetings' : 'My meetings'}</h1>
        </div>
        <div className="row">
          <Popover label="Instant meeting" title="Instant meeting" summaryClass="button secondary"><InstantForm action={instantMeetingAction} /></Popover>
          <Link className="button" href="/new">New meeting</Link>
        </div>
      </div>

      {NOTICES[sp.notice ?? ''] && <p className="notice" role="status">{NOTICES[sp.notice ?? '']}</p>}

      {seat?.max && seat.used > seat.max && (
        <div className="notice warn" role="alert">
          <strong>Over your plan:</strong> {seat.used} people use MeetAlias, and your plan covers {seat.max}. Remove people who no longer need it in <Link href="/profile#team">Profile → Team access</Link>, or upgrade your plan.
        </div>
      )}

      {expiry && (
        <div className="notice warn" role="alert">
          <strong>Renew the Microsoft secret:</strong> {expiry} <Link href="/admin/google">Open the Microsoft connection</Link>
        </div>
      )}

      {aliases.length > 0 && (
        <div className="notice warn" role="alert">
          <strong>Emails sent from the wrong address:</strong> Exchange refused to send as {aliases.map((a) => a.address).join(', ')}, so those emails went out from the person’s own address.
          Ask your Microsoft 365 admin to turn on sending from aliases (<code>Set-OrganizationConfig -SendFromAliasEnabled $true</code> in Exchange Online PowerShell), or to add the address as an alias of each person’s mailbox. This warning goes away once an email from that domain is sent as the alias.
        </div>
      )}

      {attention.length > 0 && (
        <div className="notice warn" role="alert">
          <strong>Needs attention:</strong> these people’s {provider.words.name} access is broken, so their meetings can’t sync or be changed until they sign in again.
          <ul>
            {attention.map((a) => (
              <li key={a.id}>
                <Link href={`/?organizer=${a.id}`}>{a.email}</Link> — {a.upcoming} upcoming meeting{a.upcoming === 1 ? '' : 's'} ({a.syncError})
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="overview">
          {next?.meeting ? (
            <div className="next-up">
              <span className="eyebrow">Next up · {relative(next.start, now)}{sites.length > 1 && <span className="site-tag" style={{ '--site': brand(next.meeting.brand).color } as React.CSSProperties}>{brand(next.meeting.brand).name}</span>}</span>
              <Link href={meetingHref(next.meeting, user.brand)} className="next-title">{next.meeting.title}</Link>
              <span className="next-when">
                {dayLabel(next.start, user.timezone, now)}, {next.start.toLocaleTimeString('en-GB', { timeZone: user.timezone, hour: '2-digit', minute: '2-digit' })}
                {next.meeting.clientName && ` · ${next.meeting.clientName}`}
              </span>
              <div className="row">
                <a className="button light" href={vanityUrl(next.meeting)}>Join meeting</a>
                <CopyLink url={vanityUrl(next.meeting)} />
              </div>
            </div>
          ) : next?.event ? (
            <div className="next-up">
              <span className="eyebrow">Next up · {relative(next.start, now)} · from {provider.words.calendar}</span>
              {next.event.openUrl
                ? <a href={next.event.openUrl} target="_blank" rel="noopener noreferrer" className="next-title">{next.event.title || 'Busy'}</a>
                : <span className="next-title">{next.event.title || 'Busy'}</span>}
              <span className="next-when">
                {dayLabel(next.start, user.timezone, now)}, {next.start.toLocaleTimeString('en-GB', { timeZone: user.timezone, hour: '2-digit', minute: '2-digit' })}
                {next.event.location && ` · ${next.event.location}`}
              </span>
              {next.event.videoUrl && <div className="row"><a className="button light" href={next.event.videoUrl} target="_blank" rel="noopener noreferrer">Join meeting</a></div>}
            </div>
          ) : (
            <div className="next-up quiet">
              <span className="eyebrow">Next up</span>
              <span className="next-title">Nothing scheduled</span>
              <span className="next-when">Your calendar is clear.</span>
            </div>
          )}
          <div className="tile"><strong>{today}</strong><span>today</span></div>
          <div className="tile"><strong>{week}</strong><span>next 7 days</span></div>
          <div className="tile"><strong>{live.length}</strong><span>upcoming</span></div>
        </div>

      <div className="toolbar">
        <div className="period">
          <RangeTabs current={range} hrefs={Object.fromEntries(RANGES.map((r) => [r, href(r, date)])) as Record<(typeof RANGES)[number], string>} />
          <PeriodPicker range={range} date={date} today={todayDate} label={period.label}
            keep={{ ...(sp.client && { client: sp.client }), ...(sp.organizer && { organizer: sp.organizer }), ...(site && { site }) }} />
        </div>
        <form className="filters" aria-label="Filter meetings">
          <input type="hidden" name="range" value={range} />
          {date !== todayDate && <input type="hidden" name="date" value={date} />}
          {sites.length > 1 && (
            <FilterSelect name="site" defaultValue={site ?? ''} aria-label="Site">
              <option value="">All sites</option>
              {sites.map((b) => <option key={b} value={b}>{brand(b).name}</option>)}
            </FilterSelect>
          )}
          <FilterSelect name="client" defaultValue={sp.client ?? ''} aria-label="Client">
            <option value="">All clients</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </FilterSelect>
          {user.isAdmin && (
            <FilterSelect name="organizer" defaultValue={sp.organizer ?? ''} aria-label="Employee">
              <option value="">Everyone</option>
              {staff.map((s) => <option key={s.id} value={s.id}>{s.email}</option>)}
            </FilterSelect>
          )}
          <noscript><button type="submit" className="secondary">Filter</button></noscript>
        </form>
      </div>
      <MeetingList meetings={meetings} holds={shownHolds} events={events} foldBefore={todayDate} user={user} showSite={sites.length > 1} empty={<>Nothing in this period. <Link href="/new">Create a meeting</Link>.</>} />
      {cancelledCount > 0 && (
        <form className="clear-cancelled" action={deleteCancelledAction.bind(null, { site, organizer: sp.organizer })}>
          <ConfirmButton className="link danger" confirm="Delete" message={`Delete all ${cancelledCount} cancelled meetings? They're already cancelled; this removes them from the app.`}>
            Delete all cancelled ({cancelledCount})
          </ConfirmButton>
        </form>
      )}
    </>
  )
}
