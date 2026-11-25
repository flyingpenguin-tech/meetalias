'use client'

import { useActionState } from 'react'
import type { FormState } from './actions'

/** Confirm (for a booker whose email never arrived) or discard a booking that's waiting for confirmation. */
export function HoldActions({ confirm, discard, label }: { confirm: (s: FormState) => Promise<FormState>; discard: () => Promise<void>; label: string }) {
  const [state, act, pending] = useActionState(confirm, { errors: {}, values: {} })
  return (
    <>
      <form action={act}><button type="submit" disabled={pending} aria-label={`Confirm ${label}`}>{pending ? 'Confirming…' : 'Confirm'}</button></form>
      <form action={discard}><button type="submit" className="secondary" aria-label={`Discard ${label}`}>Discard</button></form>
      {state.errors.form && <p className="error" role="alert">{state.errors.form}</p>}
    </>
  )
}
