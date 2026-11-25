import { cookies } from 'next/headers'
import { notFound, redirect } from 'next/navigation'
import { sql } from './db'
import { cookieOptions, readSession, sessionCookie, sessionToken } from './session-token'
import { canUseBrand, requestBrand, type BrandKey } from './brand'
import { photoUrl } from './photo'
import { adminEmails, install, type Install } from './install'
import { ValidationError } from './errors'
import { planLimit } from './plan'

export { sessionCookie }

/** `brand` is the brand of the domain the user is working on; services scope data to it. */
export type SessionUser = {
  id: number; email: string; name: string; timezone: string; isAdmin: boolean; brand: BrandKey; syncError?: string | null
  /** URL of their profile photo, or null. */
  photo?: string | null
  /** Their Google account has a photo they can copy in. */
  hasGooglePhoto?: boolean
}

/** Break-glass admins from ADMIN_EMAILS in env, on top of the admins in the database. */
export const isAdminEmail = (email: string) => adminEmails(process.env).includes(email.toLowerCase())

const inDomain = (email: string, domain: string) => !!domain && email.toLowerCase().endsWith('@' + domain)

/** Google: the Workspace domain. Microsoft: the tenant, checked at sign-in, so any domain of it is fine. */
const allows = (s: Install | null, email: string) => s?.provider === 'microsoft' || inDomain(email, s?.allowedDomain ?? '')
export const isAllowedEmail = async (email: string) => allows(await install(), email)

/** Signed-in colleagues (on the company domain), to suggest as attendees. */
export async function teammates(exceptId: number): Promise<{ email: string; name: string; group: string }[]> {
  const rows = await sql<{ email: string; name: string }[]>`SELECT email, name FROM users WHERE id <> ${exceptId} AND removed_at IS NULL ORDER BY name, email`
  const s = await install()
  return rows.filter((r) => allows(s, r.email)).map((r) => ({ ...r, group: 'Team' }))
}

/** MAX_USERS: how many people the plan covers (unset = no limit). Over the limit nobody is blocked; admins are warned. */
export const maxUsers = (env: Record<string, string | undefined> = process.env) => planLimit('MAX_USERS', env)

/** People holding a seat: everyone who has signed in and isn't removed. */
export async function seats(): Promise<{ used: number; max: number | null }> {
  const [r] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM users WHERE removed_at IS NULL`
  return { used: r.n, max: maxUsers() }
}

export async function isRemoved(email: string) {
  const [r] = await sql`SELECT 1 FROM users WHERE email = ${email.toLowerCase()} AND removed_at IS NOT NULL`
  return !!r
}

/** Removes a person: signed out, Google access dropped, booking pages closed, seat freed. Their meetings stay. */
export async function removeUser(userId: number) {
  await sql`UPDATE users SET removed_at = now(), refresh_token = NULL, session_version = session_version + 1 WHERE id = ${userId} AND removed_at IS NULL`
  await sql`DELETE FROM calendar_events WHERE user_id = ${userId}` // no copy of their calendar stays behind
}

/** Grants or takes away admin. The install always keeps at least one admin in the database. */
export async function setAdmin(userId: number, on: boolean) {
  if (on) {
    await sql`UPDATE users SET is_admin = true WHERE id = ${userId} AND removed_at IS NULL`
    return
  }
  const [r] = await sql`
    UPDATE users SET is_admin = false WHERE id = ${userId}
      AND EXISTS (SELECT 1 FROM users WHERE is_admin AND removed_at IS NULL AND id <> ${userId})
    RETURNING id`
  if (!r) throw new ValidationError({ form: 'Make someone else an admin first: there must always be one.' })
}

export async function restoreUser(userId: number) {
  await sql`UPDATE users SET removed_at = NULL WHERE id = ${userId}`
}

export async function startSession(userId: number) {
  const [u] = await sql<{ sessionVersion: number }[]>`SELECT session_version FROM users WHERE id = ${userId}`
  ;(await cookies()).set(sessionCookie(), sessionToken(userId, u.sessionVersion), cookieOptions())
}

/** The user behind a session cookie value; null when invalid, expired or signed out everywhere since. */
export async function userForSession(token: string | undefined): Promise<Omit<SessionUser, 'brand'> | null> {
  const s = readSession(token)
  if (!s) return null
  const [u] = await sql<(Omit<SessionUser, 'brand' | 'photo'> & { photoVersion: number | null })[]>`
    SELECT id, email, name, timezone, sync_error, is_admin, google_picture IS NOT NULL AS has_google_photo,
      CASE WHEN photo IS NOT NULL THEN photo_version END AS photo_version
    FROM users WHERE id = ${s.uid} AND session_version = ${s.v} AND removed_at IS NULL`
  if (!u) return null
  const { photoVersion, ...rest } = u
  return { ...rest, isAdmin: u.isAdmin || isAdminEmail(u.email), photo: photoUrl(u.id, photoVersion) }
}

/** Signs a user out on every device: all their existing cookies stop working. */
export async function signOutEverywhere(userId: number) {
  await sql`UPDATE users SET session_version = session_version + 1 WHERE id = ${userId}`
}

export async function currentUser(): Promise<SessionUser | null> {
  const u = await userForSession((await cookies()).get(sessionCookie())?.value)
  const brand = await requestBrand()
  // re-check the domain so a changed allowed domain locks out old sessions
  return u && (await isAllowedEmail(u.email)) && canUseBrand(u.email, brand) ? { ...u, brand } : null
}

export async function requireUser(): Promise<SessionUser> {
  const u = await currentUser()
  if (!u) redirect('/login')
  return u
}

/** Admins only; anyone else gets a 404, so the admin pages don't show they exist. */
export async function requireAdmin(): Promise<SessionUser> {
  const u = await requireUser()
  if (!u.isAdmin) notFound()
  return u
}

/** Insert or update a signed-in user. `encryptedRefreshToken` is only overwritten when the provider sent a new one. `created`: first sign-in. */
export async function upsertUser(email: string, name: string, encryptedRefreshToken: string | null, googlePicture: string | null = null): Promise<{ id: number; hasToken: boolean; created: boolean }> {
  const [u] = await sql<{ id: number; refreshToken: string | null; created: boolean }[]>`
    INSERT INTO users (email, name, refresh_token, google_picture) VALUES (${email.toLowerCase()}, ${name}, ${encryptedRefreshToken}, ${googlePicture})
    ON CONFLICT (email) DO UPDATE SET google_picture = EXCLUDED.google_picture,
      -- keep a name the user set in Profile; otherwise follow Google
      name = CASE WHEN users.name_custom THEN users.name ELSE EXCLUDED.name END,
      refresh_token = COALESCE(EXCLUDED.refresh_token, users.refresh_token),
      -- a fresh token means access works again
      sync_error = CASE WHEN EXCLUDED.refresh_token IS NULL THEN users.sync_error END,
      sync_error_at = CASE WHEN EXCLUDED.refresh_token IS NULL THEN users.sync_error_at END
    RETURNING id, refresh_token, (xmax = 0) AS created`
  return { id: u.id, hasToken: !!u.refreshToken, created: u.created }
}
