import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { sql } from '@/lib/db'
import { decrypt, sign } from '@/lib/crypto'
import { isSetupDone, setSetupDone } from '@/lib/brands-config'
import { install } from '@/lib/install'
import { consumeSetupToken, hasValidSetupToken, issueSetupToken, isWizard, refreshSetupDone, sealPending, wizardToken, type Pending } from '@/lib/setup'
import { sessionToken } from '@/lib/session-token'
import { setAdmin } from '@/lib/session'
import { proxy } from '@/proxy'
import { GET as callback } from '@/app/api/auth/callback/route'
import { makeUser, reset } from './helpers'

// the callback starts sessions and reads the signed-in admin through next/headers
const jar = { session: '' }
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: 'meet.example.test' }),
  cookies: async () => ({ get: () => (jar.session ? { value: jar.session } : undefined), set: () => {}, delete: () => {} }),
}))

const ID = 'new-client.apps.googleusercontent.com'
const restore = async () => {
  await sql`INSERT INTO install_settings (allowed_domain) VALUES ('hooli.test')
    ON CONFLICT (id) DO UPDATE SET allowed_domain = EXCLUDED.allowed_domain, google_client_id = NULL, google_client_secret = NULL`
  await refreshSetupDone()
}

/** The browser coming back from Google's consent screen with the pending credentials. */
function back(p: Pending, email: string, fail = '', cookies: Record<string, string> = {}) {
  const c = { oauth_state: 'st.test', pending_google: sealPending(p), ...cookies }
  return callback(new NextRequest(`http://meet.example.test/api/auth/callback?state=st&code=fake:${email}:${fail}`, {
    headers: { host: 'meet.example.test', cookie: Object.entries(c).map(([k, v]) => `${k}=${v}`).join('; ') },
  }))
}
const location = (r: Response) => decodeURIComponent(r.headers.get('location') ?? '')

beforeEach(async () => {
  await reset()
  jar.session = ''
  await sql`DELETE FROM setup_token`
})
afterAll(restore)

describe('setup link', () => {
  it('works once, is stored only as a hash, and a new one replaces the old', async () => {
    const t = await issueSetupToken()
    const [row] = await sql`SELECT token_hash FROM setup_token`
    expect(row.tokenHash).not.toContain(t)
    expect(await hasValidSetupToken()).toBe(true)
    const newer = await issueSetupToken()
    expect(await consumeSetupToken(t)).toBe(false)
    expect(await consumeSetupToken(newer)).toBe(true)
    expect(await consumeSetupToken(newer)).toBe(false)
  })

  it('expires after 24 hours', async () => {
    const t = await issueSetupToken(new Date(Date.now() - 25 * 3600_000))
    expect(await hasValidSetupToken()).toBe(false)
    expect(await consumeSetupToken(t)).toBe(false)
  })

  it('the wizard cookie is signed and short-lived', () => {
    expect(isWizard(wizardToken())).toBe(true)
    expect(isWizard(wizardToken(Date.now() - 3 * 3600_000))).toBe(false)
    expect(isWizard(sign({ exp: Date.now() + 3600_000 }, 'booking'))).toBe(false) // another kind of token
    expect(isWizard(undefined)).toBe(false)
  })
})

describe('setup mode', () => {
  afterAll(() => setSetupDone(true))

  it('answers only the wizard, its sign-in and the health check; other server actions are refused', () => {
    setSetupDone(false)
    const at = (path: string, headers: Record<string, string> = {}) => proxy(new NextRequest(`http://meet.example.test${path}`, { headers }))
    for (const p of ['/', '/login', '/clients', '/admin/brands', '/someone/intro', '/api/slots']) {
      expect(at(p).headers.get('x-middleware-rewrite')).toBe('http://meet.example.test/setup')
    }
    for (const p of ['/setup', '/setup/start', '/api/auth/google', '/api/auth/callback', '/api/health']) {
      expect(at(p).headers.get('x-middleware-rewrite')).toBeNull()
    }
    expect(at('/', { 'next-action': 'abc' }).status).toBe(503)
    setSetupDone(true)
    expect(at('/clients').headers.get('x-middleware-rewrite')).toBeNull()
  })

  it('an install with settings and brands (e.g. imported from env) is never in setup mode', async () => {
    expect(await refreshSetupDone()).toBe(true)
    await sql`DELETE FROM install_settings`
    expect(await refreshSetupDone()).toBe(false)
    await restore()
  })
})

describe('setup test sign-in', () => {
  const setup: Pending = { id: ID, secret: 'GOCSPX-new-secret', purpose: 'setup' }
  const wizard = { setup_wizard: wizardToken() }
  beforeEach(async () => {
    await sql`DELETE FROM install_settings`
    setSetupDone(false)
  })
  afterAll(restore)

  it.each([
    ['ana@gmail.com', '', 'personal Gmail'],
    ['ana@acme.test', 'scope', 'every permission'],
    ['ana@acme.test', 'freebusy', 'Calendar API'],
    ['ana@acme.test', 'secret', 'client secret is wrong'],
  ])('refuses %s (%s) and saves nothing', async (email, fail, message) => {
    const r = await back(setup, email, fail, wizard)
    expect(location(r)).toMatch(/\/setup\?error=/)
    expect(location(r)).toContain(message)
    expect(await install()).toBeNull()
  })

  it('needs the wizard cookie', async () => {
    expect(location(await back(setup, 'ana@acme.test'))).toContain('no longer allowed')
    expect(await install()).toBeNull()
  })

  it('a good sign-in saves the credentials (secret encrypted), sets the domain and makes the signer admin', async () => {
    const r = await back(setup, 'ana@acme.test', '', wizard)
    expect(location(r)).toBe('http://meet.example.test/setup')
    expect(await install()).toMatchObject({ googleClientId: ID, allowedDomain: 'acme.test' })
    const [row] = await sql`SELECT google_client_secret, google_tested_at FROM install_settings`
    expect(row.googleClientSecret).not.toContain('new-secret')
    expect(decrypt(row.googleClientSecret)).toBe('GOCSPX-new-secret')
    expect(row.googleTestedAt).toBeInstanceOf(Date)
    const [u] = await sql`SELECT is_admin, refresh_token FROM users WHERE email = 'ana@acme.test'`
    expect(u.isAdmin).toBe(true)
    expect(decrypt(u.refreshToken)).toBe('fake-refresh:')
    // a second run changes nothing: the site is already connected
    expect(location(await back({ ...setup, id: 'other.apps.googleusercontent.com' }, 'eve@evil.test', '', wizard))).toContain('no longer allowed')
  })
  it('with brands already imported from a brands file, connecting finishes the setup', async () => {
    expect((await sql`SELECT count(*)::int AS n FROM brands`)[0].n).toBeGreaterThan(0)
    await back(setup, 'ana@acme.test', '', wizard)
    expect(isSetupDone()).toBe(true)
  })
})

describe('the pasted secret', () => {
  it('is never sent back to the page, even when the form has mistakes', async () => {
    const { startTestSignIn } = await import('@/app/setup/test-sign-in')
    const fd = new FormData()
    fd.set('clientId', 'not-a-client-id')
    fd.set('clientSecret', 'GOCSPX-very-secret')
    const r = await startTestSignIn('setup', 'google', fd)
    expect(r.errors.clientId).toBeDefined()
    expect(JSON.stringify(r)).not.toContain('very-secret')
  })
})

describe('replacing the credentials', () => {
  const OLD = 'old.apps.googleusercontent.com'
  beforeEach(async () => {
    await sql`UPDATE install_settings SET google_client_id = ${OLD}, google_client_secret = 'x', allowed_domain = 'hooli.test'`
    setSetupDone(true)
  })
  afterAll(restore)

  async function adminAndColleague() {
    const admin = await makeUser('boss@hooli.test')
    await setAdmin(admin.id, true)
    const colleague = await makeUser('mate@hooli.test')
    jar.session = sessionToken(admin.id, 0)
    return { admin, colleague }
  }
  const tokenOf = async (id: number) => (await sql`SELECT refresh_token, sync_error FROM users WHERE id = ${id}`)[0]

  it('admins only', async () => {
    const staff = await makeUser('staff@hooli.test')
    jar.session = sessionToken(staff.id, 0)
    expect(location(await back({ id: ID, secret: 's3cret-new', purpose: 'rotate' }, 'staff@hooli.test'))).toContain('no longer allowed')
    expect((await install())?.googleClientId).toBe(OLD)
  })

  it('a failed test keeps the old credentials', async () => {
    await adminAndColleague()
    const r = await back({ id: ID, secret: 's3cret-new', purpose: 'rotate' }, 'boss@hooli.test', 'secret')
    expect(location(r)).toContain('/admin/google?error=')
    expect((await install())?.googleClientId).toBe(OLD)
  })

  it('must be the same Workspace', async () => {
    await adminAndColleague()
    expect(location(await back({ id: ID, secret: 's3cret-new', purpose: 'rotate' }, 'boss@other.test'))).toContain('@hooli.test')
    expect((await install())?.googleClientId).toBe(OLD)
  })

  it('a new secret for the same client keeps everyone connected', async () => {
    const { colleague } = await adminAndColleague()
    expect(location(await back({ id: OLD, secret: 's3cret-new', purpose: 'rotate' }, 'boss@hooli.test'))).toContain('/admin/google?saved=1')
    expect(await tokenOf(colleague.id)).toMatchObject({ refreshToken: 'x', syncError: null })
  })

  it('a new client ID asks everyone else to reconnect', async () => {
    const { admin, colleague } = await adminAndColleague()
    await back({ id: ID, secret: 's3cret-new', purpose: 'rotate' }, 'boss@hooli.test')
    expect((await install())?.googleClientId).toBe(ID)
    expect(await tokenOf(colleague.id)).toMatchObject({ refreshToken: null, syncError: expect.stringContaining('sign in again') })
    expect((await tokenOf(admin.id)).refreshToken).not.toBeNull()
  })
})
