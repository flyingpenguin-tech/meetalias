'use client'

import { useActionState, useEffect, useMemo, useState } from 'react'
import type { FormState } from './actions'

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
/** Local calendar day key, e.g. 2026-11-23 (visitor's timezone). */
const dayKey = (d: Date) => d.toLocaleDateString('en-CA')

/**
 * Month calendar → times of the chosen day → details, all in the visitor's own timezone.
 * mode "book" asks for the visitor's details; "reschedule" only confirms the new time.
 */
export function SlotPicker(props: {
  handle: string
  typeSlug: string
  durationMin: number
  mode: 'book' | 'reschedule'
  token?: string
  action: (s: FormState, fd: FormData) => Promise<FormState>
}) {
  const [state, act, pending] = useActionState(props.action, { errors: {}, values: {} })
  const [month, setMonth] = useState(() => {
    const d = new Date()
    return new Date(d.getFullYear(), d.getMonth(), 1)
  })
  // each result remembers which request it answers, so a stale one reads as "loading"
  const [result, setResult] = useState<{ key: string; slots?: string[]; failed?: boolean } | null>(null)
  const [chosenDay, setDay] = useState<string | null>(null)
  const [picked, setPicked] = useState<string | null>(state.values.start || null)
  const [reload, setReload] = useState(0)
  const tz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, [])
  const fmt = useMemo(() => ({
    time: new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }),
    long: new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' }),
    month: new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }),
    full: new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
  }), [])

  const key = JSON.stringify([month.getTime(), props.handle, props.typeSlug, props.token, reload])
  useEffect(() => {
    let live = true
    const next = new Date(month.getFullYear(), month.getMonth() + 1, 1)
    const from = new Date(Math.max(Date.now(), month.getTime()))
    const q = new URLSearchParams({
      handle: props.handle, type: props.typeSlug, from: from.toISOString(), to: next.toISOString(),
      ...(props.token && { token: props.token }),
    })
    fetch(`/api/slots?${q}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d) => live && setResult({ key, slots: d.slots }))
      .catch(() => live && setResult({ key, failed: true }))
    return () => {
      live = false
    }
  }, [key, month, props.handle, props.typeSlug, props.token]) // key also changes on reload
  const slots = result?.key === key ? result.slots ?? null : null
  const failed = result?.key === key && !!result.failed

  const byDay = useMemo(() => {
    const m = new Map<string, string[]>()
    for (const s of slots ?? []) {
      const k = dayKey(new Date(s))
      m.set(k, [...(m.get(k) ?? []), s])
    }
    return m
  }, [slots])

  // keep a valid day selected: the first free day of the month
  const day = slots && (!chosenDay || !byDay.has(chosenDay)) ? byDay.keys().next().value ?? null : chosenDay

  // after "slot taken", show fresh slots and drop the stale pick (adjusted while rendering, as React suggests for prop changes)
  const [seenState, setSeenState] = useState(state)
  if (seenState !== state) {
    setSeenState(state)
    if (state.errors.slotTaken) {
      setPicked(null)
      setReload((n) => n + 1)
    }
  }

  const now = new Date()
  const thisMonth = new Date(now.getFullYear(), now.getMonth(), 1)
  const shift = (n: number) => {
    setDay(null)
    setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1))
  }
  const cells: (Date | null)[] = [
    ...Array((month.getDay() + 6) % 7).fill(null),
    ...Array.from({ length: new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate() }, (_, i) => new Date(month.getFullYear(), month.getMonth(), i + 1)),
  ]
  const today = dayKey(now)
  const err = (k: string) => state.errors[k] && <span className="error" id={`${k}-error`}>{state.errors[k]}</span>
  const times = day ? byDay.get(day) ?? [] : []

  if (picked) {
    const start = new Date(picked)
    const end = new Date(start.getTime() + props.durationMin * 60_000)
    return (
      <form action={act} className="bk-details">
        <button type="button" className="bk-back" onClick={() => setPicked(null)} aria-label="Back to times">←</button>
        <h2>{props.mode === 'book' ? 'Your details' : 'Confirm new time'}</h2>
        <p className="bk-when">
          <span aria-hidden="true">📅</span> {fmt.full.format(start)}<br />
          <span aria-hidden="true">🕒</span> {fmt.time.format(start)} – {fmt.time.format(end)} <span className="muted">({tz})</span>
        </p>
        {state.errors.form && <p className="notice warn" role="alert">{state.errors.form}</p>}
        <input type="hidden" name="start" value={picked} />
        <input type="hidden" name="timezone" value={tz} />
        {props.mode === 'book' && (
          <div className="stack">
            <label>
              Your name
              <input name="name" required maxLength={200} autoComplete="name" defaultValue={state.values.name} aria-invalid={!!state.errors.name} />
              {err('name')}
            </label>
            <label>
              Email
              <input name="email" type="email" required autoComplete="email" defaultValue={state.values.email} aria-invalid={!!state.errors.email} />
              {err('email')}
            </label>
            <label>
              Company <span className="hint">optional</span>
              <input name="company" maxLength={200} autoComplete="organization" defaultValue={state.values.company} />
            </label>
            <label className="hp" aria-hidden="true">
              Website
              <input name="website" tabIndex={-1} autoComplete="off" />
            </label>
            <label>
              Anything we should know? <span className="hint">optional</span>
              <textarea name="note" rows={3} maxLength={2000} defaultValue={state.values.note} />
              {err('note')}
            </label>
          </div>
        )}
        <button type="submit" className="bk-confirm" disabled={pending}>
          {pending ? 'Saving…' : props.mode === 'book' ? 'Confirm booking' : 'Move to this time'}
        </button>
      </form>
    )
  }

  return (
    <div className="bk-pick">
      {state.errors.form && <p className="notice warn" role="alert">{state.errors.form}</p>}
      <div className="bk-cal">
        <h2>Select a date &amp; time</h2>
        <div className="bk-month">
          <button type="button" className="bk-nav" onClick={() => shift(-1)} disabled={month <= thisMonth} aria-label="Previous month">‹</button>
          <strong aria-live="polite">{fmt.month.format(month)}</strong>
          <button type="button" className="bk-nav" onClick={() => shift(1)} aria-label="Next month">›</button>
        </div>
        <div className="bk-grid" aria-busy={slots === null}>
          {WEEKDAYS.map((w) => <span key={w} className="bk-wd" aria-hidden="true">{w}</span>)}
          {cells.map((d, i) => {
            if (!d) return <span key={`e${i}`} />
            const k = dayKey(d)
            const free = byDay.has(k)
            return (
              <button
                key={k} type="button" disabled={!free} aria-pressed={day === k} aria-label={fmt.full.format(d)}
                className={`bk-day${free ? ' free' : ''}${day === k ? ' on' : ''}${k === today ? ' today' : ''}`}
                onClick={() => setDay(k)}
              >
                {d.getDate()}
              </button>
            )
          })}
        </div>
        <p className="bk-tz"><span aria-hidden="true">🌍</span> Times in {tz}</p>
      </div>
      <div className="bk-times" aria-live="polite">
        {failed && <p className="error">Couldn’t load available times. Please try again later.</p>}
        {!failed && slots === null && <p className="muted">Loading available times…</p>}
        {slots?.length === 0 && (
          <div className="bk-empty">
            <p className="muted">No free times in {fmt.month.format(month)}.</p>
            <button type="button" className="secondary" onClick={() => shift(1)}>Check next month →</button>
          </div>
        )}
        {day && times.length > 0 && (
          <>
            <h3>{fmt.long.format(new Date(times[0]))}</h3>
            <div className="bk-slots" role="group" aria-label={fmt.long.format(new Date(times[0]))}>
              {times.map((s) => (
                <button key={s} type="button" className="bk-slot" onClick={() => setPicked(s)}>{fmt.time.format(new Date(s))}</button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
