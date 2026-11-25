import { sql } from '@/lib/db'
import { bookingByToken, lockedReason, MAX_RESCHEDULES, RESCHEDULE_LIMIT } from '@/lib/booking'
import { bookerTitle, manageUrl, vanityUrl } from '@/lib/meetings'
import { requestBrand } from '@/lib/brand'
import { redirect } from 'next/navigation'
import { formatRange } from '@/lib/time'
import { cancelBookingAction, rescheduleAction } from '../../book-actions'
import { SlotPicker } from '../../SlotPicker'
import { CancelBookingForm } from './CancelBookingForm'

export default async function ManageBooking({ params, searchParams }: {
  params: Promise<{ token: string }>
  searchParams: Promise<{ booked?: string; rescheduled?: string; cancelled?: string }>
}) {
  const { token } = await params
  const sp = await searchParams
  const m = await bookingByToken(token)
  if (!m) {
    return (
      <div className="message">
        <div className="message-icon" aria-hidden="true">🔗</div>
        <h1>Link not valid</h1>
        <p className="muted">This booking link is not valid. Please use the link from your latest email, or contact the organizer.</p>
      </div>
    )
  }
  if (m.brand !== (await requestBrand())) redirect(manageUrl(m)!)
  const locked = lockedReason(m)
  const [book] = m.meetingTypeId
    ? await sql<{ handle: string; slug: string }[]>`SELECT p.handle, t.slug FROM meeting_types t JOIN booking_pages p ON p.id = t.page_id WHERE t.id = ${m.meetingTypeId}`
    : []
  const tz = m.bookerTimezone ?? m.timezone
  const host = m.organizerName || m.organizerEmail
  const done = sp.booked ? ['You’re booked!', `A calendar invitation with the meeting link is on its way to ${m.bookerEmail}.`]
    : sp.rescheduled ? ['Moved!', 'We’ve emailed you the new time.']
    : sp.cancelled ? ['Cancelled', `We’ve let ${host} know.`] : null
  return (
    <div className="bk bk-narrow bk-confirm-page">
      <section className="bk-main">
        {done && (
          <div className={`bk-done${sp.cancelled ? ' off' : ''}`} role="status">
            <div className="bk-check" aria-hidden="true">{sp.cancelled ? '✕' : '✓'}</div>
            <h1>{done[0]}</h1>
            <p className="muted">{done[1]}</p>
          </div>
        )}
        <div className="bk-summary">
          {!done && <h1>{bookerTitle(m)}</h1>}
          {done && <h2>{bookerTitle(m)}</h2>}
          <ul className="bk-facts">
            <li><span aria-hidden="true">📅</span> {formatRange(m.startsAt, m.endsAt, tz)}</li>
            <li><span aria-hidden="true">👤</span> With {host}</li>
            {locked ? <li className="muted">{locked}</li> : <li><span aria-hidden="true">🎥</span> <a href={vanityUrl(m)}>{vanityUrl(m)}</a></li>}
          </ul>
        </div>
        {!locked && (
          <details className="bk-manage" open={!done}>
            <summary>Need to change plans?</summary>
            {m.clientReschedules >= MAX_RESCHEDULES ? <p className="muted">{RESCHEDULE_LIMIT}</p> : book?.handle && (
              <>
                <h3>Pick a new time</h3>
                <div className="bk-inline">
                  <SlotPicker handle={book.handle} typeSlug={book.slug} durationMin={Math.round((m.endsAt.getTime() - m.startsAt.getTime()) / 60_000)} mode="reschedule" token={token} action={rescheduleAction.bind(null, token)} />
                </div>
              </>
            )}
            <h3>Or cancel</h3>
            <CancelBookingForm action={cancelBookingAction.bind(null, token)} />
          </details>
        )}
      </section>
    </div>
  )
}
