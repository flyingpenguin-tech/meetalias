'use client'

import { useActionState } from 'react'
import type { FormState } from '../../actions'

/** One button: a person confirms, while link-checking mail scanners that only open the page don't. */
export function ConfirmForm({ action, again }: { action: (s: FormState) => Promise<FormState>; again: string }) {
  const [state, act, pending] = useActionState(action, { errors: {}, values: {} })
  return (
    <form action={act} className="stack" style={{ display: 'grid', gap: 12 }}>
      {state.errors.form && <p className="notice warn" role="alert">{state.errors.form} <a href={again}>Pick another time</a></p>}
      <div>
        <button type="submit" disabled={pending}>{pending ? 'Confirming…' : 'Confirm booking'}</button>
      </div>
    </form>
  )
}
