import { createHash, randomBytes } from 'node:crypto'
import { sql } from './db'
import { decrypt, encrypt, sign, verify } from './crypto'
import { setSetupDone } from './brands-config'
import { install } from './install'
import { provider, setProviderKind } from './provider'

// First-run setup: the one-time setup link, the wizard cookie, and the Google credentials waiting for their test sign-in.

export const SETUP_LINK_HOURS = 24
export const WIZARD_COOKIE = 'setup_wizard'
export const WIZARD_HOURS = 2
export const PENDING_COOKIE = 'pending_google'

const hash = (token: string) => createHash('sha256').update(token).digest('hex')

/** Set up = Google settings saved and at least one brand. Updates the flag the proxy and layout read. */
export async function refreshSetupDone(): Promise<boolean> {
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM brands`
  const settings = await install()
  if (settings) setProviderKind(settings.provider)
  const done = !!settings && n > 0
  setSetupDone(done)
  return done
}

/** A new setup link token; any earlier one stops working. Only its hash is stored. */
export async function issueSetupToken(now = new Date()): Promise<string> {
  const token = randomBytes(32).toString('base64url')
  const expires = new Date(now.getTime() + SETUP_LINK_HOURS * 3600_000)
  await sql`INSERT INTO setup_token (token_hash, expires_at) VALUES (${hash(token)}, ${expires})
    ON CONFLICT (id) DO UPDATE SET token_hash = EXCLUDED.token_hash, expires_at = EXCLUDED.expires_at`
  return token
}

export async function hasValidSetupToken(now = new Date()) {
  const [r] = await sql`SELECT 1 FROM setup_token WHERE expires_at > ${now}`
  return !!r
}

/** True once for a valid, unexpired token; the token is used up either way it matches. */
export async function consumeSetupToken(token: string, now = new Date()): Promise<boolean> {
  if (!token) return false
  const [r] = await sql<{ expiresAt: Date }[]>`DELETE FROM setup_token WHERE token_hash = ${hash(token)} RETURNING expires_at`
  return !!r && r.expiresAt > now
}

/** The wizard cookie a used setup link turns into. */
export const wizardToken = (now = Date.now()) => sign({ exp: now + WIZARD_HOURS * 3600_000 }, 'setup')
export function isWizard(token: string | undefined, now = Date.now()) {
  const p = verify<{ exp: number }>(token, 'setup')
  return typeof p?.exp === 'number' && p.exp > now
}

/**
 * Credentials waiting for a test sign-in: during setup, or an admin replacing them. Encrypted in a cookie.
 * Microsoft adds the tenant and the secret's expiry date (YYYY-MM-DD). `email`: the fake account in test runs.
 */
export type Pending = { id: string; secret: string; purpose: 'setup' | 'rotate'; email?: string; provider?: 'google' | 'microsoft'; tenantId?: string; expiresOn?: string }
export const sealPending = (p: Pending) => encrypt(JSON.stringify(p))
export function openPending(v: string | undefined): Pending | null {
  if (!v) return null
  try {
    const p = JSON.parse(decrypt(v))
    return typeof p.id === 'string' && typeof p.secret === 'string' && (p.purpose === 'setup' || p.purpose === 'rotate') ? p : null
  } catch {
    return null
  }
}

/**
 * Saves credentials that just passed a test sign-in. A new client ID ends everyone else's access: their tokens belong to the old client.
 * `domain`: the signer's email domain (Google: who may sign in; Microsoft: shown only, the tenant decides).
 */
export async function saveTestedCredentials(p: Pending, domain: string, signerId: number) {
  const current = await install()
  const kind = p.provider ?? 'google'
  await sql.begin(async (tx) => {
    if (p.purpose === 'setup') {
      await tx`INSERT INTO install_settings (provider, google_client_id, google_client_secret, tenant_id, secret_expires_on, allowed_domain, google_tested_at)
        VALUES (${kind}, ${p.id}, ${encrypt(p.secret)}, ${p.tenantId ?? null}, ${p.expiresOn ?? null}, ${domain}, now())`
    } else {
      await tx`UPDATE install_settings SET google_client_id = ${p.id}, google_client_secret = ${encrypt(p.secret)}, secret_expires_on = ${p.expiresOn ?? null}, google_tested_at = now() WHERE id = 1`
      if (current?.googleClientId !== p.id) {
        await tx`UPDATE users SET refresh_token = NULL, sync_error = ${`The ${provider.words.name} connection changed: sign in again to reconnect.`}, sync_error_at = now()
          WHERE id <> ${signerId} AND refresh_token IS NOT NULL`
      }
    }
    await tx`UPDATE users SET is_admin = true WHERE id = ${signerId}`
  })
  // brands imported from a brands file at startup: connecting was the last step, so the site is set up now
  await refreshSetupDone()
}
