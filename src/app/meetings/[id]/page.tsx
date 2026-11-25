import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireUser, teammates } from '@/lib/session'
import { getMeeting, NotFoundError, vanityUrl } from '@/lib/meetings'
import { listClients, unconfirmedBookers } from '@/lib/clients'
import { toId } from '@/lib/errors'
import { describeRepeat, parseRrule } from '@/lib/recurrence'
import { formatRange, utcToZonedInput } from '@/lib/time'
import { cancelAction, deleteAction, endNowAction, saveTemplateAction, updateAction } from '../../actions'
import { ConfirmButton } from '../../ConfirmButton'
import { NameForm } from '../../clients/ClientForms'
import { NOTICES, WARNINGS } from '../../notices'
import { MeetingForm } from '../../MeetingForm'
import { CopyLink } from '../../CopyLink'
import { Avatar } from '../../Avatar'
import { Crumb } from '../../Crumb'
import { photoUrl } from '@/lib/photo'
import { Popover } from '../../ui'
import { provider } from '@/lib/provider'

export default async function MeetingPage({ params, searchParams }: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ notice?: string; warn?: string }>
}) {
  const user = await requireUser()
  const id = toId((await params).id)
  if (!id) notFound()
  const sp = await searchParams
  // only fixed texts: a link can't put its own words on the page
  const notice = NOTICES[sp.notice ?? '']
  const warn = WARNINGS[sp.warn ?? '']
  let m
  try {
    m = await getMeeting(user, id)
  } catch (e) {
    if (e instanceof NotFoundError) notFound()
    throw e
  }
  const url = vanityUrl(m)
  const unconfirmed = m.source === 'booking' && m.clientId && m.bookerEmail
    ? (await unconfirmedBookers(user.brand, m.clientId)).some((b) => b.email === m.bookerEmail)
    : false
  const repeat = parseRrule(m.recurrence)
  const now = new Date()
  const onNow = m.status !== 'cancelled' && !repeat && m.startsAt <= now && now < m.endsAt
  const shown = m.next ?? { start: m.startsAt, end: m.endsAt }
  const part = (o: Intl.DateTimeFormatOptions) => shown.start.toLocaleDateString('en-GB', { timeZone: user.timezone, ...o })
  return (
    <>
      {notice && <p className="notice" role="status">{notice}</p>}
      {warn && <p className="notice warn" role="alert">{warn}</p>}
      <header className={`m-hero card ${m.status}`}>
        <div className="datetile" aria-hidden="true">
          <span>{part({ month: 'short' })}</span>
          <strong>{part({ day: 'numeric' })}</strong>
          <span>{part({ weekday: 'short' })}</span>
        </div>
        <div className="m-hero-main">
          <Crumb href="/" parent="Meetings" current={m.title} />
          <h1>
            {m.title}
            {m.status !== 'scheduled' && <span className={`badge ${m.status}`}>{m.status}</span>}
            {repeat && <span className="badge">{describeRepeat(repeat)}</span>}
            {m.source === 'booking' && <span className="badge booked">booked</span>}
          </h1>
          <p>{repeat && 'First: '}{formatRange(m.startsAt, m.endsAt, user.timezone)}</p>
          {repeat && m.status !== 'cancelled' && (
            <p className="muted">{m.next ? <>Next: {formatRange(m.next.start, m.next.end, user.timezone)}</> : 'This series has ended.'}</p>
          )}
        </div>
        <div className="m-hero-actions">
          {m.status !== 'cancelled' && (<><a className="button" href={url}>Join meeting</a><CopyLink url={url} auto={sp.notice === 'instant'} /></>)}
          {onNow && <form action={endNowAction.bind(null, m.id)}><button type="submit" className="secondary">End now</button></form>}
          <form action={deleteAction.bind(null, m.id)}>
            <ConfirmButton className="link danger" confirm="Delete" message={m.status !== 'cancelled' && (repeat ? m.next : m.endsAt > now)
              ? `Delete “${m.title}”? It is cancelled first${m.attendees.length ? ' and the guests are told' : ''}, then removed from the app and your calendar.`
              : `Delete “${m.title}”? It is removed from the app${m.status === 'cancelled' ? '' : ' and your calendar'}.`}>Delete</ConfirmButton>
          </form>
          <Link className="link" href={`/new?from=${m.id}`}>Duplicate</Link>
          <Popover label="Save as template" title="New template">
            <NameForm action={saveTemplateAction.bind(null, m.id)} initial="" label="Template name" submit="Save template" />
          </Popover>
        </div>
      </header>

      <div className="m-cols">
        <section className="card m-details">
          <h2>Details</h2>
          <dl>
            {m.status !== 'cancelled' && (<><dt>Link</dt><dd><a href={url}>{url}</a></dd></>)}
            <dt>Client</dt>
            <dd>{m.clientId ? <Link href={`/clients/${m.clientId}`}>{m.clientName}</Link> : <span className="muted">Internal</span>}</dd>
            <dt>Organizer</dt>
            <dd className="person"><Avatar name={m.organizerName || m.organizerEmail} src={photoUrl(m.organizerId, m.organizerPhotoVersion)} size={28} /> {m.organizerName || m.organizerEmail}</dd>
            {m.organizerSyncError && user.isAdmin && <dd className="error">Organizer’s {provider.words.name} access is broken: {m.organizerSyncError}</dd>}
            <dt>Guests</dt>
            <dd>
              {m.attendees.length ? (
                <ul className="guests" aria-label="Attendees">
                  {m.attendees.map((a) => <li key={a} className="person"><Avatar name={a} size={28} /> <a href={`mailto:${a}`}>{a}</a>{unconfirmed && a === m.bookerEmail && <span className="badge" title="Booked online; not a confirmed contact of this client">unconfirmed booker</span>}</li>)}
                </ul>
              ) : <span className="muted">none</span>}
            </dd>
            {m.description && (<><dt>Agenda</dt><dd className="pre">{m.description}</dd></>)}
            {m.bookerNote && m.bookerNote !== m.description && (<><dt>Note from booker</dt><dd className="pre">{m.bookerNote}</dd></>)}
            {m.cancelReason && (<><dt>Cancel reason</dt><dd className="pre">{m.cancelReason}</dd></>)}
          </dl>
        </section>

        {m.status !== 'cancelled' && (
          <div>
            <h2>Edit or reschedule{repeat && ' (whole series)'}</h2>
            <MeetingForm
              action={updateAction.bind(null, m.id)}
              clients={await listClients(user.brand)}
              team={await teammates(user.id)}
              withSlug={false}
              submitLabel="Save and notify attendees"
              initial={{
                title: m.title,
                description: m.description,
                start: utcToZonedInput(m.startsAt, m.timezone),
                duration: String(Math.round((m.endsAt.getTime() - m.startsAt.getTime()) / 60_000)),
                attendees: m.attendees.join('\n'),
                timezone: m.timezone,
                clientId: m.clientId ? String(m.clientId) : '',
                repeat: !repeat ? '' : repeat.freq === 'daily' ? 'daily' : String(repeat.every),
                count: repeat?.count ? String(repeat.count) : '',
              }}
            />
            <form action={cancelAction.bind(null, m.id)} className="card danger-zone">
              <div>
                <h3>Cancel {repeat ? 'series' : 'meeting'}</h3>
                <p className="muted">Removes the {repeat ? 'whole series' : 'event'} from {provider.words.calendar} and emails all attendees.</p>
              </div>
              <ConfirmButton className="danger" confirm={repeat ? 'Cancel series' : 'Cancel meeting'} message={`Cancel “${m.title}”${repeat ? ' and every meeting in the series' : ''}? All attendees get a cancellation email.`}>Cancel meeting</ConfirmButton>
            </form>
          </div>
        )}
      </div>
    </>
  )
}
