import { cookies } from 'next/headers'
import { secureCookies } from '@/lib/brands-config'
import { isFake } from '@/lib/provider'
import { PENDING_COOKIE, sealPending, type Pending } from '@/lib/setup'
import type { FormState } from '../actions'

// Not a server action itself: callers check who may start a test sign-in (the setup wizard, or an admin).

const field = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim()
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DAY = 864e5

/** Checks the pasted credentials' shape and starts a test sign-in with them; nothing is saved until it passes. */
export async function startTestSignIn(purpose: Pending['purpose'], provider: 'google' | 'microsoft', fd: FormData, now = new Date()): Promise<FormState> {
  const values = { clientId: field(fd, 'clientId'), email: field(fd, 'email'), tenantId: field(fd, 'tenantId'), expiresOn: field(fd, 'expiresOn'), provider }
  const secret = field(fd, 'clientSecret')
  const errors: Record<string, string> = {}
  if (provider === 'google') {
    if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(values.clientId)) errors.clientId = 'Paste the Client ID: it ends in .apps.googleusercontent.com.'
    if (secret.length < 8 || /\s/.test(secret)) errors.clientSecret = 'Paste the Client secret (it starts with GOCSPX- for new clients).'
  } else {
    if (!GUID.test(values.tenantId)) errors.tenantId = 'Paste the Directory (tenant) ID from the app’s Overview page, e.g. 1a2b3c4d-1234-…'
    if (!GUID.test(values.clientId)) errors.clientId = 'Paste the Application (client) ID from the app’s Overview page, e.g. 9f8e7d6c-1234-…'
    if (GUID.test(secret)) errors.clientSecret = 'That’s the Secret ID. Paste the secret’s Value, shown only once when you create it.'
    else if (secret.length < 8 || /\s/.test(secret)) errors.clientSecret = 'Paste the client secret’s Value.'
    const exp = Date.parse(`${values.expiresOn}T00:00:00Z`)
    // Entra secrets last at most 24 months
    if (!(exp > now.getTime() && exp < now.getTime() + 731 * DAY)) errors.expiresOn = 'Enter the date in the secret’s Expires column: in the future, and at most 2 years away.'
  }
  if (Object.keys(errors).length) return { errors, values } // the secret is never sent back to the page
  const pending: Pending = {
    id: values.clientId, secret, purpose, provider,
    ...(provider === 'microsoft' && { tenantId: values.tenantId.toLowerCase(), expiresOn: values.expiresOn }),
    ...(isFake && { email: values.email }),
  }
  ;(await cookies()).set(PENDING_COOKIE, sealPending(pending), { httpOnly: true, sameSite: 'lax', path: '/api/auth', maxAge: 600, secure: secureCookies() })
  // the browser goes there itself: a server action's redirect to a route handler is followed on the server, without the browser's cookies
  return { errors: {}, values: { ...values, next: `/api/auth/google?test=1${isFake && field(fd, 'fail') ? `&fail=${encodeURIComponent(field(fd, 'fail'))}` : ''}` } }
}
