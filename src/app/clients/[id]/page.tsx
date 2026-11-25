import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireUser } from '@/lib/session'
import { getClient, unconfirmedBookers } from '@/lib/clients'
import { toId } from '@/lib/errors'
import { countMeetings, listMeetings, listPastPage, NotFoundError, parseCursor } from '@/lib/meetings'
import { addContactAction, confirmBookerAction, deleteClientAction, removeContactAction, renameClientAction, updateContactAction } from '../actions'
import { ContactForm, NameForm } from '../ClientForms'
import { MeetingList } from '../../MeetingList'
import { Avatar } from '../../Avatar'
import { Crumb } from '../../Crumb'
import { AddPanel, ListRow, Popover } from '../../ui'

export default async function ClientPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ before?: string }> }) {
  const user = await requireUser()
  const id = toId((await params).id)
  if (!id) notFound()
  let client
  try {
    client = await getClient(user.brand, id)
  } catch (e) {
    if (e instanceof NotFoundError) notFound()
    throw e
  }
  const before = parseCursor((await searchParams).before)
  const now = new Date()
  // upcoming is one whole list: it's sorted by each series' next occurrence, which SQL can't page by
  const [upcoming, upcomingCount, past, pastCount, bookers] = await Promise.all([
    listMeetings(user, 'upcoming', { clientId: id }, now),
    countMeetings(user, 'upcoming', { clientId: id }, now),
    listPastPage(user, { clientId: id }, before, 100, now),
    countMeetings(user, 'past', { clientId: id }, now),
    unconfirmedBookers(user.brand, id),
  ])
  const domains = [...new Set(client.contacts.map((c) => c.email.split('@')[1]))]
  return (
    <>
      <header className="client-hero card">
        <Avatar name={client.name} size={72} />
        <div className="client-hero-main">
          <Crumb href="/clients" parent="Clients" current={client.name} />
          <h1>{client.name}</h1>
          <p className="muted">{domains.join(' · ') || 'No contacts yet'}</p>
          <div className="stats">
            <span><strong>{upcomingCount}</strong> upcoming</span>
            <span><strong>{pastCount}</strong> past</span>
            <span><strong>{client.contacts.length}</strong> contact{client.contacts.length === 1 ? '' : 's'}</span>
          </div>
        </div>
        <div className="client-hero-actions">
          <Link className="button" href={`/new?client=${id}`}>New meeting with {client.name}</Link>
          <Popover label="Rename" title="Rename client">
            <NameForm action={renameClientAction.bind(null, id)} initial={client.name} label="Name" submit="Rename" />
          </Popover>
          <Popover label="Delete" title="Delete client?">
            <form action={deleteClientAction.bind(null, id)} className="stack">
              <p className="muted">{client.name} and its {client.contacts.length} contact{client.contacts.length === 1 ? '' : 's'} are removed. Its meetings stay, without a client.</p>
              <div className="form-foot"><button type="submit" className="danger">Delete client</button></div>
            </form>
          </Popover>
        </div>
      </header>

      <div className="client-cols">
        <section className="list-section">
          <h2>Contacts</h2>
          {client.contacts.length > 0 ? (
            <ul className="list" aria-label="Contacts">
              {client.contacts.map((c) => (
                <ListRow key={c.id} label={c.name || c.email} leading={<Avatar name={c.name || c.email} size={36} />}
                  title={c.name || c.email.split('@')[0]} meta={<a href={`mailto:${c.email}`}>{c.email}</a>}>
                  <ContactForm
                    action={updateContactAction.bind(null, c.id)}
                    onRemove={removeContactAction.bind(null, c.id)}
                    initial={{ name: c.name, email: c.email }}
                    submit="Save"
                  />
                </ListRow>
              ))}
            </ul>
          ) : (
            <p className="list-empty muted">No contacts yet. They’re added to new meetings with {client.name}.</p>
          )}
          <AddPanel label="Add contact" title="New contact">
            <ContactForm action={addContactAction.bind(null, id)} submit="Add contact" />
          </AddPanel>

          {bookers.length > 0 && (
            <>
              <h3>Unconfirmed bookers</h3>
              <p className="muted list-intro">Booked online and matched to {client.name} by company or email domain. They aren’t added to new meetings until you confirm them.</p>
              <ul className="list" aria-label="Unconfirmed bookers">
                {bookers.map((b) => (
                  <ListRow key={b.email} leading={<Avatar name={b.name || b.email} size={36} />}
                    title={b.name || b.email.split('@')[0]} meta={<a href={`mailto:${b.email}`}>{b.email}</a>}
                    actions={
                      <form action={confirmBookerAction.bind(null, id)}>
                        <input type="hidden" name="name" value={b.name} />
                        <input type="hidden" name="email" value={b.email} />
                        <button type="submit" className="secondary">Add as contact</button>
                      </form>
                    } />
                ))}
              </ul>
            </>
          )}
        </section>

        <section className="timeline">
          <h2>Upcoming meetings</h2>
          <MeetingList meetings={upcoming} user={user} empty="Nothing scheduled." hideClient />
          <h2 id="past">Past meetings</h2>
          <MeetingList meetings={past.meetings} user={user} empty="No meetings yet." hideClient />
          {(past.older || before) && (
            <p className="row">
              {before && <Link href={`/clients/${id}#past`}>Newest</Link>}
              {past.older && <Link href={`/clients/${id}?${new URLSearchParams({ before: past.older })}#past`}>Show older meetings</Link>}
            </p>
          )}
        </section>
      </div>
    </>
  )
}
