import { requireAdmin } from '@/lib/session'
import { sql } from '@/lib/db'
import { isFake } from '@/lib/provider'
import { rotateGoogleAction } from '../actions'
import { CredentialsForm } from '../../setup/SetupForms'

// The connection page for both providers; the path keeps its old name.
export default async function GoogleConnection({ searchParams }: { searchParams: Promise<{ error?: string; saved?: string }> }) {
  const user = await requireAdmin()
  const sp = await searchParams
  const [s] = await sql<{ provider: 'google' | 'microsoft'; googleClientId: string | null; tenantId: string | null; secretExpiresOn: string | null; allowedDomain: string; googleTestedAt: Date | null }[]>`
    SELECT provider, google_client_id, tenant_id, secret_expires_on::text, allowed_domain, google_tested_at FROM install_settings WHERE id = 1`
  const ms = s?.provider === 'microsoft'
  const tested = s?.googleTestedAt ? s.googleTestedAt.toLocaleString('en-GB', { timeZone: user.timezone, dateStyle: 'medium', timeStyle: 'short' }) : 'not since it was imported from the server settings'
  return (
    <div className="narrow">
      <div className="page-head">
        <div>
          <h1>{ms ? 'Microsoft' : 'Google'} connection</h1>
          <p className="muted">{ms ? 'The Entra app your team signs in with. Every member account of your Microsoft 365 tenant can sign in; guests can’t.' : <>The OAuth client your team signs in with. Accounts from <b>@{s?.allowedDomain}</b> can sign in.</>}</p>
        </div>
      </div>
      {sp.saved && <p className="notice" role="status">The new credentials passed the test sign-in and are saved.</p>}
      {sp.error && <p className="notice warn" role="alert">{sp.error} The current credentials are unchanged.</p>}
      <section className="card stack">
        <dl>
          {ms && <><dt>Directory (tenant) ID</dt><dd><code>{s?.tenantId}</code></dd></>}
          <dt>{ms ? 'Application (client) ID' : 'Client ID'}</dt><dd><code>{s?.googleClientId ?? 'none'}</code></dd>
          {ms && <><dt>Secret expires</dt><dd>{s?.secretExpiresOn ? new Date(`${s.secretExpiresOn}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', dateStyle: 'long' }) : 'unknown'}</dd></>}
          <dt>Last tested</dt><dd>{tested}</dd>
        </dl>
      </section>
      <section className="card stack">
        <h2>{ms ? 'Renew the secret' : 'Replace the credentials'}</h2>
        {ms ? (
          <p className="muted">In Entra ID, open the app’s <b>Certificates &amp; secrets</b>, create a new client secret, and enter its Value and expiry date here with the same tenant and application IDs. Nothing changes until you pass a test sign-in. Nobody else has to sign in again. Delete the old secret in Entra afterwards.</p>
        ) : (
          <p className="muted">For a new client secret, or a new OAuth client. Nothing changes until you pass a test sign-in with the new credentials. A new <b>Client ID</b> signs everyone else out of Google: they’ll see “Sign in again” at the top of the page. A new secret for the same client changes nothing for them.</p>
        )}
        <CredentialsForm action={rotateGoogleAction} submit="Test sign-in and save" fake={isFake} provider={ms ? 'microsoft' : 'google'} />
      </section>
    </div>
  )
}
