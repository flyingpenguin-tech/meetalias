import { sql } from './db'
import { decrypt, encrypt } from './crypto'

/** Install-wide settings from the database. The client secret is never part of this; see `googleClient()`. */
export type Install = { provider: 'google' | 'microsoft'; googleClientId: string | null; tenantId: string | null; allowedDomain: string }

// shortcut: one small query per call, no cache; add one if the settings row ever shows up in profiles.
export async function install(): Promise<Install | null> {
  const [r] = await sql<Install[]>`SELECT provider, google_client_id, tenant_id, allowed_domain FROM install_settings WHERE id = 1`
  return r ?? null
}

/** The Workspace domain that may sign in; '' when the install isn't set up. */
export const allowedDomain = async () => (await install())?.allowedDomain ?? ''

/** OAuth client credentials, only for talking to Google. */
export async function googleClient(): Promise<{ id: string; secret: string } | null> {
  const [r] = await sql<{ googleClientId: string | null; googleClientSecret: string | null }[]>`
    SELECT google_client_id, google_client_secret FROM install_settings WHERE id = 1`
  return r?.googleClientId && r.googleClientSecret ? { id: r.googleClientId, secret: decrypt(r.googleClientSecret) } : null
}

/** Entra app credentials and tenant, only for talking to Microsoft. They live in the google_client_* columns. */
export async function microsoftClient(): Promise<{ id: string; secret: string; tenantId: string } | null> {
  const [r] = await sql<{ googleClientId: string | null; googleClientSecret: string | null; tenantId: string | null }[]>`
    SELECT google_client_id, google_client_secret, tenant_id FROM install_settings WHERE id = 1 AND provider = 'microsoft'`
  return r?.googleClientId && r.googleClientSecret && r.tenantId ? { id: r.googleClientId, secret: decrypt(r.googleClientSecret), tenantId: r.tenantId } : null
}

/** Microsoft: the client secret's expiry date and the whole days left (negative once expired); null on Google or when unknown. */
export async function secretExpiry(now = new Date()): Promise<{ on: string; daysLeft: number } | null> {
  const [r] = await sql<{ on: string | null }[]>`SELECT secret_expires_on::text AS on FROM install_settings WHERE id = 1 AND provider = 'microsoft'`
  if (!r?.on) return null
  const today = Date.parse(now.toISOString().slice(0, 10))
  return { on: r.on, daysLeft: Math.round((Date.parse(r.on) - today) / 864e5) }
}

/** The warning admins get 30 and 7 days before the secret expires (and after), or null. */
export const expiryWarning = (e: { on: string; daysLeft: number } | null) =>
  !e || e.daysLeft > 30
    ? null
    : e.daysLeft < 0
      ? `The Microsoft client secret expired on ${e.on}: nobody can sign in, and meetings can’t sync. Renew it on the Microsoft connection page.`
      : `The Microsoft client secret expires ${e.daysLeft === 0 ? 'today' : `in ${e.daysLeft} day${e.daysLeft === 1 ? '' : 's'}`} (${e.on}). Renew it on the Microsoft connection page before then; nobody has to sign in again.`

export const adminEmails = (env: Record<string, string | undefined>) =>
  (env.ADMIN_EMAILS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean)

/**
 * Existing installs: copies ALLOWED_DOMAIN, GOOGLE_CLIENT_ID/SECRET and ADMIN_EMAILS from env into the database, once.
 * Returns the names imported (never values), [] when there was nothing to do.
 */
export async function importFromEnv(env: Record<string, string | undefined>): Promise<string[]> {
  if (await install()) return []
  const domain = env.ALLOWED_DOMAIN?.trim().toLowerCase()
  const id = env.GOOGLE_CLIENT_ID?.trim() || null
  const secret = env.GOOGLE_CLIENT_SECRET?.trim() || null
  // half a config is no config: leave it to setup (fake Google needs no client)
  if (!domain || (env.GOOGLE_FAKE !== '1' && (!id || !secret))) return []
  const [row] = await sql`
    INSERT INTO install_settings (google_client_id, google_client_secret, allowed_domain)
    VALUES (${id}, ${secret && encrypt(secret)}, ${domain}) ON CONFLICT (id) DO NOTHING RETURNING id`
  if (!row) return [] // another process got there first
  // people who haven't signed in yet stay admins through ADMIN_EMAILS
  const admins = adminEmails(env)
  if (admins.length) await sql`UPDATE users SET is_admin = true WHERE email IN ${sql(admins)}`
  return ['ALLOWED_DOMAIN', ...(id ? ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'] : []), ...(admins.length ? ['ADMIN_EMAILS'] : [])]
}
