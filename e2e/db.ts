import { existsSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import postgres from 'postgres'
import { sign } from '../src/lib/crypto'

export const E2E_SECRET = 'e2e-secret-key-e2e-secret-key-0123456789'

/** Same server and credentials as DATABASE_URL in .env, different database. */
export function dbUrl(name: string) {
  let base = process.env.DATABASE_URL
  if (!base && existsSync('.env')) base = parseEnv(readFileSync('.env', 'utf8')).DATABASE_URL
  const u = new URL(base ?? 'postgres://meetings:meetings@localhost:5432/meetings')
  u.pathname = '/' + name
  return u.toString()
}
export const E2E_DB = process.env.E2E_DATABASE_URL ?? dbUrl('meetings_e2e')
/** The fresh install the setup wizard test runs on (port 3101). */
export const E2E_SETUP_DB = dbUrl('meetings_e2e_setup')
/** A second fresh install, for the Microsoft path of the wizard (port 3102). */
export const E2E_MS_SETUP_DB = dbUrl('meetings_e2e_ms_setup')

/** The link from the newest booking-confirmation email (that email goes to the fake Gmail inside the server). */
export async function confirmLink() {
  const db = postgres(E2E_DB, { onnotice: () => {} })
  const [{ id }] = await db`SELECT max(id) AS id FROM booking_holds`
  await db.end()
  process.env.SECRET_KEY = E2E_SECRET
  return `/c/${sign({ h: id }, 'hold')}`
}

/** A setup link for the fresh install, written straight into its database (the real one is only printed in the server log). */
export async function setupLink(dbUrl = E2E_SETUP_DB) {
  const { createHash, randomBytes } = await import('node:crypto')
  const token = randomBytes(32).toString('base64url')
  const db = postgres(dbUrl, { onnotice: () => {} })
  await db`INSERT INTO setup_token (token_hash, expires_at) VALUES (${createHash('sha256').update(token).digest('hex')}, now() + interval '1 hour')
    ON CONFLICT (id) DO UPDATE SET token_hash = EXCLUDED.token_hash, expires_at = EXCLUDED.expires_at`
  await db.end()
  return `/setup/start?token=${token}`
}
