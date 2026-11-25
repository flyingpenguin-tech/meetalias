import { sign, verify } from './crypto'
import { secureCookies } from './brands-config'
import { LIMITS } from './limits'

// Pure session-cookie helpers (no DB), shared by the app and the proxy that renews sessions.

const secure = secureCookies
/** `__Host-` makes browsers refuse the cookie unless it's Secure, host-only and path=/. */
export const sessionCookie = () => (secure() ? '__Host-session' : 'session')
export const SESSION_MAX_AGE = LIMITS.SESSION_DAYS * 24 * 3600 // idle limit; renewed while in use
/** Renew once a seventh of it is used, so an active user stays signed in without a new cookie on every request. */
const RENEW_BELOW = (SESSION_MAX_AGE * 1000 * 6) / 7

export type Session = { uid: number; v: number; exp: number }

export const cookieOptions = () => ({ httpOnly: true, sameSite: 'lax' as const, secure: secure(), path: '/', maxAge: SESSION_MAX_AGE })

export const sessionToken = (uid: number, v: number, now = Date.now()) => sign({ uid, v, exp: now + SESSION_MAX_AGE * 1000 }, 'session')

/** A valid, unexpired session payload of the exact shape, else null. Does not check the DB version. */
export function readSession(token: string | undefined, now = Date.now()): Session | null {
  const s = verify<Session>(token, 'session')
  const ok = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0
  if (!s || !ok(s.uid) || !ok(s.v) || !ok(s.exp) || s.exp < now) return null
  return { uid: s.uid, v: s.v, exp: s.exp }
}

/** A fresh token for a still-valid session that is getting old, else null. */
export function renewedToken(token: string | undefined, now = Date.now()): string | null {
  const s = readSession(token, now)
  return s && s.exp - now < RENEW_BELOW ? sessionToken(s.uid, s.v, now) : null
}
