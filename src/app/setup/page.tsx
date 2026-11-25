import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { originOf } from '@/lib/brand'
import { isSetupDone } from '@/lib/brands-config'
import { install } from '@/lib/install'
import { isFake } from '@/lib/provider'
import { SCOPES } from '@/lib/google/oauth'
import { SCOPES as MS_SCOPES } from '@/lib/microsoft/oauth'
import { isWizard, WIZARD_COOKIE } from '@/lib/setup'
import { CopyValue } from '../CopyLink'
import { setupBrandAction, setupGoogleAction } from './actions'
import { CredentialsForm, FirstBrandForm } from './SetupForms'
import Link from 'next/link'

export const dynamic = 'force-dynamic'

export default async function Setup({ searchParams }: { searchParams: Promise<{ error?: string; expired?: string; provider?: string }> }) {
  if (isSetupDone()) redirect('/')
  const sp = await searchParams
  if (!isWizard((await cookies()).get(WIZARD_COOKIE)?.value)) {
    return (
      <div className="message">
        <h1>Not set up yet</h1>
        <p className="muted">This meetings site hasn’t been set up. If you run it, open the setup link from the server log.</p>
        {sp.expired && <p className="notice warn" role="alert">That setup link was already used or has expired. Get a new one with <code>node scripts/setup-link.mjs</code> on the server.</p>}
      </div>
    )
  }
  const h = await headers()
  const origin = originOf(h, h.get('x-forwarded-proto') ?? 'http')
  const redirectUri = `${origin}/api/auth/callback`
  const done = await install()
  const ms = sp.provider === 'microsoft'
  const step = (title: string, body: React.ReactNode) => <li><h3>{title}</h3><div>{body}</div></li>
  return (
    <div className="narrow setup-wizard">
      <h1>Set up Meetings</h1>
      <ol className="progress" aria-label="Setup steps">
        <li aria-current={!done ? 'step' : undefined} className={done ? 'done' : undefined}><span>1</span> Connect your accounts</li>
        <li aria-current={done ? 'step' : undefined}><span>2</span> Your site</li>
      </ol>
      {sp.error && <p className="notice warn" role="alert">{sp.error}</p>}
      {!done ? (
        <section className="card stack">
          <h2>Where are your company’s email and calendars?</h2>
          <nav className="tabs provider-tabs" aria-label="Where your company’s email and calendars are">
            <Link href="/setup" aria-current={!ms ? 'page' : undefined}>Google Workspace</Link>
            <Link href="/setup?provider=microsoft" aria-current={ms ? 'page' : undefined}>Microsoft 365</Link>
          </nav>
          {ms ? (
            <>
              <div className="setup-intro">
                <p>Meetings creates Outlook events with Teams links in your team’s own calendars, and Exchange sends the invites. For that it needs an app registration in your company’s Entra ID.</p>
                <p className="meta"><span>About 10 minutes</span><span>You need: Global or Application Administrator</span></p>
              </div>
              <ol className="tutorial">
                {step('Register an app', <p>Open <a href="https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade" target="_blank" rel="noreferrer">Entra admin center → App registrations</a>, signed in with your work account, and click <b>New registration</b>.</p>)}
                {step('Name it and add the redirect URI', <>
                  <p>Name it (e.g. “Meetings”), choose <b>Accounts in this organizational directory only</b>, and under <b>Redirect URI</b> pick <b>Web</b> with this address:</p>
                  <CopyValue value={redirectUri} />
                </>)}
                {step('Add the permissions', <>
                  <p><b>API permissions → Add a permission → Microsoft Graph → Delegated permissions</b>, then add each of these:</p>
                  <div className="chips">{MS_SCOPES.map((x) => <CopyValue key={x} value={x} chip />)}</div>
                </>)}
                {step('Grant admin consent', <p>Click <b>Grant admin consent for</b> your company, so your team isn’t asked one by one.</p>)}
                {step('Create a client secret', <p><b>Certificates &amp; secrets → New client secret.</b> Its <b>Value</b> is shown only once, so paste it into the form below right away, with the date in <b>Expires</b>.</p>)}
                {step('Paste the details here', <>
                  <p>Paste the secret’s <b>Value</b> while it’s still on screen, then the <b>Directory (tenant) ID</b> and <b>Application (client) ID</b> from the app’s <b>Overview</b>.</p>
                  <CredentialsForm action={setupGoogleAction} submit="Test sign-in with Microsoft" fake={isFake} provider="microsoft" />
                  <p className="hint">Next you sign in with your work account. That proves the app works, makes you the first admin, and lets everyone in your Microsoft 365 sign in. Guest accounts can’t.</p>
                </>)}
              </ol>
            </>
          ) : (
            <>
              <div className="setup-intro">
                <p>Meetings creates Calendar events with Meet links and sends invites from your team’s own Google accounts. For that it needs an OAuth client from your Workspace’s Google Cloud project.</p>
                <p className="meta"><span>About 10 minutes</span><span>You need: permission to create Google Cloud projects</span></p>
              </div>
              <ol className="tutorial">
                {step('Create a project', <p>Open <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">Google Cloud Console</a>, signed in with your work account, and create a project (e.g. “Meetings”).</p>)}
                {step('Turn on the APIs', <p><b>APIs &amp; Services → Library</b>: enable the <b>Google Calendar API</b> and the <b>Gmail API</b>.</p>)}
                {step('Set up the consent screen', <p><b>Google Auth Platform → Branding</b>: choose user type <b>Internal</b>, so only your Workspace can sign in.</p>)}
                {step('Add the scopes', <>
                  <p><b>Data Access</b>: add these scopes.</p>
                  <div className="chips">{SCOPES.slice(3).map((x) => <CopyValue key={x} value={x} chip />)}</div>
                </>)}
                {step('Create the OAuth client', <>
                  <p><b>Clients</b>: create an OAuth client of type <b>Web application</b> with this authorized redirect URI:</p>
                  <CopyValue value={redirectUri} />
                </>)}
                {step('Paste the client here', <>
                  <p>The new client’s <b>Client ID</b> and <b>Client secret</b>:</p>
                  <CredentialsForm action={setupGoogleAction} submit="Test sign-in with Google" fake={isFake} />
                  <p className="hint">Next you sign in with your work account. That proves the client works, makes you the first admin, and lets everyone with an @your-company address sign in.</p>
                </>)}
              </ol>
            </>
          )}
        </section>
      ) : (
        <section className="card stack">
          <h2>Your site</h2>
          <p className="notice">{done.provider === 'microsoft' ? <>Microsoft 365 is connected (you signed in as <b>@{done.allowedDomain}</b>).</> : <>Google is connected for <b>@{done.allowedDomain}</b>.</>} Last step: how the site looks to your clients.</p>
          <FirstBrandForm action={setupBrandAction} origin={origin} />
        </section>
      )}
    </div>
  )
}
