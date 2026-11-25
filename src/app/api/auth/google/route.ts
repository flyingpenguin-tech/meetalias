import { randomBytes } from 'node:crypto'
import { NextResponse, type NextRequest } from 'next/server'
import { authOrigin } from '@/lib/brand'
import { isSetupDone, secureCookies } from '@/lib/brands-config'
import { install } from '@/lib/install'
import { isFake } from '@/lib/provider'
import { fakeCode, SCOPES } from '@/lib/google/oauth'
import { openPending, PENDING_COOKIE } from '@/lib/setup'
import { authorizeUrl } from '@/lib/microsoft/oauth'

// The sign-in start for both providers; the path keeps its old name, it's on every install's login page.
/** Normal sign-in, or (`?test=1`) a test sign-in with credentials waiting in the pending cookie: setup, or an admin replacing them. */
export async function GET(req: NextRequest) {
  const origin = authOrigin(req.headers, req.nextUrl.protocol)
  const pending = req.nextUrl.searchParams.has('test') ? openPending(req.cookies.get(PENDING_COOKIE)?.value) : null
  const settings = pending ? null : await install()
  const clientId = pending?.id ?? settings?.googleClientId
  if (!clientId) return NextResponse.redirect(`${origin}${isSetupDone() ? '/login' : '/setup'}?error=${encodeURIComponent('This site is not set up for sign-in yet.')}`)
  const state = randomBytes(24).toString('base64url')
  const mode = pending ? 'test' : 'signin'
  // fake mode (tests): straight back with a code naming the test account, for either provider
  const fake = isFake && !origin.startsWith('https://')
  const tenantId = pending?.tenantId ?? settings?.tenantId
  if ((pending?.provider ?? settings?.provider) === 'microsoft' && tenantId && !fake) {
    return withState(NextResponse.redirect(authorizeUrl({ id: clientId, tenantId }, `${origin}/api/auth/callback`, state)), state, mode)
  }
  const url = fake
    ? new URL(`${origin}/api/auth/callback?${new URLSearchParams({ state, code: fakeCode(pending?.email ?? '', req.nextUrl.searchParams.get('fail') ?? '') })}`)
    : new URL('https://accounts.google.com/o/oauth2/v2/auth')
  if (!isFake) {
    url.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: `${origin}/api/auth/callback`,
      response_type: 'code',
      scope: SCOPES.join(' '),
      access_type: 'offline', // refresh token so the app can act while the user is offline
      ...(settings ? { hd: settings.allowedDomain } : {}),
      state,
      // a test sign-in must show every permission and return a refresh token; otherwise only when we still need one
      ...(pending || req.nextUrl.searchParams.has('consent') ? { prompt: 'consent' } : { prompt: 'select_account' }),
    }).toString()
  }
  return withState(NextResponse.redirect(url), state, mode)
}

function withState(res: NextResponse, state: string, mode: 'test' | 'signin') {
  res.cookies.set('oauth_state', `${state}.${mode}`, { httpOnly: true, sameSite: 'lax', path: '/api/auth', maxAge: 600, secure: secureCookies() })
  return res
}
