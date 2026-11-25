// Microsoft sign-in through the customer's own Entra tenant: the authorize URL, the code and refresh-token steps,
// the account checks (tenant, no guests) and the profile photo. Delegated permissions only.

// fake mode (tests, GOOGLE_FAKE=1): codes `fake:<email>:<what fails>` sign in without Microsoft; a function, not an import, to avoid an import cycle
const isFake = () => process.env.GOOGLE_FAKE === '1'

export const LOGIN = 'https://login.microsoftonline.com'
export const GRAPH = 'https://graph.microsoft.com/v1.0'
export const SCOPES = ['openid', 'email', 'profile', 'offline_access', 'User.Read', 'Calendars.ReadWrite', 'Mail.Send']

export type Client = { id: string; secret: string; tenantId: string }
export type Tokens = { accessToken: string; refreshToken: string | null; expiresIn: number; scope: string; idToken?: string }
export type Account = { email: string; name: string; tenantId: string; clientId: string; guest: boolean }

/** `code` is Entra's error (invalid_client, invalid_grant…); `aadsts` its number, e.g. 7000222 for an expired secret. */
export class OAuthError extends Error {
  constructor(readonly code: string, readonly aadsts: number | null = null) {
    super(aadsts ? `${code} (AADSTS${aadsts})` : code)
  }
}

/** The secret (or the app) is no longer valid: the admin must fix it, signing in again doesn't help. */
export const isClientError = (e: unknown) => e instanceof OAuthError && (e.code === 'invalid_client' || e.code === 'unauthorized_client')

export const RENEW_SECRET =
  'The Microsoft client secret has expired or was deleted. An admin creates a new one in Entra ID (App registrations → this app → Certificates & secrets) and enters it on the Microsoft connection page; nobody has to sign in again.'

export function authorizeUrl(c: { id: string; tenantId: string }, redirectUri: string, state: string, prompt = 'select_account') {
  return `${LOGIN}/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/authorize?${new URLSearchParams({
    client_id: c.id, response_type: 'code', response_mode: 'query', redirect_uri: redirectUri, scope: SCOPES.join(' '), state, prompt,
  })}`
}

async function token(c: Client, params: Record<string, string>): Promise<Tokens> {
  const res = await fetch(`${LOGIN}/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/token`, {
    method: 'POST',
    body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, scope: SCOPES.join(' '), ...params }),
  })
  const t = await res.json().catch(() => ({}))
  if (!res.ok || !t.access_token) throw new OAuthError(t.error ?? 'token_failed', t.error_codes?.[0] ?? null)
  return { accessToken: t.access_token, refreshToken: t.refresh_token ?? null, expiresIn: t.expires_in ?? 3600, scope: t.scope ?? '', idToken: t.id_token }
}

/** A new access token. Microsoft usually sends a new refresh token too, and the caller must store it. */
export const refreshTokens = (c: Client, refreshToken: string) => token(c, { grant_type: 'refresh_token', refresh_token: refreshToken })

/** The code-for-tokens step, and who signed in. */
export async function exchangeCode(c: Client, code: string, redirectUri: string): Promise<{ tokens: Tokens; account: Account }> {
  if (isFake() && code.startsWith('fake:')) return fakeExchange(c, code)
  const tokens = await token(c, { grant_type: 'authorization_code', code, redirect_uri: redirectUri })
  // the id_token came straight from the tenant's token endpoint over TLS, so no signature check is needed (OIDC core 3.1.3.7)
  const claims = tokens.idToken ? JSON.parse(Buffer.from(tokens.idToken.split('.')[1], 'base64url').toString('utf8')) : {}
  const res = await fetch(`${GRAPH}/me?$select=displayName,mail,userPrincipalName,userType`, { headers: { authorization: `Bearer ${tokens.accessToken}` } })
  if (!res.ok) throw new OAuthError('me_failed')
  const me = await res.json()
  return {
    tokens,
    account: {
      // the mailbox address; a user without a mailbox has only the sign-in name
      email: String(me.mail || me.userPrincipalName || '').toLowerCase(),
      name: me.displayName ?? '',
      tenantId: claims.tid ?? '',
      clientId: claims.aud ?? '',
      // B2B guests are "Guest"; anything but a plain member is refused
      guest: me.userType !== 'Member',
    },
  }
}

/** Why this account may not sign in, or null. The tenant decides, not the email domain. */
export function accountProblem(a: Account, c: Client, refreshToken: string | null): string | null {
  if (a.clientId !== c.id || a.tenantId !== c.tenantId) return 'Sign in with your work account of this company’s Microsoft 365.'
  if (a.guest) return 'Guest accounts can’t sign in. Use an account of the company itself.'
  if (!a.email) return 'Microsoft did not tell us your email address. Try again.'
  if (!refreshToken) return 'Microsoft did not grant offline access. Try again and accept every permission.'
  return null
}

/** The user's Microsoft profile photo, or null when they have none. */
export async function profilePhoto(accessToken: string): Promise<Uint8Array | null> {
  if (accessToken.startsWith('fake-access')) return null
  const res = await fetch(`${GRAPH}/me/photos/240x240/$value`, { headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(10_000) })
  return res.ok ? new Uint8Array(await res.arrayBuffer()) : null
}

/** `what fails`: secret, tenant, guest, scope or calendar. */
function fakeExchange(c: Client, code: string) {
  const [, email = '', fail = ''] = code.split(':')
  if (fail === 'secret') throw new OAuthError('invalid_client', 7000222)
  return {
    tokens: { accessToken: `fake-access:${fail}`, refreshToken: 'fake-refresh', expiresIn: 3600, scope: fail === 'scope' ? 'User.Read Calendars.ReadWrite' : SCOPES.join(' ') },
    account: { email, name: email.split('@')[0], tenantId: fail === 'tenant' ? 'another-tenant' : c.tenantId, clientId: c.id, guest: fail === 'guest' },
  }
}

/** Whether Graph reads this user's calendar (it fails without an Exchange Online mailbox). */
async function calendarWorks(accessToken: string): Promise<boolean> {
  if (accessToken.startsWith('fake-access')) return !accessToken.endsWith(':calendar')
  const now = new Date()
  const q = new URLSearchParams({ startDateTime: now.toISOString(), endDateTime: new Date(now.getTime() + 3600_000).toISOString(), $top: '1', $select: 'id' })
  const res = await fetch(`${GRAPH}/me/calendarView?${q}`, { headers: { authorization: `Bearer ${accessToken}` } })
  return res.ok
}

/** Plain-language reasons a setup test sign-in fails, or null when it is fine. */
export async function testProblem(t: Tokens, a: Account, c: Client): Promise<string | null> {
  const problem = accountProblem(a, c, t.refreshToken)
  if (problem) return problem
  // Entra may name scopes with or without the Graph prefix
  const granted = new Set(t.scope.split(' ').map((x) => x.replace(/^https:\/\/graph\.microsoft\.com\//i, '').toLowerCase()))
  if (!['calendars.readwrite', 'mail.send'].every((x) => granted.has(x))) {
    return 'The app is missing a permission. Under API permissions, add the delegated Microsoft Graph permissions Calendars.ReadWrite and Mail.Send, click “Grant admin consent”, then try again.'
  }
  if (!(await calendarWorks(t.accessToken))) return 'Microsoft didn’t let us read your calendar. The account needs an Exchange Online mailbox (a Microsoft 365 licence that includes Exchange). Check that, then try again.'
  return null
}

/** Plain-language meaning of an Entra error, from the redirect (`error`, `error_description`) or the token step. */
export function errorText(code: string, aadsts: number | null = null): string {
  const n = aadsts
  if (n === 50011 || n === 500113) return 'The redirect URI in Entra ID doesn’t match. Under Authentication, add exactly the redirect URI shown on this page as a Web platform URI.'
  if (n === 65001 || n === 65004 || n === 90094 || n === 90095 || code === 'consent_required') return 'Admin consent is missing. In Entra ID, open the app’s API permissions and click “Grant admin consent for …”, then try again.'
  if (n === 50020 || n === 90072 || n === 50034) return 'That account isn’t in this tenant. Sign in with a work account of the tenant whose Directory (tenant) ID you entered.'
  if (n === 90002 || n === 900023) return 'No Microsoft tenant has that Directory (tenant) ID. Copy it again from the app’s Overview page.'
  if (n === 700016) return 'This tenant has no app with that Application (client) ID. Copy it again from the app’s Overview page.'
  if (n === 7000222) return 'This client secret has expired. Create a new one under Certificates & secrets, then try again.'
  if (n === 7000215 || code === 'invalid_client') return 'The client secret is wrong. Paste the secret’s Value, not its Secret ID.'
  if (code === 'access_denied') return 'Sign-in was cancelled.'
  return `Microsoft sign-in failed (${n ? `AADSTS${n}` : code}). Check the steps above and try again.`
}

/** The AADSTS number in an `error_description`. */
export const aadstsOf = (description: string | null) => Number(/AADSTS(\d+)/.exec(description ?? '')?.[1]) || null
