import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { sql } from '@/lib/db'
import { decrypt, encrypt } from '@/lib/crypto'
import { setSetupDone } from '@/lib/brands-config'
import { expiryWarning, install, secretExpiry } from '@/lib/install'
import { sealPending, wizardToken, type Pending } from '@/lib/setup'
import { sessionToken } from '@/lib/session-token'
import { setAdmin } from '@/lib/session'
import { fakeProvider, provider } from '@/lib/provider'
import { sendDigests } from '@/lib/notify'
import { GET as callback } from '@/app/api/auth/callback/route'
import { decodeMime, makeUser, microsoftInstall, MS_CLIENT, MS_TENANT, reset } from './helpers'

// The Microsoft wizard path and secret renewal, with the fake sign-in (codes `fake:<email>:<what fails>`).

const jar = { session: '' }
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: 'meet.example.test' }),
  cookies: async () => ({ get: () => (jar.session ? { value: jar.session } : undefined), set: () => {}, delete: () => {} }),
}))

const setup: Pending = { id: MS_CLIENT, secret: 'ms~new-secret-value', purpose: 'setup', provider: 'microsoft', tenantId: MS_TENANT, expiresOn: '2031-06-30' }
const wizard = { setup_wizard: wizardToken() }

/** The browser coming back from Microsoft with the pending credentials; `query` replaces the code with an error redirect. */
function back(p: Pending, email: string, fail = '', cookies: Record<string, string> = {}, query?: string) {
  const c = { oauth_state: 'st.test', pending_google: sealPending(p), ...cookies }
  return callback(new NextRequest(`http://meet.example.test/api/auth/callback?state=st&${query ?? `code=fake:${email}:${fail}`}`, {
    headers: { host: 'meet.example.test', cookie: Object.entries(c).map(([k, v]) => `${k}=${v}`).join('; ') },
  }))
}
const location = (r: Response) => decodeURIComponent(r.headers.get('location') ?? '')

beforeEach(async () => {
  await reset()
  jar.session = ''
})
afterAll(microsoftInstall.back)

describe('Microsoft setup test sign-in', () => {
  beforeEach(async () => {
    await sql`DELETE FROM install_settings`
    setSetupDone(false)
  })

  it.each([
    ['secret', 'client secret has expired'],
    ['tenant', 'work account of this company'],
    ['guest', 'Guest accounts can’t sign in'],
    ['scope', 'Calendars.ReadWrite and Mail.Send'],
    ['calendar', 'Exchange Online mailbox'],
  ])('a failing %s check says how to fix it, and saves nothing', async (fail, message) => {
    const r = await back(setup, 'ana@contoso.test', fail, wizard)
    expect(location(r)).toMatch(/\/setup\?provider=microsoft&error=/)
    expect(location(r)).toContain(message)
    expect(await install()).toBeNull()
  })

  it.each([
    ['invalid_request', 'AADSTS50011: The redirect URI specified in the request does not match', 'redirect URI in Entra ID doesn’t match'],
    ['consent_required', 'AADSTS65001: The user or administrator has not consented', 'Admin consent is missing'],
    ['invalid_request', 'AADSTS90002: Tenant not found', 'No Microsoft tenant has that Directory (tenant) ID'],
    ['unauthorized_client', 'AADSTS700016: Application not found in the directory', 'no app with that Application (client) ID'],
    ['access_denied', 'AADSTS50020: User account from identity provider does not exist in tenant', 'That account isn’t in this tenant'],
  ])('Entra’s %s error redirect gets a plain message (%s)', async (error, description, message) => {
    const r = await back(setup, '', '', wizard, new URLSearchParams({ error, error_description: description }).toString())
    expect(location(r)).toContain(message)
    expect(await install()).toBeNull()
  })

  it('a good sign-in saves the tenant, the encrypted secret and its expiry, makes the signer admin and switches the install to Microsoft', async () => {
    const r = await back(setup, 'ana@contoso.test', '', wizard)
    expect(location(r)).toBe('http://meet.example.test/setup')
    expect(await install()).toMatchObject({ provider: 'microsoft', googleClientId: MS_CLIENT, tenantId: MS_TENANT, allowedDomain: 'contoso.test' })
    const [row] = await sql`SELECT google_client_secret, secret_expires_on::text AS on FROM install_settings`
    expect(decrypt(row.googleClientSecret)).toBe('ms~new-secret-value')
    expect(row.on).toBe('2031-06-30')
    const [u] = await sql`SELECT is_admin FROM users WHERE email = 'ana@contoso.test'`
    expect(u.isAdmin).toBe(true)
    expect(provider.words.meeting).toBe('Teams meeting')
    expect(fakeProvider.sendsInvites).toBe(true)
  })
})

describe('the Microsoft credentials form', () => {
  const form = (over: Record<string, string>) => {
    const fd = new FormData()
    for (const [k, v] of Object.entries({ tenantId: MS_TENANT, clientId: MS_CLIENT, clientSecret: 'ms~very-secret-value', expiresOn: '2031-06-30', ...over })) fd.set(k, v)
    return fd
  }
  const start = async (over: Record<string, string>) => (await import('@/app/setup/test-sign-in')).startTestSignIn('setup', 'microsoft', form(over), new Date('2030-01-01T00:00:00Z'))

  it('catches the usual paste mistakes, and never sends the secret back', async () => {
    expect((await start({ tenantId: 'contoso.onmicrosoft.com' })).errors.tenantId).toContain('Directory (tenant) ID')
    expect((await start({ clientId: 'meetings' })).errors.clientId).toContain('Application (client) ID')
    expect((await start({ clientSecret: '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0' })).errors.clientSecret).toContain('That’s the Secret ID')
    expect((await start({ expiresOn: '2029-12-31' })).errors.expiresOn).toBeDefined()
    expect((await start({ expiresOn: '2033-01-01' })).errors.expiresOn).toBeDefined()
    const bad = await start({ tenantId: 'x' })
    expect(JSON.stringify(bad)).not.toContain('very-secret')
    const ok = await start({})
    expect(ok.errors).toEqual({})
    expect(JSON.stringify(ok)).not.toContain('very-secret')
  })
})

describe('renewing the Microsoft secret', () => {
  beforeEach(async () => {
    await microsoftInstall.on()
    await sql`UPDATE install_settings SET secret_expires_on = '2030-03-20'`
  })
  const rotate = (over: Partial<Pending> = {}): Pending => ({ ...setup, purpose: 'rotate', secret: 'ms~renewed-secret', expiresOn: '2032-01-31', ...over })

  async function adminAndColleague() {
    const admin = await makeUser('boss@contoso.test')
    await setAdmin(admin.id, true)
    const colleague = await makeUser('mate@fabrikam.test')
    jar.session = sessionToken(admin.id, 0)
    return { admin, colleague }
  }

  it('a new secret and expiry keeps everyone connected', async () => {
    const { colleague } = await adminAndColleague()
    expect(location(await back(rotate(), 'boss@contoso.test'))).toContain('/admin/google?saved=1')
    const [row] = await sql`SELECT google_client_secret, secret_expires_on::text AS on FROM install_settings`
    expect(decrypt(row.googleClientSecret)).toBe('ms~renewed-secret')
    expect(row.on).toBe('2032-01-31')
    expect((await sql`SELECT refresh_token, sync_error FROM users WHERE id = ${colleague.id}`)[0]).toEqual({ refreshToken: 'x', syncError: null })
  })

  it('a failed test keeps the old secret', async () => {
    await adminAndColleague()
    expect(location(await back(rotate(), 'boss@contoso.test', 'secret'))).toContain('/admin/google?error=')
    const [row] = await sql`SELECT google_client_secret, secret_expires_on::text AS on FROM install_settings`
    expect(decrypt(row.googleClientSecret)).toBe('ms-secret')
    expect(row.on).toBe('2030-03-20')
  })

  it('must stay in the same tenant', async () => {
    await adminAndColleague()
    expect(location(await back(rotate({ tenantId: '99999999-0000-0000-0000-000000000000' }), 'boss@contoso.test'))).toContain('same Microsoft tenant')
    expect((await install())?.tenantId).toBe(MS_TENANT)
  })
})

describe('secret expiry warnings', () => {
  beforeEach(async () => {
    await microsoftInstall.on()
    await sql`UPDATE install_settings SET secret_expires_on = '2030-04-03'`
  })
  const on = (iso: string) => new Date(`${iso}T09:00:00Z`)

  it('the banner shows from 30 days before, and goes away after renewal', async () => {
    expect(expiryWarning(await secretExpiry(on('2030-03-03')))).toBeNull() // 31 days
    expect(expiryWarning(await secretExpiry(on('2030-03-04')))).toContain('in 30 days (2030-04-03)')
    expect(expiryWarning(await secretExpiry(on('2030-03-27')))).toContain('in 7 days')
    expect(expiryWarning(await secretExpiry(on('2030-04-04')))).toContain('expired on 2030-04-03')
    await sql`UPDATE install_settings SET secret_expires_on = '2031-04-03'`
    expect(expiryWarning(await secretExpiry(on('2030-03-27')))).toBeNull()
  })

  it('admins get it in the digest on day 30 and day 7, even without meetings; others never', async () => {
    const admin = await makeUser('boss@contoso.test', 'UTC')
    await setAdmin(admin.id, true)
    const staff = await makeUser('mate@contoso.test', 'UTC')
    await sql`UPDATE users SET digest = true, digest_at = '07:00', refresh_token = ${encrypt('x')}`
    const digests = async (day: string) => {
      fakeProvider.sent = []
      await sendDigests(fakeProvider, on(day))
      return fakeProvider.sent.map((m) => ({ to: m.userId, text: decodeMime(m.mime).parts[0].body }))
    }
    const day30 = await digests('2030-03-04')
    expect(day30).toEqual([{ to: admin.id, text: expect.stringContaining('expires in 30 days') }])
    expect(day30[0].text).toContain('/admin/google')
    expect(await digests('2030-03-05')).toEqual([])
    expect((await digests('2030-03-27')).map((d) => d.to)).toEqual([admin.id])
    expect(staff.id).not.toBe(admin.id)
  })
})
