'use client'

import { useActionState, useId, useState } from 'react'
import { useBrowserTz } from './useBrowserTz'
import { slugify } from '@/lib/slugify'
import type { FormState } from './actions'

const DURATIONS = [15, 30, 45, 60, 90, 120]

export type ClientOption = { id: number; name: string; contacts: { email: string; name: string }[] }
/** Someone to suggest as an attendee: a teammate or a client contact. */
export type Person = { email: string; name: string; group: string }

const split = (raw: string) => raw.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean)
const merge = (a: string[], b: string[]) => [...new Set([...a, ...b])]

export function MeetingForm(props: {
  action: (s: FormState, fd: FormData) => Promise<FormState>
  initial: Record<string, string>
  clients: ClientOption[]
  team: Person[]
  withSlug: boolean
  submitLabel: string
}) {
  const [state, formAction, pending] = useActionState(props.action, { errors: {}, values: props.initial })
  const v = state.values
  const e = state.errors
  const [title, setTitle] = useState(v.title ?? '')
  const [attendees, setAttendees] = useState(() => split(v.attendees ?? ''))
  const [clientId, setClientId] = useState(v.clientId ?? '')
  const [repeat, setRepeat] = useState(v.repeat ?? '')
  // the browser knows the user's timezone; the server converts wall-clock input with it
  const browserTz = useBrowserTz()
  const tz = v.timezone || browserTz || 'UTC'

  const client = props.clients.find((c) => String(c.id) === clientId)
  const pickClient = (id: string) => {
    setClientId(id)
    const picked = props.clients.find((c) => String(c.id) === id)
    if (!picked) return
    // add the client's contacts, keep whatever was typed already
    setAttendees(merge(attendees, picked.contacts.map((c) => c.email.toLowerCase())))
  }
  // the picked client's contacts first, then the team, then everyone else's contacts
  const byClient = (c: ClientOption) => c.contacts.map((k) => ({ email: k.email, name: k.name, group: c.name }))
  const people = [...(client ? byClient(client) : []), ...props.team, ...props.clients.filter((c) => c !== client).flatMap(byClient)]
  const slugHint = slugify(client && !title.toLowerCase().includes(client.name.toLowerCase()) ? `${client.name} ${title}` : title) || 'meeting'

  const err = (k: string) => e[k] && <span className="error" id={`${k}-error`}>{e[k]}</span>
  const described = (k: string) => (e[k] ? { 'aria-invalid': true, 'aria-describedby': `${k}-error` } : {})

  return (
    <form action={formAction} className="mform card">
      {e.form && <p className="notice warn" role="alert">{e.form}</p>}
      <input type="hidden" name="timezone" value={tz} />
      <fieldset>
        <legend>What</legend>
        <label className="title-field">
          Title
          <input name="title" required maxLength={200} value={title} onChange={(ev) => setTitle(ev.target.value)} {...described('title')} />
          {err('title')}
        </label>
        <label>
          Client <span className="hint">optional — adds the client’s contacts as attendees</span>
          <select name="clientId" value={clientId} onChange={(ev) => pickClient(ev.target.value)} {...described('client')}>
            <option value="">No client (internal)</option>
            {props.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          {err('client')}
        </label>
        <label>
          Description / agenda <span className="hint">optional</span>
          <textarea name="description" rows={3} defaultValue={v.description} />
        </label>
      </fieldset>
      <fieldset>
        <legend>When</legend>
        <div className="row">
          <label>
            Start <span className="hint">({tz})</span>
            <input type="datetime-local" name="start" required defaultValue={v.start} {...described('start')} />
            {err('start')}
          </label>
          <label>
            Duration
            <select name="duration" defaultValue={v.duration || '30'} {...described('duration')}>
              {[...new Set([...DURATIONS, Number(v.duration) || 30])].sort((a, b) => a - b).map((d) => (
                <option key={d} value={d}>{d} min</option>
              ))}
            </select>
            {err('duration')}
          </label>
        </div>
        <div className="row">
          <label>
            Repeats
            <select name="repeat" value={repeat} onChange={(ev) => setRepeat(ev.target.value)}>
              <option value="">Does not repeat</option>
              <option value="daily">Daily</option>
              <option value="1">Weekly</option>
              <option value="2">Every 2 weeks</option>
            </select>
          </label>
          {repeat && (
            <label>
              Number of meetings <span className="hint">empty = no end</span>
              <input type="number" name="count" min={2} max={520} defaultValue={v.count} {...described('repeat')} />
              {err('repeat')}
            </label>
          )}
        </div>
      </fieldset>
      <fieldset>
        <legend>Who</legend>
        <AttendeePicker value={attendees} onChange={setAttendees} people={people} described={described('attendees')} />
        {err('attendees')}
      </fieldset>
      {props.withSlug && (
        <fieldset>
          <legend>Link</legend>
          <label>
            Link <span className="hint">meet…/m/<b>{v.slug || `${slugHint}-xxxx`}</b> — leave empty for the suggestion with a random ending</span>
            <input name="slug" defaultValue={v.slug} placeholder={slugHint} pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={60} {...described('slug')} />
            {err('slug')}
          </label>
        </fieldset>
      )}
      <div className="mform-foot">
        <button type="submit" disabled={pending}>{pending ? 'Saving…' : props.submitLabel}</button>
      </div>
    </form>
  )
}

/** Chips for the chosen attendees, plus an input that suggests teammates and client contacts and takes any email. */
function AttendeePicker({ value, onChange, people, described }: {
  value: string[]
  onChange: (v: string[]) => void
  people: Person[]
  described: object
}) {
  const [text, setText] = useState('')
  const id = useId()
  const known = new Map(people.map((p) => [p.email.toLowerCase(), p]))
  const add = (raw: string) => {
    onChange(merge(value, split(raw)))
    setText('')
  }
  return (
    <div className="picker">
      <label htmlFor={`${id}-in`}>Attendees <span className="hint">teammates and contacts are suggested as you type; any email works too, press Enter</span></label>
      {/* typed but not yet added text is sent too, so nothing is lost on submit */}
      <input type="hidden" name="attendees" value={merge(value, split(text)).join('\n')} />
      {value.length > 0 && (
        <ul className="chips" aria-label="Chosen attendees">
          {value.map((e) => {
            const p = known.get(e)
            return (
              <li key={e} className="chip" title={p ? `${e} · ${p.group}` : e}>
                {p?.name || e}{p?.name && <span className="muted"> {e}</span>}
                <button type="button" aria-label={`Remove ${e}`} onClick={() => onChange(value.filter((x) => x !== e))}>×</button>
              </li>
            )
          })}
        </ul>
      )}
      <input
        id={`${id}-in`} list={`${id}-list`} value={text} autoComplete="off" placeholder="Name or email" {...described}
        onChange={(ev) => {
          const t = ev.target.value
          // a separator, or a suggestion picked from the list, completes the entry
          if (/[\s,;]/.test(t) || known.has(t.trim().toLowerCase())) add(t)
          else setText(t)
        }}
        onKeyDown={(ev) => {
          if (ev.key === 'Enter') { ev.preventDefault(); add(text) }
          else if (ev.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1))
        }}
      />
      <datalist id={`${id}-list`}>
        {people.filter((p) => !value.includes(p.email.toLowerCase())).map((p) => (
          <option key={`${p.group}:${p.email}`} value={p.email}>{p.name ? `${p.name} · ${p.group}` : p.group}</option>
        ))}
      </datalist>
    </div>
  )
}
