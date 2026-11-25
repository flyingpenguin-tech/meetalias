'use client'

import { useActionState } from 'react'
import type { FormState } from './form'

/** Starts an instant meeting, optionally on a link of your own. */
export function InstantForm({ action }: { action: (s: FormState, fd: FormData) => Promise<FormState> }) {
  const [s, act, pending] = useActionState(action, { errors: {}, values: { slug: '' } })
  const err = s.errors.slug || s.errors.form
  return (
    <form action={act} className="stack">
      <p className="muted">Starts now and blocks the next 30 minutes in your calendar.</p>
      <label>
        Link <span className="hint">optional; leave empty for a random one nobody can guess</span>
        <input name="slug" defaultValue={s.values.slug} placeholder="e.g. quick-chat" pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={60}
          aria-invalid={!!err} aria-describedby={err ? 'instant-error' : undefined} />
        {err && <span className="error" id="instant-error">{err}</span>}
      </label>
      <div className="form-foot"><button type="submit" disabled={pending}>Start now</button></div>
    </form>
  )
}
