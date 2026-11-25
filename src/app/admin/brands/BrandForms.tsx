'use client'

import { useActionState } from 'react'
import type { FormState } from '../../actions'
import { useCloseOnSave } from '../../ui'

type Action = (s: FormState, fd: FormData) => Promise<FormState>

function Err({ s, k }: { s: FormState; k: string }) {
  return s.errors[k] ? <span className="error" id={`${k}-error`}>{s.errors[k]}</span> : null
}
const described = (s: FormState, k: string) => (s.errors[k] ? { 'aria-invalid': true, 'aria-describedby': `${k}-error` } : {})
const Saved = ({ s }: { s: FormState }) => (s.values.saved ? <span className="muted" role="status">Saved</span> : null)

export function BrandForm({ action, initial, mail }: { action: Action; initial: Record<string, string>; mail: string }) {
  const [s, act, pending] = useActionState(action, { errors: {}, values: initial })
  useCloseOnSave(s)
  const v = s.values
  return (
    <form action={act} className="stack">
      {s.errors.form && <p className="notice warn" role="alert">{s.errors.form}</p>}
      <div className="row">
        <label>
          Name
          <input name="name" required maxLength={80} defaultValue={v.name} {...described(s, 'name')} />
          <Err s={s} k="name" />
        </label>
        <label>
          Accent colour
          <input name="color" type="color" defaultValue={v.color} {...described(s, 'color')} />
          <Err s={s} k="color" />
        </label>
      </div>
      <div className="row">
        <label>
          Invite sender domain <span className="hint">invites go from you@this-domain (an alias in {mail}); empty = your own address</span>
          <input name="senderDomain" maxLength={200} defaultValue={v.senderDomain} placeholder="example.com" {...described(s, 'senderDomain')} />
          <Err s={s} k="senderDomain" />
        </label>
        <label>
          No-reply address <span className="hint">for confirmations and reminders; empty = as invites</span>
          <input name="noReply" type="email" maxLength={200} defaultValue={v.noReply} {...described(s, 'noReply')} />
          <Err s={s} k="noReply" />
        </label>
      </div>
      <label>
        Owner <span className="hint">only this account can use the site, e.g. a personal one; empty = the whole team</span>
        <input name="owner" type="email" maxLength={200} defaultValue={v.owner} {...described(s, 'owner')} />
        <Err s={s} k="owner" />
      </label>
      <div className="form-foot">
        <button type="submit" disabled={pending}>{pending ? 'Saving…' : 'Save brand'}</button>
        <Saved s={s} />
      </div>
    </form>
  )
}

export function LogoForm({ action, logo, name, maxKb }: { action: Action; logo: { url: string; wordmark: boolean } | null; name: string; maxKb: number }) {
  const [s, act, pending] = useActionState(action, { errors: {}, values: {} })
  return (
    <form action={act} className="stack">
      {logo && <img src={logo.url} alt={`${name} logo`} height={40} className="brand-logo-preview" />}
      <label>
        Logo <span className="hint">PNG, JPEG or WebP, {maxKb} KB at most</span>
        <input type="file" name="logo" accept="image/png,image/jpeg,image/webp" {...described(s, 'logo')} />
        <Err s={s} k="logo" />
      </label>
      <label className="check">
        <input type="checkbox" name="wordmark" defaultChecked={logo?.wordmark} /> The logo already shows the name
      </label>
      <div className="form-foot">
        <button type="submit" name="intent" value="upload" className="secondary" disabled={pending}>Upload logo</button>
        {logo && <button type="submit" name="intent" value="remove" className="link-btn" formNoValidate disabled={pending}>Remove logo</button>}
        <Saved s={s} />
      </div>
    </form>
  )
}

export function NewBrandForm({ action }: { action: Action }) {
  const [s, act, pending] = useActionState(action, { errors: {}, values: { color: '#3776f5' } })
  useCloseOnSave(s)
  return (
    <form action={act} className="stack">
      {s.errors.form && <p className="notice warn" role="alert">{s.errors.form}</p>}
      <div className="row">
        <label>
          Name
          <input name="name" required maxLength={80} defaultValue={s.values.name} {...described(s, 'name')} />
          <Err s={s} k="name" />
        </label>
        <label>
          Accent colour
          <input name="color" type="color" defaultValue={s.values.color} {...described(s, 'color')} />
          <Err s={s} k="color" />
        </label>
      </div>
      <label>
        Domain <span className="hint">where clients open it; you'll get the DNS records to create next</span>
        <input name="domain" required maxLength={253} defaultValue={s.values.domain} placeholder="meet.example.com" {...described(s, 'domain')} />
        <Err s={s} k="domain" />
      </label>
      <div className="form-foot">
        <button type="submit" disabled={pending}>{pending ? 'Adding…' : 'Add brand'}</button>
      </div>
    </form>
  )
}

export function VerifyForm({ action, label }: { action: (s: FormState) => Promise<FormState>; label: string }) {
  const [s, act, pending] = useActionState(action, { errors: {}, values: {} })
  return (
    <form action={act} className="stack">
      {s.errors.form && <p className="notice warn" role="alert">{s.errors.form}</p>}
      <div className="form-foot">
        <button type="submit" disabled={pending} aria-label={`Verify ${label}`}>{pending ? 'Checking…' : 'Verify'}</button>
      </div>
    </form>
  )
}
