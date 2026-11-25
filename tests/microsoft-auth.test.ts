import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { sql } from '@/lib/db'
import { decrypt } from '@/lib/crypto'
import { recordGoogleError } from '@/lib/meetings'
import { ProviderAuthError } from '@/lib/provider'
import { accessToken, forgetTokens } from '@/lib/microsoft/real'
import { GET as start } from '@/app/api/auth/google/route'
import { GET as callback } from '@/app/api/auth/callback/route'
import { microsoftInstall, MS_CLIENT, MS_TENANT, reset } from './helpers'

// Microsoft's endpoints are mocked at the fetch level. shortcut: hand-written responses in the documented shape;
// swap in recorded ones from tests/fixtures/graph/ (01–07: token and /me exchanges) when these tests next change.

const jar = { set: [] as string[] }
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: 'meet.example.test' }),
  cookies: async () => ({ get: () => undefined, set: (name: string) => jar.set.push(name), delete: () => {} }),
}))

const TENANT = MS_TENANT
const CLIENT = MS_CLIENT
const idToken = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

type Me = { mail?: string | null; userPrincipalName?: string; displayName?: string; userType?: string }
let me: Me
let tid: string
let photo: Uint8Array | null
let tokenReply: () => Response
const calls: { url: string; body: string }[] = []

beforeEach(async () => {
  await reset()
  jar.set = []
  calls.length = 0
  forgetTokens()
  me = { mail: 'ana@contoso.test', userPrincipalName: 'ana@contoso.onmicrosoft.com', displayName: 'Ana Ortiz', userType: 'Member' }
  tid = TENANT
  photo = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
  let n = 0
  tokenReply = () => json({ access_token: `at-${++n}`, refresh_token: `rt-${n}`, expires_in: 3600, scope: 'User.Read Calendars.ReadWrite Mail.Send', id_token: idToken({ tid, aud: CLIENT, oid: 'o1' }) })
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), body: String(init?.body ?? '') })
    if (String(url).endsWith('/oauth2/v2.0/token')) return tokenReply()
    if (String(url).includes('/me/photos/')) return photo ? new Response(Buffer.from(photo)) : json({ error: { code: 'ImageNotFound' } }, 404)
    if (String(url).includes('graph.microsoft.com/v1.0/me')) return json(me)
    throw new Error(`unexpected fetch ${url}`)
  })
  await microsoftInstall.on()
})
afterEach(() => vi.unstubAllGlobals())
afterAll(microsoftInstall.back)

const signIn = () =>
  callback(new NextRequest('http://meet.example.test/api/auth/callback?state=st&code=the-code', {
    headers: { host: 'meet.example.test', cookie: 'oauth_state=st.signin' },
  }))
const location = (r: Response) => decodeURIComponent(r.headers.get('location') ?? '')

describe('Microsoft sign-in', () => {
  it('starts at the configured tenant’s authorize endpoint with the delegated scopes', async () => {
    const r = await start(new NextRequest('http://meet.example.test/api/auth/google', { headers: { host: 'meet.example.test' } }))
    const url = new URL(r.headers.get('location')!)
    expect(url.origin + url.pathname).toBe(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/authorize`)
    expect(url.searchParams.get('client_id')).toBe(CLIENT)
    expect(url.searchParams.get('scope')).toBe('openid email profile offline_access User.Read Calendars.ReadWrite Mail.Send')
    expect(r.headers.get('set-cookie')).toContain('oauth_state=')
  })

  it('signs in a member of the tenant, stores the refresh token encrypted and copies the photo once', async () => {
    const r = await signIn()
    expect(location(r)).toBe('https://meet.example.test/')
    expect(jar.set).toHaveLength(1) // the session cookie
    const [u] = await sql`SELECT email, name, refresh_token, photo_type FROM users`
    expect(u).toMatchObject({ email: 'ana@contoso.test', name: 'Ana Ortiz', photoType: 'image/jpeg' })
    expect(decrypt(u.refreshToken)).toBe('rt-1')
    expect(calls[0].body).toContain('client_secret=ms-secret')

    // a later sign-in leaves a photo the user changed alone
    await sql`UPDATE users SET photo = NULL, photo_type = NULL`
    await signIn()
    const [again] = await sql`SELECT photo_type FROM users`
    expect(again.photoType).toBeNull()
  })

  it('accepts staff on any email domain of the tenant, and skips a missing photo silently', async () => {
    me = { mail: null, userPrincipalName: 'bo@fabrikam.test', displayName: 'Bo', userType: 'Member' }
    photo = null
    expect(location(await signIn())).toBe('https://meet.example.test/')
    const [u] = await sql`SELECT email, photo FROM users`
    expect(u).toEqual({ email: 'bo@fabrikam.test', photo: null })
  })

  it('refuses another tenant and guest accounts, with a clear message', async () => {
    tid = '99999999-0000-0000-0000-000000000000'
    expect(location(await signIn())).toContain('Sign in with your work account of this company’s Microsoft 365.')
    tid = TENANT
    me = { ...me, userType: 'Guest', userPrincipalName: 'eve_gmail.com#EXT#@contoso.onmicrosoft.com', mail: 'eve@gmail.com' }
    expect(location(await signIn())).toContain('Guest accounts can’t sign in.')
    expect(await sql`SELECT 1 FROM users`).toHaveLength(0)
    expect(jar.set).toHaveLength(0)
  })

  it('says the secret is broken when Microsoft refuses the client', async () => {
    tokenReply = () => json({ error: 'invalid_client', error_codes: [7000222] }, 401)
    expect(location(await signIn())).toContain('client secret expired or was deleted')
  })
})

describe('Microsoft tokens', () => {
  it('stores the rotated refresh token on every refresh, and the next refresh uses it', async () => {
    await signIn()
    const [{ id }] = await sql`SELECT id FROM users`
    calls.length = 0
    expect(await accessToken(id)).toBe('at-2')
    forgetTokens()
    expect(await accessToken(id)).toBe('at-3')
    expect(new URLSearchParams(calls[0].body).get('refresh_token')).toBe('rt-1')
    expect(new URLSearchParams(calls[1].body).get('refresh_token')).toBe('rt-2')
    const [u] = await sql`SELECT refresh_token FROM users`
    expect(decrypt(u.refreshToken)).toBe('rt-3')
  })

  it('refreshes once when several calls need a token at the same time', async () => {
    await signIn()
    const [{ id }] = await sql`SELECT id FROM users`
    calls.length = 0
    expect(new Set(await Promise.all([accessToken(id), accessToken(id), accessToken(id)])).size).toBe(1)
    expect(calls).toHaveLength(1)
  })

  it('an expired secret marks access broken with the renewal steps for the admin banner', async () => {
    await signIn()
    const [{ id }] = await sql`SELECT id FROM users`
    tokenReply = () => json({ error: 'invalid_client', error_codes: [7000222] }, 401)
    const e = await accessToken(id).catch((x) => x)
    expect(e).toBeInstanceOf(ProviderAuthError)
    await recordGoogleError(id, e)
    const [u] = await sql`SELECT sync_error FROM users`
    expect(u.syncError).toContain('Certificates & secrets')
  })

  it('a revoked refresh token asks the user to sign in again', async () => {
    await signIn()
    const [{ id }] = await sql`SELECT id FROM users`
    tokenReply = () => json({ error: 'invalid_grant', error_codes: [70008] }, 400)
    const e = await accessToken(id).catch((x) => x)
    expect(e).toBeInstanceOf(ProviderAuthError)
    expect(e.shown).toBeUndefined()
  })
})
