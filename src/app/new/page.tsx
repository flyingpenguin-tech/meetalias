import Link from 'next/link'
import { requireUser, teammates } from '@/lib/session'
import { listClients } from '@/lib/clients'
import { getMeeting } from '@/lib/meetings'
import { listTemplates, type Template } from '@/lib/templates'
import { toId } from '@/lib/errors'
import { createAction, deleteTemplateAction } from '../actions'
import { MeetingForm } from '../MeetingForm'
import { provider } from '@/lib/provider'

export default async function NewMeeting({ searchParams }: { searchParams: Promise<{ client?: string; template?: string; from?: string }> }) {
  const user = await requireUser()
  const sp = await searchParams
  const [clients, team, templates] = await Promise.all([listClients(user.brand), teammates(user.id), listTemplates(user.brand)])
  // start from a template, a copy of a meeting, or a client; everything except the time
  let start: Pick<Template, 'title' | 'description' | 'durationMin' | 'clientId' | 'attendees'> | undefined = templates.find((t) => String(t.id) === sp.template)
  const fromId = toId(sp.from)
  if (!start && fromId) {
    const m = await getMeeting(user, fromId).catch(() => undefined)
    if (m) start = { ...m, durationMin: Math.round((m.endsAt.getTime() - m.startsAt.getTime()) / 60_000) }
  }
  const picked = clients.find((c) => c.id === start?.clientId || (!start && String(c.id) === sp.client))
  const initial: Record<string, string> = start
    ? { title: start.title, description: start.description, duration: String(start.durationMin), clientId: picked ? String(picked.id) : '', attendees: start.attendees.join('\n') }
    : picked ? { clientId: String(picked.id), attendees: picked.contacts.map((c) => c.email).join('\n') } : {}
  return (
    <div className="narrow">
      <div className="page-head">
        <div>
          <h1>New meeting</h1>
          <p className="muted">Creates the {provider.words.calendar} event with a {provider.words.meeting} link and emails a branded invite to every guest.</p>
        </div>
      </div>
      {templates.length > 0 && (
        <nav className="templates" aria-label="Templates">
          <span className="muted">Start from:</span>
          {templates.map((t) => (
            <span key={t.id} className="chip">
              <Link href={`/new?template=${t.id}`} aria-current={String(t.id) === sp.template ? 'true' : undefined}>{t.name}</Link>
              <form action={deleteTemplateAction.bind(null, t.id)}>
                <button type="submit" aria-label={`Delete template ${t.name}`} title="Delete template">×</button>
              </form>
            </span>
          ))}
        </nav>
      )}
      {/* key: a new starting point needs a fresh form, not the old one's state */}
      <MeetingForm key={`${sp.template}:${sp.from}:${sp.client}`} action={createAction} initial={initial} clients={clients} team={team} withSlug submitLabel="Create and send invites" />
    </div>
  )
}
