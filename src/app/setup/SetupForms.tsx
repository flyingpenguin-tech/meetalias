'use client'

import { useActionState, useEffect } from 'react'
import type { FormState } from '../actions'

type Action = (s: FormState, fd: FormData) => Promise<FormState>

function Err({ s, k }: { s: FormState; k: string }) {
  return s.errors[k] ? <span className="error" id={`${k}-error`}>{s.errors[k]}</span> : null
}
const described = (s: FormState, k: string) => (s.errors[k] ? { 'aria-invalid': true, 'aria-describedby': `${k}-error` } : {})

/**
 * The OAuth credentials; the secret field is never filled back in. Microsoft adds the tenant and the secret's expiry date.
 * `fake`: test runs pick the account to sign in as, and what should fail.
 */
export function CredentialsForm({ action, submit, fake, provider = 'google' }: { action: Action; submit: string; fake: boolean; provider?: 'google' | 'microsoft' }) {
  const [s, act, pending] = useActionState(action, { errors: {}, values: {} })
  const ms = provider === 'microsoft'
  // on to the provider for the test sign-in (a full page load, so the browser sends its cookies)
  useEffect(() => {
    if (s.values.next?.startsWith('/api/auth/google')) window.location.assign(s.values.next)
  }, [s.values.next])
  // Microsoft: the secret first, while its value is still on screen (Entra shows it once); the IDs are on Overview
  const clientField = (
    <label>
      {ms ? 'Application (client) ID' : 'Client ID'}
      <input name="clientId" required autoComplete="off" spellCheck={false} defaultValue={s.values.clientId} {...described(s, 'clientId')} />
      <Err s={s} k="clientId" />
    </label>
  )
  return (
    <form action={act} className="stack">
      <input type="hidden" name="provider" value={provider} />
      {s.errors.form && <p className="notice warn" role="alert">{s.errors.form}</p>}
      {!ms && clientField}
      <label>
        {ms ? 'Client secret value' : 'Client secret'} <span className="hint">stored encrypted; nobody can read it back, not even admins</span>
        <input name="clientSecret" type="password" required autoComplete="off" {...described(s, 'clientSecret')} />
        <Err s={s} k="clientSecret" />
      </label>
      {ms && (
        <label>
          Secret expires <span className="hint">the date in the secret’s Expires column; admins are reminded 30 and 7 days before</span>
          <input name="expiresOn" type="date" required defaultValue={s.values.expiresOn} {...described(s, 'expiresOn')} />
          <Err s={s} k="expiresOn" />
        </label>
      )}
      {ms && (
        <label>
          Directory (tenant) ID
          <input name="tenantId" required autoComplete="off" spellCheck={false} defaultValue={s.values.tenantId} {...described(s, 'tenantId')} />
          <Err s={s} k="tenantId" />
        </label>
      )}
      {ms && clientField}
      {fake && (
        <div className="row">
          <label>
            Test account <span className="hint">fake sign-in only</span>
            <input name="email" type="email" defaultValue={s.values.email} />
          </label>
          <label>
            Make it fail <span className="hint">fake sign-in only</span>
            <select name="fail" defaultValue="">
              <option value="">No</option>
              {(ms ? ['secret', 'tenant', 'guest', 'scope', 'calendar'] : ['secret', 'scope', 'freebusy']).map((f) => <option key={f}>{f}</option>)}
            </select>
          </label>
        </div>
      )}
      <div className="form-foot"><button type="submit" disabled={pending}>{pending || s.values.next ? 'Checking…' : submit}</button></div>
    </form>
  )
}

export function FirstBrandForm({ action, origin }: { action: Action; origin: string }) {
  const [s, act, pending] = useActionState(action, { errors: {}, values: { color: '#2557c9' } })
  return (
    <form action={act} className="stack">
      {s.errors.form && <p className="notice warn" role="alert">{s.errors.form}</p>}
      <label>
        Name <span className="hint">your company or site, e.g. “Acme”</span>
        <input name="name" required maxLength={80} defaultValue={s.values.name} {...described(s, 'name')} />
        <Err s={s} k="name" />
      </label>
      <div className="row">
        <label>
          Accent colour
          <input name="color" type="color" defaultValue={s.values.color} {...described(s, 'color')} />
          <Err s={s} k="color" />
        </label>
        <label>
          Invite sender domain <span className="hint">optional: invites go from you@this-domain (a mail alias)</span>
          <input name="senderDomain" placeholder="example.com" defaultValue={s.values.senderDomain} {...described(s, 'senderDomain')} />
          <Err s={s} k="senderDomain" />
        </label>
      </div>
      <p className="muted">The site will be at <b>{origin}</b>. You can add a logo afterwards under Profile → Brands.</p>
      <div className="form-foot"><button type="submit" disabled={pending}>{pending ? 'Saving…' : 'Finish setup'}</button></div>
    </form>
  )
}
