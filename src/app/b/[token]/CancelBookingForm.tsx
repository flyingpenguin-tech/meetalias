'use client'

import { ConfirmButton } from '../../ConfirmButton'
import { useActionState } from 'react'
import type { FormState } from '../../actions'

export function CancelBookingForm({ action }: { action: (s: FormState, fd: FormData) => Promise<FormState> }) {
  const [state, act, pending] = useActionState(action, { errors: {}, values: {} })
  return (
    <form action={act} className="card stack" style={{ display: 'grid', gap: 12 }}>
      {state.errors.form && <p className="notice warn" role="alert">{state.errors.form}</p>}
      <label>
        Reason <span className="hint">optional</span>
        <textarea name="reason" rows={2} maxLength={1000} defaultValue={state.values.reason} />
      </label>
      <div>
        <ConfirmButton className="danger" disabled={pending} confirm="Cancel meeting" message="Cancel this meeting? Everyone invited gets a cancellation email.">{pending ? 'Cancelling…' : 'Cancel meeting'}</ConfirmButton>
      </div>
    </form>
  )
}
