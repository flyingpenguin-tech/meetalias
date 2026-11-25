import { NextResponse, type NextRequest } from 'next/server'
import { encrypt } from '@/lib/crypto'
import { currentUser, isAllowedEmail, isRemoved, startSession, upsertUser } from '@/lib/session'
import { authOrigin, brandOf, canUseBrand } from '@/lib/brand'
import { allowedDomain, googleClient, install, microsoftClient } from '@/lib/install'
import * as ms from '@/lib/microsoft/oauth'
import { savePhoto } from '@/lib/photo'
import { exchangeCode, OAuthError, oauthErrorText, testProblem, type SignIn } from '@/lib/google/oauth'
import { isWizard, openPending, PENDING_COOKIE, saveTestedCredentials, WIZARD_COOKIE, type Pending } from '@/lib/setup'
import type { Install } from '@/lib/install'
import { syncAfterSignIn } from '@/lib/calendar'

/** Every sign-in ends here: the session, then their calendar, so the meeting list has it right away. */
async function signedIn(userId: number) {
  await startSession(userId)
  await syncAfterSignIn(userId)
}

export async function GET(req: NextRequest) {
  const origin = authOrigin(req.headers, req.nextUrl.protocol)
  const p = req.nextUrl.searchParams
  const [state, mode] = (req.cookies.get('oauth_state')?.value ?? '').split('.')
  const done = (to: string) => {
    const out = NextResponse.redirect(`${origin}${to}`)
    out.cookies.delete({ name: 'oauth_state', path: '/api/auth' })
    return out
  }
  const fail = (msg: string) => done(`/login?error=${encodeURIComponent(msg)}`)
  if (!state || p.get('state') !== state) return fail('Sign-in expired, please try again.')
  if (mode === 'test') return testSignIn(req, origin, done)
  if (p.get('error')) return fail('Sign-in was cancelled.')
  if ((await install())?.provider === 'microsoft') return microsoftSignIn(req, origin, done, fail)
  const client = await googleClient()
  if (!client) return fail('This site is not set up for Google sign-in yet.')

  let s: SignIn
  try {
    s = await exchangeCode(client, p.get('code') ?? '', `${origin}/api/auth/callback`)
  } catch {
    return fail('Google sign-in failed.')
  }
  const { claims } = s
  const domain = await allowedDomain()
  if (claims.aud !== client.id || !claims.email || !claims.email_verified || claims.hd !== domain || !(await isAllowedEmail(claims.email))) {
    return fail(`Only @${domain} accounts can sign in.`)
  }
  if (!canUseBrand(claims.email, brandOf(req.headers))) return fail('This site is private. Use your company meetings site instead.')

  if (await isRemoved(claims.email)) return fail('Your access to this site was removed. Ask your admin if this is a mistake.')
  const user = await upsertUser(claims.email, claims.name ?? '', s.refreshToken ? encrypt(s.refreshToken) : null, typeof claims.picture === 'string' ? claims.picture : null)
  // Google only sends a refresh token on first consent; ask again if we never stored one
  if (!user.hasToken) return done('/api/auth/google?consent=1')
  await signedIn(user.id)
  return done('/')
}

/** A test sign-in with new credentials: during setup (the signer becomes the first admin) or an admin replacing them. */
async function testSignIn(req: NextRequest, origin: string, done: (to: string) => NextResponse) {
  const pending = openPending(req.cookies.get(PENDING_COOKIE)?.value)
  // a failed Microsoft setup goes back to the Microsoft tab
  const back = pending?.purpose === 'rotate' ? '/admin/google?' : pending?.provider === 'microsoft' ? '/setup?provider=microsoft&' : '/setup?'
  const fail = (msg: string) => done(`${back}error=${encodeURIComponent(msg)}`)
  if (!pending) return fail('The test sign-in took too long. Enter the credentials again.')
  const current = await install()
  const allowed = pending.purpose === 'setup' ? !current && isWizard(req.cookies.get(WIZARD_COOKIE)?.value) : !!(await currentUser())?.isAdmin
  if (!allowed) return fail('This test sign-in is no longer allowed. Start again.')
  const error = req.nextUrl.searchParams.get('error')
  if (pending.provider === 'microsoft') {
    if (error) return fail(ms.errorText(error, ms.aadstsOf(req.nextUrl.searchParams.get('error_description'))))
    return microsoftTestSignIn(req, origin, pending, current, done, fail)
  }
  if (error) return fail(oauthErrorText(error))

  let s: SignIn
  try {
    s = await exchangeCode(pending, req.nextUrl.searchParams.get('code') ?? '', `${origin}/api/auth/callback`)
  } catch (e) {
    return fail(oauthErrorText(e instanceof OAuthError ? e.message : 'token_failed'))
  }
  const problem = await testProblem(s, pending.id)
  if (problem) return fail(problem)
  const { claims } = s
  if (current && claims.hd !== current.allowedDomain) return fail(`Sign in with an @${current.allowedDomain} account: the new credentials must belong to the same Workspace.`)
  if (await isRemoved(claims.email!)) return fail('This account was removed from the site.')

  const user = await upsertUser(claims.email!, claims.name ?? '', encrypt(s.refreshToken!), typeof claims.picture === 'string' ? claims.picture : null)
  await saveTestedCredentials(pending, claims.hd!, user.id)
  await signedIn(user.id)
  const out = done(pending.purpose === 'rotate' ? '/admin/google?saved=1' : '/setup')
  out.cookies.delete({ name: PENDING_COOKIE, path: '/api/auth' })
  return out
}

/** Normal sign-in on a Microsoft install: any member account of the configured tenant, no guests. */
async function microsoftSignIn(req: NextRequest, origin: string, done: (to: string) => NextResponse, fail: (msg: string) => NextResponse) {
  const client = await microsoftClient()
  if (!client) return fail('This site is not set up for Microsoft sign-in yet.')
  let r: Awaited<ReturnType<typeof ms.exchangeCode>>
  try {
    r = await ms.exchangeCode(client, req.nextUrl.searchParams.get('code') ?? '', `${origin}/api/auth/callback`)
  } catch (e) {
    console.error('Microsoft sign-in failed', (e as Error).message)
    return fail(ms.isClientError(e) ? 'Microsoft sign-in is broken on this site: the app’s client secret expired or was deleted. Ask your admin to renew it.' : 'Microsoft sign-in failed.')
  }
  const { account: a, tokens } = r
  const problem = ms.accountProblem(a, client, tokens.refreshToken)
  if (problem) return fail(problem)
  if (!canUseBrand(a.email, brandOf(req.headers))) return fail('This site is private. Use your company meetings site instead.')
  if (await isRemoved(a.email)) return fail('Your access to this site was removed. Ask your admin if this is a mistake.')

  const user = await upsertUser(a.email, a.name, encrypt(tokens.refreshToken!))
  await firstPhoto(user, tokens.accessToken)
  await signedIn(user.id)
  return done('/')
}

/** The Microsoft half of a test sign-in: the tenant, calendar and mail-send checks, then the credentials are saved. */
async function microsoftTestSignIn(req: NextRequest, origin: string, pending: Pending, current: Install | null, done: (to: string) => NextResponse, fail: (msg: string) => NextResponse) {
  const client = { id: pending.id, secret: pending.secret, tenantId: pending.tenantId ?? '' }
  if (current && current.tenantId !== client.tenantId) return fail('The new credentials must belong to the same Microsoft tenant. Keep the Directory (tenant) ID as it is.')
  let r: Awaited<ReturnType<typeof ms.exchangeCode>>
  try {
    r = await ms.exchangeCode(client, req.nextUrl.searchParams.get('code') ?? '', `${origin}/api/auth/callback`)
  } catch (e) {
    return fail(e instanceof ms.OAuthError ? ms.errorText(e.code, e.aadsts) : ms.errorText('token_failed'))
  }
  const { account: a, tokens } = r
  const problem = await ms.testProblem(tokens, a, client)
  if (problem) return fail(problem)
  if (await isRemoved(a.email)) return fail('This account was removed from the site.')

  const user = await upsertUser(a.email, a.name, encrypt(tokens.refreshToken!))
  await firstPhoto(user, tokens.accessToken)
  await saveTestedCredentials(pending, a.email.split('@')[1], user.id)
  await signedIn(user.id)
  const out = done(pending.purpose === 'rotate' ? '/admin/google?saved=1' : '/setup')
  out.cookies.delete({ name: PENDING_COOKIE, path: '/api/auth' })
  return out
}

/** The Microsoft photo is copied once, on the first sign-in; afterwards it's the user's to change in Profile. Missing or unusable: skipped. */
async function firstPhoto(user: { id: number; created: boolean }, accessToken: string) {
  if (!user.created) return
  const photo = await ms.profilePhoto(accessToken).catch(() => null)
  if (photo) await savePhoto(user.id, photo).catch(() => {})
}
