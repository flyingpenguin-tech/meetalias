'use client'

import { ConfirmButton } from '../ConfirmButton'
import { useActionState } from 'react'
import type { FormState } from '../actions'
import { useCloseOnSave } from '../ui'

type Action = (s: FormState, fd: FormData) => Promise<FormState>
const empty: FormState = { errors: {}, values: {} }

function Err({ state, k }: { state: FormState; k: string }) {
  return state.errors[k] ? <span className="error" id={`${k}-error`}>{state.errors[k]}</span> : null
}
const described = (s: FormState, k: string) => (s.errors[k] ? { 'aria-invalid': true, 'aria-describedby': `${k}-error` } : {})

export function NameForm({ action, initial, label, submit }: { action: Action; initial: string; label: string; submit: string }) {
  const [s, act, pending] = useActionState(action, { errors: {}, values: { name: initial } })
  useCloseOnSave(s)
  return (
    <form action={act} className="stack">
      <label>
        {label}
        <input name="name" required maxLength={200} defaultValue={s.values.name} key={s.values.name} {...described(s, 'name')} />
        <Err state={s} k="name" />
      </label>
      <div className="form-foot"><button type="submit" disabled={pending}>{submit}</button></div>
    </form>
  )
}

export function ContactForm({ action, initial, submit, onRemove }: {
  action: Action
  initial?: { name: string; email: string }
  submit: string
  onRemove?: () => Promise<void>
}) {
  const [s, act, pending] = useActionState<FormState, FormData>(action, initial ? { errors: {}, values: { ...initial } } : empty)
  useCloseOnSave(s)
  return (
    <form action={act} className="stack">
      <div className="row">
        <label>
          Name
          <input name="name" maxLength={200} defaultValue={s.values.name} />
        </label>
        <label>
          Email
          <input name="email" type="email" required defaultValue={s.values.email} {...described(s, 'email')} />
          <Err state={s} k="email" />
        </label>
      </div>
      <div className="form-foot">
        <button type="submit" disabled={pending}>{submit}</button>
        {onRemove && <ConfirmButton formAction={onRemove} formNoValidate className="danger" confirm="Remove" message="Remove this contact from the client?">Remove</ConfirmButton>}
      </div>
    </form>
  )
}
