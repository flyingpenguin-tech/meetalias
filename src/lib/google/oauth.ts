import { isFake } from '@/lib/provider'

// The code-for-tokens step of Google sign-in, and the checks a setup test sign-in needs. Fake mode simulates them.

export type Claims = { aud?: string; email?: string; email_verified?: boolean; hd?: string; name?: string; picture?: string }
export type SignIn = { claims: Claims; refreshToken: string | null; accessToken: string; scope: string }
export class OAuthError extends Error {}

export const SCOPES = [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.freebusy',
  'https://www.googleapis.com/auth/gmail.send',
]

/** Fake mode: the code is `fake:<email>:<what fails>`; `what fails` is secret, scope or freebusy. */
export const fakeCode = (email: string, fail = '') => `fake:${email}:${fail}`

export async function exchangeCode(client: { id: string; secret: string }, code: string, redirectUri: string): Promise<SignIn> {
  if (isFake) {
    const [, email = '', fail = ''] = code.split(':')
    if (fail === 'secret') throw new OAuthError('invalid_client')
    const domain = email.split('@')[1]
    const personal = /^(gmail|googlemail)\.com$/.test(domain)
    return {
      claims: { aud: client.id, email, email_verified: true, hd: personal ? undefined : domain, name: email.split('@')[0] },
      refreshToken: `fake-refresh:${fail}`,
      accessToken: `fake-access:${fail}`,
      scope: SCOPES.filter((s) => fail !== 'scope' || !s.endsWith('gmail.send')).join(' '),
    }
  }
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: client.id, client_secret: client.secret }),
  })
  const tok = await res.json()
  if (!res.ok || !tok.id_token) throw new OAuthError(tok.error ?? 'token_failed')
  // id_token came straight from Google's token endpoint over TLS, so no signature check is needed (OIDC core 3.1.3.7)
  const claims = JSON.parse(Buffer.from(tok.id_token.split('.')[1], 'base64url').toString('utf8'))
  return { claims, refreshToken: tok.refresh_token ?? null, accessToken: tok.access_token, scope: tok.scope ?? '' }
}

/** Whether the Calendar API answers for this token (it fails when the API isn't enabled in the Cloud project). */
export async function calendarWorks(accessToken: string): Promise<boolean> {
  if (isFake) return !accessToken.endsWith(':freebusy')
  const now = new Date()
  const res = await fetch('https://www.googleapis.com/calendar/v3/freeBusy', {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ timeMin: now.toISOString(), timeMax: new Date(now.getTime() + 3600_000).toISOString(), items: [{ id: 'primary' }] }),
  })
  return res.ok
}

/** Plain-language reasons a setup test sign-in fails, or null when it is fine. */
export async function testProblem(s: SignIn, clientId: string): Promise<string | null> {
  const c = s.claims
  if (c.aud !== clientId || !c.email || !c.email_verified) return 'Google did not confirm the account. Try again.'
  if (!c.hd) return 'Sign in with your company Google Workspace account, not a personal Gmail account.'
  const granted = new Set(s.scope.split(' '))
  if (!SCOPES.slice(3).every((x) => granted.has(x))) return 'Allow every permission Google asks for (Calendar and sending email). Check that all three scopes are on the consent screen, then try again.'
  if (!s.refreshToken) return 'Google did not grant offline access. Try again and accept every permission.'
  if (!(await calendarWorks(s.accessToken))) return 'The Google Calendar API answered with an error. Enable the Google Calendar API and the Gmail API in your Cloud project, then try again.'
  return null
}

/** Plain-language meaning of an error from the token step or from Google's own error redirect. */
export function oauthErrorText(code: string): string {
  if (code === 'invalid_client' || code === 'unauthorized_client') return 'The client ID or client secret is wrong. Copy both again from Google Cloud Console.'
  if (code === 'redirect_uri_mismatch') return 'The redirect URI in Google Cloud Console does not match. Copy it again from this page.'
  if (code === 'access_denied') return 'Sign-in was cancelled, or this account may not use the app. With an "Internal" app, use an account of the same Workspace.'
  if (code === 'org_internal') return 'This OAuth app is "Internal" to another Workspace. Sign in with an account of the Workspace that owns the Cloud project.'
  return `Google sign-in failed (${code}). Check the steps above and try again.`
}
