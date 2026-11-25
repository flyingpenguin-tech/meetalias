import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { sql } from '@/lib/db'
import { decrypt } from '@/lib/crypto'
import { allowedDomain, googleClient, importFromEnv, install } from '@/lib/install'
import { isAllowedEmail, setAdmin, userForSession } from '@/lib/session'
import { sessionToken } from '@/lib/session-token'
import { makeUser, reset } from './helpers'

const ENV = { ALLOWED_DOMAIN: 'Example.com', GOOGLE_CLIENT_ID: 'client-id', GOOGLE_CLIENT_SECRET: 'super-secret-value', ADMIN_EMAILS: 'boss@example.com, other@example.com' }
const restore = () => sql`INSERT INTO install_settings (allowed_domain) VALUES ('hooli.test')
  ON CONFLICT (id) DO UPDATE SET allowed_domain = EXCLUDED.allowed_domain, google_client_id = NULL, google_client_secret = NULL`

beforeEach(reset)
afterAll(restore)

describe('import from env', () => {
  beforeEach(() => sql`DELETE FROM install_settings`)

  it('copies the Google settings, domain and admins in once, with the secret encrypted', async () => {
    await makeUser('boss@example.com')
    await makeUser('staff@example.com')
    const log = vi.spyOn(console, 'log')
    expect(await importFromEnv(ENV)).toEqual(['ALLOWED_DOMAIN', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'ADMIN_EMAILS'])
    expect(await install()).toEqual({ provider: 'google', googleClientId: 'client-id', tenantId: null, allowedDomain: 'example.com' })
    const [row] = await sql<{ googleClientSecret: string }[]>`SELECT google_client_secret FROM install_settings`
    expect(row.googleClientSecret).not.toContain('super-secret')
    expect(decrypt(row.googleClientSecret)).toBe('super-secret-value')
    expect(await googleClient()).toEqual({ id: 'client-id', secret: 'super-secret-value' })
    const admins = await sql`SELECT email FROM users WHERE is_admin ORDER BY email`
    expect(admins.map((a) => a.email)).toEqual(['boss@example.com']) // other@ hasn't signed in; ADMIN_EMAILS still covers them
    expect(JSON.stringify(log.mock.calls)).not.toContain('super-secret')
  })

  it('runs only once: later env changes are ignored', async () => {
    await importFromEnv(ENV)
    expect(await importFromEnv({ ...ENV, ALLOWED_DOMAIN: 'evil.com', GOOGLE_CLIENT_ID: 'other' })).toEqual([])
    expect(await allowedDomain()).toBe('example.com')
    expect((await install())?.googleClientId).toBe('client-id')
  })

  it('imports nothing from half a config, so setup can take over', async () => {
    expect(await importFromEnv({ ALLOWED_DOMAIN: 'example.com', GOOGLE_CLIENT_ID: 'id' })).toEqual([])
    expect(await importFromEnv({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's' })).toEqual([])
    expect(await install()).toBeNull()
    expect(await isAllowedEmail('someone@example.com')).toBe(false) // not set up: nobody gets in
  })

  it('fake Google needs only the domain', async () => {
    expect(await importFromEnv({ ALLOWED_DOMAIN: 'example.com', GOOGLE_FAKE: '1' })).toEqual(['ALLOWED_DOMAIN'])
    expect(await googleClient()).toBeNull()
  })

  it('the allowed domain comes from the database, not env', async () => {
    await importFromEnv(ENV)
    expect(await isAllowedEmail('a@example.com')).toBe(true)
    expect(await isAllowedEmail('a@hooli.test')).toBe(false) // vitest's ALLOWED_DOMAIN env no longer counts
  })
})

describe('admins', () => {
  afterAll(restore)

  it('promote and demote, but never the last database admin', async () => {
    const a = await makeUser('a@hooli.test')
    const b = await makeUser('b@hooli.test')
    await setAdmin(a.id, true)
    await expect(setAdmin(a.id, false)).rejects.toThrow('always be one')
    await setAdmin(b.id, true)
    await setAdmin(a.id, false)
    expect((await userForSession(sessionToken(a.id, 0)))?.isAdmin).toBe(false)
    expect((await userForSession(sessionToken(b.id, 0)))?.isAdmin).toBe(true)
  })

  it('a removed admin does not count as the remaining one', async () => {
    const a = await makeUser('a@hooli.test')
    const b = await makeUser('b@hooli.test')
    await sql`UPDATE users SET is_admin = true, removed_at = CASE WHEN id = ${b.id} THEN now() END`
    await expect(setAdmin(a.id, false)).rejects.toThrow('always be one')
  })

  it('ADMIN_EMAILS still grants admin without the database flag', async () => {
    const boss = await makeUser('admin@hooli.test')
    expect((await userForSession(sessionToken(boss.id, 0)))?.isAdmin).toBe(true)
  })
})
