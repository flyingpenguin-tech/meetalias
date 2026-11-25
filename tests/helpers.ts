import { sql } from '@/lib/db'
import { fakeProvider } from '@/lib/provider'
import { clearLimits } from '@/lib/ratelimit'
import { isAdminEmail, type SessionUser } from '@/lib/session'
import type { BrandKey } from '@/lib/brand'

export async function reset() {
  await sql`TRUNCATE booking_holds, meeting_templates, meeting_attendees, meetings, meeting_types, booking_pages, availability, contacts, clients, users RESTART IDENTITY CASCADE`
  fakeProvider.reset()
  clearLimits()
}

export async function makeUser(email: string, timezone = 'Europe/Zagreb', brand: BrandKey = 'hooli'): Promise<SessionUser> {
  const [u] = await sql<{ id: number }[]>`INSERT INTO users (email, name, timezone, refresh_token) VALUES (${email}, ${email.split('@')[0]}, ${timezone}, 'x') RETURNING id`
  return { id: u.id, email, name: email.split('@')[0], timezone, isAdmin: isAdminEmail(email), brand }
}

/** Decoded text parts of a sent MIME message, plus headers. */
export function decodeMime(mime: string) {
  const parts = [...mime.matchAll(/Content-Type: ([^;\r\n]+)[^]*?Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/g)].map((m) => ({
    type: m[1],
    body: Buffer.from(m[2].replace(/\r\n/g, ''), 'base64').toString('utf8'),
  }))
  const header = (name: string) => new RegExp(`^${name}: (.*)$`, 'm').exec(mime)?.[1]
  return { parts, header, ics: (parts.find((p) => p.type === 'text/calendar')?.body ?? '').replace(/\r\n /g, ''), html: parts.find((p) => p.type === 'text/html')?.body ?? '' }
}

export const input = (over: Partial<Parameters<typeof import('@/lib/meetings').createMeeting>[1]> = {}) => ({
  title: 'Acme weekly',
  description: 'Agenda: roadmap',
  start: new Date('2030-03-04T09:00:00Z'),
  durationMin: 30,
  timezone: 'Europe/Zagreb',
  attendees: ['client@acme.com'],
  ...over,
})

/** Request + confirm in one go, as if the booker clicked the emailed link at once; drops the confirmation email from `sent`. */
export async function bookSlot(...args: Parameters<typeof import('@/lib/booking').requestBooking>) {
  const { requestBooking, confirmBooking } = await import('@/lib/booking')
  const { holdId } = await requestBooking(...args)
  fakeProvider.sent.pop()
  return confirmBooking(holdId, args[4], args[5])
}

export const MS_TENANT = '11111111-2222-3333-4444-555555555555'
export const MS_CLIENT = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'

/** Turns the test install into a Microsoft one; `back` returns it to Google (call it in afterAll). */
export const microsoftInstall = {
  async on() {
    const { encrypt } = await import('@/lib/crypto')
    const { refreshSetupDone } = await import('@/lib/setup')
    await sql`INSERT INTO install_settings (provider, google_client_id, google_client_secret, tenant_id, allowed_domain)
      VALUES ('microsoft', ${MS_CLIENT}, ${encrypt('ms-secret')}, ${MS_TENANT}, 'contoso.test')
      ON CONFLICT (id) DO UPDATE SET provider = EXCLUDED.provider, google_client_id = EXCLUDED.google_client_id,
        google_client_secret = EXCLUDED.google_client_secret, tenant_id = EXCLUDED.tenant_id, allowed_domain = EXCLUDED.allowed_domain`
    await refreshSetupDone()
  },
  async back() {
    const { setProviderKind } = await import('@/lib/provider')
    const { refreshSetupDone } = await import('@/lib/setup')
    await sql`UPDATE install_settings SET provider = 'google', google_client_id = NULL, google_client_secret = NULL, tenant_id = NULL, allowed_domain = 'hooli.test'`
    setProviderKind('google')
    await refreshSetupDone()
  },
}
