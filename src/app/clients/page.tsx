import Link from 'next/link'
import { requireUser } from '@/lib/session'
import { listClients } from '@/lib/clients'
import { createClientAction } from './actions'
import { NameForm } from './ClientForms'
import { Avatar } from '../Avatar'
import { Popover } from '../ui'

const short = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

export default async function Clients({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const user = await requireUser()
  const q = (await searchParams).q ?? ''
  const clients = await listClients(user.brand, q)
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Clients</h1>
          <p className="muted">{clients.length} {clients.length === 1 ? 'company' : 'companies'}{q && ` matching “${q}”`}</p>
        </div>
        <Popover label="New client" title="New client" summaryClass="button">
          <NameForm action={createClientAction} initial="" label="Company name" submit="Add client" />
        </Popover>
      </div>
      <form role="search" className="searchbar">
        <span aria-hidden="true">🔍</span>
        <input name="q" type="search" defaultValue={q} placeholder="Search by company or contact email…" aria-label="Search by name or contact email" />
        {q && <Link href="/clients" className="muted">Clear</Link>}
      </form>
      {clients.length === 0 ? (
        <div className="empty">
          <p><strong>{q ? 'No clients match.' : 'No clients yet.'}</strong></p>
          <p className="muted">{q ? 'Try a different name or email.' : 'Add one above, or they’ll appear automatically when someone books you.'}</p>
        </div>
      ) : (
        <ul className="client-grid">
          {clients.map((c) => (
            <li key={c.id}>
              <Link href={`/clients/${c.id}`} className="client-card" aria-label={c.name}>
                <div className="client-top">
                  <Avatar name={c.name} size={44} />
                  <div className="client-name">
                    <strong>{c.name}</strong>
                    <span className="muted">{c.contacts.length ? `${c.contacts.length} contact${c.contacts.length === 1 ? '' : 's'}` : 'No contacts'}</span>
                  </div>
                  {c.upcoming > 0 && <span className="pill on">{c.upcoming} upcoming</span>}
                </div>
                {c.contacts.length > 0 && (
                  <div className="client-people">
                    {c.contacts.slice(0, 4).map((k) => <Avatar key={k.id} name={k.name || k.email} size={26} />)}
                    <span className="muted">{c.contacts.slice(0, 2).map((k) => k.name || k.email).join(', ')}{c.contacts.length > 2 && ` +${c.contacts.length - 2}`}</span>
                  </div>
                )}
                <div className="client-foot">
                  <span>{c.meetings} meeting{c.meetings === 1 ? '' : 's'}</span>
                  <span>{c.lastMet ? `Last met ${short.format(c.lastMet)}` : 'Not met yet'}</span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
