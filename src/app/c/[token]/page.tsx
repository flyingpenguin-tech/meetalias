import { holdByToken } from '@/lib/booking'
import { formatRange } from '@/lib/time'
import { confirmAction } from '../../book-actions'
import { ConfirmForm } from './ConfirmForm'

export default async function ConfirmBooking({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const h = await holdByToken(token)
  if (!h) {
    return (
      <div className="message">
        <div className="message-icon" aria-hidden="true">🔗</div>
        <h1>Link expired</h1>
        <p className="muted">This confirmation link has expired or was already used. If you confirmed, your invitation is in your inbox. Otherwise, please book again.</p>
      </div>
    )
  }
  return (
    <div className="bk bk-narrow bk-confirm-page">
      <section className="bk-main">
        <div className="bk-summary">
          <h1>Confirm your booking</h1>
          <ul className="bk-facts">
            <li><span aria-hidden="true">📅</span> {formatRange(h.startsAt, h.endsAt, h.bookerTimezone)}</li>
            <li><span aria-hidden="true">👤</span> {h.typeName} with {h.host.name || h.host.email}</li>
          </ul>
        </div>
        <ConfirmForm action={confirmAction.bind(null, token)} again={`/${h.host.handle}/${h.typeSlug}`} />
      </section>
    </div>
  )
}
