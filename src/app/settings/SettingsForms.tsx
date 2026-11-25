'use client'

import { useActionState, useId, useState } from 'react'
import { useBrowserTz } from '../useBrowserTz'
import { slugify } from '@/lib/slugify'
import type { FormState } from '../actions'
import { useCloseOnSave } from '../ui'
import { ConfirmButton } from '../ConfirmButton'

type Action = (s: FormState, fd: FormData) => Promise<FormState>
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

function useForm(action: Action, values: Record<string, string>) {
  const [s, act, pending] = useActionState(action, { errors: {}, values })
  const err = (k: string) => s.errors[k] && <span className="error" id={`${k}-${s.values.saved}`}>{s.errors[k]}</span>
  const saved = s.values.saved && !Object.keys(s.errors).length && <span role="status" className="muted">Saved</span>
  return { s, act, pending, err, saved }
}

export function DetailsForm({ action, initial }: { action: Action; initial: Record<string, string> }) {
  const { s, act, pending, err, saved } = useForm(action, initial)
  return (
    <form action={act} className="stack">
      <label>
        Name <span className="hint">on your booking pages and in invites</span>
        <input name="name" required maxLength={100} defaultValue={s.values.name} aria-invalid={!!s.errors.name} />
        {err('name')}
      </label>
      <label>
        Headline <span className="hint">optional, under your name on booking pages</span>
        <input name="headline" maxLength={120} defaultValue={s.values.headline} placeholder="e.g. Founder, Acme" aria-invalid={!!s.errors.headline} />
        {err('headline')}
      </label>
      <div className="form-foot"><button type="submit" disabled={pending}>Save</button>{saved}</div>
    </form>
  )
}

export function ProfileForm({ action, initial, timezones }: { action: Action; initial: Record<string, string>; timezones: string[] }) {
  const { s, act, pending, err, saved } = useForm(action, initial)
  const [tz, setTz] = useState(s.values.timezone)
  // the browser knows where you are; suggest it when the saved one differs (new users start on UTC)
  const browserTz = useBrowserTz()
  const options = [...new Set(['UTC', ...timezones, tz])]
  return (
    // a new key after saving: React resets forms after an action, which would lose the selected timezone
    <form action={act} className="card stack" key={s.values.saved}>
      <label>
        Your timezone <span className="hint">your weekly hours and all times in the app use it</span>
        <select name="timezone" value={tz} onChange={(e) => setTz(e.currentTarget.value)}>
          {options.map((t) => <option key={t}>{t}</option>)}
        </select>
        {err('timezone')}
      </label>
      {browserTz && browserTz !== tz && options.includes(browserTz) && (
        <p className="tz-hint">
          Your computer is set to <b>{browserTz}</b>.{' '}
          <button type="button" className="link-btn accent" onClick={() => setTz(browserTz)}>Use it</button>
        </p>
      )}
      <label className="check">
        <input type="checkbox" name="digest" defaultChecked={s.values.digest === 'on'} /> Daily email with today’s meetings and new bookings (all sites)
      </label>
      <label>
        Send it at <span className="hint">your timezone; can arrive up to 10 minutes later</span>
        <input type="time" name="digestAt" required defaultValue={s.values.digestAt || '07:30'} aria-invalid={!!s.errors.digestAt} />
        {err('digestAt')}
      </label>
      <div className="form-foot"><button type="submit" disabled={pending}>Save</button>{saved}</div>
    </form>
  )
}

export function PageForm({ action, initial }: { action: Action; initial: Record<string, string> }) {
  const { s, act, pending, err, saved } = useForm(action, initial)
  useCloseOnSave(s)
  return (
    <form action={act} className="stack">
      <label>
        Title <span className="hint">empty = “Book a meeting”</span>
        <input name="title" maxLength={100} defaultValue={s.values.title} placeholder="Book a meeting" aria-invalid={!!s.errors.title} />
        {err('title')}
      </label>
      <label>
        Intro <span className="hint">optional, shown under the title</span>
        <textarea name="intro" rows={4} maxLength={1000} defaultValue={s.values.intro} aria-invalid={!!s.errors.intro} />
        {err('intro')}
      </label>
      <div className="form-foot"><button type="submit" disabled={pending}>Save</button>{saved}</div>
    </form>
  )
}

type Range = [number, number] // minutes from midnight

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
const toRanges = (text = ''): Range[] =>
  text.split(',').map((p) => /^\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*$/.exec(p)).filter((m) => m !== null).map((m) => [+m[1] * 60 + +m[2], +m[3] * 60 + +m[4]])
const QUARTERS = Array.from({ length: 97 }, (_, i) => i * 15)

/** A time select in 15-minute steps; keeps an off-grid saved value selectable. */
function TimeSelect({ value, onChange, label }: { value: number; onChange: (m: number) => void; label: string }) {
  const opts = QUARTERS.includes(value) ? QUARTERS : [...QUARTERS, value].sort((a, b) => a - b)
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(Number(e.currentTarget.value))}>
      {opts.map((m) => <option key={m} value={m}>{hhmm(m)}</option>)}
    </select>
  )
}

export function HoursForm({ action, initial }: { action: Action; initial: Record<string, string> }) {
  const { s, act, pending, err, saved } = useForm(action, initial)
  const [days, setDays] = useState<Range[][]>(() => DAYS.map((_, i) => toRanges(initial[`day${i + 1}`])))
  const set = (d: number, ranges: Range[]) => setDays((all) => all.map((r, i) => (i === d ? ranges : r)))
  const nextRange = (ranges: Range[]): Range | null => {
    const from = ranges.length ? ranges[ranges.length - 1][1] + 60 : 9 * 60
    return from < 1440 ? [from, Math.min(from + 120, 1440)] : null
  }
  return (
    // React resets a form after its action, which would show every time select at 00:00; a new key redraws it from state
    <form action={act} className="card hours" key={s.values.saved}>
      {DAYS.map((name, d) => {
        const ranges = days[d]
        const on = ranges.length > 0
        const add = nextRange(ranges)
        return (
          <div key={name} className={`hours-day${on ? '' : ' off'}`}>
            <label className="switch">
              <input type="checkbox" role="switch" checked={on} onChange={() => set(d, on ? [] : [[9 * 60, 17 * 60]])} />
              <span>{name}</span>
            </label>
            <input type="hidden" name={`day${d + 1}`} value={ranges.map(([a, b]) => `${hhmm(a)}-${hhmm(b)}`).join(', ')} />
            <div className="hours-ranges">
              {!on && <span className="muted">Unavailable</span>}
              {ranges.map(([a, b], r) => (
                <div key={r} className="hours-range">
                  <TimeSelect label={`${name} start`} value={a} onChange={(m) => set(d, ranges.map((x, i) => (i === r ? [m, x[1]] : x)))} />
                  <span className="muted">–</span>
                  <TimeSelect label={`${name} end`} value={b} onChange={(m) => set(d, ranges.map((x, i) => (i === r ? [x[0], m] : x)))} />
                  <button type="button" className="icon" aria-label={`Remove ${name} ${hhmm(a)}–${hhmm(b)}`} onClick={() => set(d, ranges.filter((_, i) => i !== r))}>✕</button>
                </div>
              ))}
              {err(`day${d + 1}`)}
            </div>
            {on && (
              <div className="hours-tools">
                <button type="button" className="icon" aria-label={`Add hours on ${name}`} title="Add hours" disabled={!add} onClick={() => add && set(d, [...ranges, add])}>+</button>
                <button type="button" className="icon" aria-label={`Copy ${name} to all days`} title="Copy to all days" onClick={() => setDays(DAYS.map(() => ranges))}>⧉</button>
              </div>
            )}
          </div>
        )
      })}
      <div className="row hours-foot">{saved}<button type="submit" disabled={pending}>Save hours</button></div>
      {s.errors.form && <p className="error">{s.errors.form}</p>}
    </form>
  )
}

const DURATIONS = ['15', '30', '45', '60']
const TYPE_MORE = ['bufferMin', 'minNoticeMin', 'horizonDays', 'page']

/** A number input with its unit shown inside the box. */
function Unit({ unit, ...props }: React.InputHTMLAttributes<HTMLInputElement> & { unit: string }) {
  return (
    <span className="unit">
      <input type="number" {...props} />
      <span aria-hidden="true">{unit}</span>
    </span>
  )
}

export function TypeForm({ action, initial, isNew, baseUrl, pages, onDelete }: { action: Action; initial: Record<string, string>; isNew: boolean; baseUrl: string; pages: string[]; onDelete?: () => Promise<void> }) {
  const { s, act, pending, err, saved } = useForm(action, initial)
  const list = useId()
  const [duration, setDuration] = useState(s.values.durationMin || '30')
  useCloseOnSave(s)
  return (
    <form action={act} className="stack type-form" key={isNew ? s.values.saved : undefined}>
      <div className="row">
        <label>
          Name
          <input name="name" required maxLength={100} defaultValue={s.values.name} placeholder="30 min intro"
            onChange={isNew ? (e) => {
              const slug = e.currentTarget.form?.elements.namedItem('slug') as HTMLInputElement | null
              if (slug && !slug.dataset.touched) slug.value = slugify(e.currentTarget.value)
            } : undefined} />
          {err('name')}
        </label>
        <label>
          Link
          <input name="slug" required maxLength={40} defaultValue={s.values.slug} pattern="[a-z0-9]+(-[a-z0-9]+)*" onInput={(e) => (e.currentTarget.dataset.touched = '1')} />
          {err('slug')}
        </label>
      </div>
      <div className="field">
        <span id={`${list}-dur`}>Duration</span>
        <div className="durations" role="group" aria-labelledby={`${list}-dur`}>
          {DURATIONS.map((d) => (
            <button key={d} type="button" className="chip-btn" aria-pressed={duration === d} onClick={() => setDuration(d)}>{d} min</button>
          ))}
          <Unit unit="min" name="durationMin" aria-label="Duration (min)" min={5} max={600} required value={duration} onChange={(e) => setDuration(e.currentTarget.value)} />
        </div>
        {err('durationMin')}
      </div>
      <label>
        Booking page <span className="hint">{baseUrl}/<b>{s.values.page || 'your-name'}</b> · type a new name to start another page</span>
        <input name="page" required maxLength={40} defaultValue={s.values.page} list={list} pattern="[a-z0-9]+(-[a-z0-9]+)*" aria-invalid={!!s.errors.page} />
        <datalist id={list}>{pages.map((p) => <option key={p} value={p} />)}</datalist>
        {err('page')}
      </label>
      <details className="more" open={TYPE_MORE.some((k) => s.errors[k]) || undefined}>
        <summary>More options</summary>
        <div className="row">
          <label>Buffer<Unit unit="min" name="bufferMin" min={0} max={240} defaultValue={s.values.bufferMin || '0'} />{err('bufferMin')}</label>
          <label>Minimum notice<Unit unit="hours" name="minNoticeHours" min={0} max={1440} step="0.5" defaultValue={s.values.minNoticeHours || '4'} />{err('minNoticeMin')}</label>
          <label>Bookable up to<Unit unit="days ahead" name="horizonDays" min={1} max={365} defaultValue={s.values.horizonDays || '60'} />{err('horizonDays')}</label>
        </div>
      </details>
      {/* open/paused is switched on the row; new types start open */}
      {(isNew || s.values.active === 'on') && <input type="hidden" name="active" value="on" />}
      <div className="form-foot">
        <button type="submit" disabled={pending}>{isNew ? 'Add meeting type' : 'Save'}</button>{saved}
        {onDelete && <ConfirmButton formAction={onDelete} formNoValidate className="danger" confirm="Delete"
          message={`Delete “${s.values.name}”? Its link stops working. Meetings already booked stay, but clients can no longer reschedule them, only cancel. Pause it instead to keep those.`}>Delete</ConfirmButton>}
      </div>
    </form>
  )
}

/** Open/paused switch for a meeting type; saves the type with `active` flipped. */
export function TypeToggle({ name, action, values }: { name: string; action: Action; values: Record<string, string> }) {
  const [, toggle, pending] = useActionState(action, { errors: {}, values })
  const active = values.active === 'on'
  return (
    <form action={toggle} className="type-toggle">
      {Object.entries(values).map(([k, v]) => k !== 'active' && <input key={k} type="hidden" name={k} value={v} />)}
      {!active && <input type="hidden" name="active" value="on" />}
      <button type="submit" role="switch" aria-checked={active} aria-label={`Open ${name} for booking`} className="toggle" disabled={pending}><span /></button>
      <span className="muted">{active ? 'Open' : 'Paused'}</span>
    </form>
  )
}
