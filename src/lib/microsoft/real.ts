import { sql } from '@/lib/db'
import { decrypt, encrypt } from '@/lib/crypto'
import { microsoftClient } from '@/lib/install'
import { ProviderAuthError, WORDS, type CreatedEvent, type EventInput, type EventState, type Interval, type Provider } from '@/lib/provider/types'
import { parseRrule, toRrule } from '@/lib/recurrence'
import { utcToZonedInput } from '@/lib/time'
import { GRAPH, isClientError, OAuthError, RENEW_SECRET, refreshTokens } from './oauth'

const tokens = new Map<number, { token: string; expires: number }>()
// one refresh per user at a time: a second one would race the first with a refresh token that's just been replaced
const refreshing = new Map<number, Promise<string>>()

/** A Graph access token for the user. Microsoft rotates refresh tokens, so every new one is stored at once. */
export async function accessToken(userId: number): Promise<string> {
  const cached = tokens.get(userId)
  if (cached && cached.expires > Date.now() + 60_000) return cached.token
  let p = refreshing.get(userId)
  if (!p) {
    p = refresh(userId).finally(() => refreshing.delete(userId))
    refreshing.set(userId, p)
  }
  return p
}

async function refresh(userId: number): Promise<string> {
  const [user] = await sql<{ refreshToken: string | null }[]>`SELECT refresh_token FROM users WHERE id = ${userId}`
  if (!user?.refreshToken) throw new ProviderAuthError(`user ${userId} has no Microsoft refresh token`)
  const client = await microsoftClient()
  if (!client) throw new Error('Microsoft sign-in is not set up for this install')
  try {
    const t = await refreshTokens(client, decrypt(user.refreshToken))
    if (t.refreshToken) await sql`UPDATE users SET refresh_token = ${encrypt(t.refreshToken)} WHERE id = ${userId}`
    tokens.set(userId, { token: t.accessToken, expires: Date.now() + t.expiresIn * 1000 })
    return t.accessToken
  } catch (e) {
    if (isClientError(e)) throw new ProviderAuthError(`Microsoft refused the client secret: ${(e as Error).message}`, RENEW_SECRET)
    if (e instanceof OAuthError && e.code === 'invalid_grant') throw new ProviderAuthError(`user ${userId}: refresh token revoked or expired (${e.message})`)
    throw e
  }
}

/** Test hook: forget cached access tokens. */
export const forgetTokens = () => tokens.clear()

const TZ_UTC = { prefer: 'outlook.timezone="UTC"' } // Graph then returns every time in UTC
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

/** A Graph request as the user. Null for 204, and for 404 on reads (the event is gone). */
async function call(userId: number, path: string, init: RequestInit = {}) {
  const res = await fetch(`${GRAPH}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${await accessToken(userId)}`, 'content-type': 'application/json', ...TZ_UTC, ...(init.headers as Record<string, string>) },
  })
  if (res.status === 401) {
    tokens.delete(userId)
    throw new ProviderAuthError(`user ${userId}: Microsoft rejected the access token`)
  }
  if (res.status === 404 && (init.method ?? 'GET') === 'GET') return null
  if (!res.ok) throw new GraphError(res.status, await res.text())
  return res.status === 202 || res.status === 204 ? null : res.json()
}

export class GraphError extends Error {
  constructor(readonly status: number, readonly body: string) {
    super(`Microsoft Graph ${status}: ${body.slice(0, 500)}`)
  }
}

/** Graph's dateTimeTimeZone (UTC, see TZ_UTC) to a Date. */
const fromGraph = (t: { dateTime: string }) => new Date(t.dateTime.replace(/Z?$/, 'Z'))
/** Wall-clock time in the meeting's zone, so a series keeps its local time across DST. */
const toGraph = (d: Date, tz: string) => ({ dateTime: `${utcToZonedInput(d, tz)}:00`, timeZone: tz })

/** The app's rule (daily, weekly, every 2 weeks, optional count) as Graph's recurrence, anchored on the first start. */
export function toGraphRecurrence(rule: string | null, start: Date, tz: string) {
  const r = parseRrule(rule)
  if (!r) return null
  const startDate = utcToZonedInput(start, tz).slice(0, 10)
  const day = WEEKDAYS[new Date(`${startDate}T12:00:00Z`).getUTCDay()]
  return {
    pattern: { type: r.freq, interval: r.every, ...(r.freq === 'weekly' && { daysOfWeek: [day], firstDayOfWeek: 'monday' }) },
    // no recurrenceTimeZone: Exchange takes it from the start's zone (seen on a real tenant)
    range: r.count ? { type: 'numbered', startDate, numberOfOccurrences: r.count } : { type: 'noEnd', startDate },
  }
}

/** Back to the app's rule; null for anything the app doesn't make (monthly, several weekdays, an end date). */
export function fromGraphRecurrence(g: { pattern?: { type?: string; interval?: number; daysOfWeek?: string[] }; range?: { type?: string; numberOfOccurrences?: number } } | null): string | null {
  const p = g?.pattern
  if (!p || (p.type !== 'daily' && p.type !== 'weekly') || (p.interval !== 1 && p.interval !== 2)) return null
  if (p.type === 'weekly' && p.daysOfWeek?.length !== 1) return null
  const range = g.range?.type
  if (range !== 'noEnd' && range !== 'numbered') return null
  return toRrule({ freq: p.type, every: p.interval, count: range === 'numbered' ? (g.range!.numberOfOccurrences ?? null) : null })
}

const eventBody = (ev: EventInput) => ({
  subject: ev.title,
  body: { contentType: 'text', content: ev.description },
  start: toGraph(ev.start, ev.timezone),
  end: toGraph(ev.end, ev.timezone),
  attendees: ev.attendees.map((address) => ({ emailAddress: { address }, type: 'required' })),
  recurrence: toGraphRecurrence(ev.recurrence, ev.start, ev.timezone),
})

const addressOf = (header: string | undefined) => (/<([^>]+)>/.exec(header ?? '')?.[1] ?? header ?? '').trim().toLowerCase()
const fromHeader = (mime: string) => /^From: (.*)$/m.exec(mime.split('\r\n\r\n')[0])?.[1]

async function sendMime(userId: number, mime: string) {
  await call(userId, '/me/sendMail', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: Buffer.from(mime).toString('base64') })
}

// shortcut: "refused alias" is read from the error code; upgrade if a real tenant answers a refused alias differently.
const aliasRefused = (e: unknown) => e instanceof GraphError && /SendAs|SendOnBehalf/i.test(e.body)

export const realMicrosoft: Provider = {
  sendsInvites: true,
  words: WORDS.microsoft,
  async createEvent(userId, ev): Promise<CreatedEvent> {
    // Exchange sends the attendees its own invite; the Teams meeting comes from isOnlineMeeting
    const e = await call(userId, '/me/events', { method: 'POST', body: JSON.stringify({ ...eventBody(ev), isOnlineMeeting: true, onlineMeetingProvider: 'teamsForBusiness' }) })
    const joinUrl = e.onlineMeeting?.joinUrl ?? (await call(userId, `/me/events/${encodeURIComponent(e.id)}?$select=onlineMeeting`))?.onlineMeeting?.joinUrl
    if (!joinUrl) throw new Error(`Microsoft created event ${e.id} without a Teams link`)
    return { eventId: e.id, icalUid: e.iCalUId, meetUrl: joinUrl }
  },
  async updateEvent(userId, eventId, ev) {
    await call(userId, `/me/events/${encodeURIComponent(eventId)}`, { method: 'PATCH', body: JSON.stringify(eventBody(ev)) })
  },
  async cancelEvent(userId, eventId, reason) {
    try {
      await call(userId, `/me/events/${encodeURIComponent(eventId)}/cancel`, { method: 'POST', body: JSON.stringify({ comment: reason ?? '' }) })
    } catch (e) {
      // already deleted in Outlook: nothing left to cancel
      if (!(e instanceof GraphError && e.status === 404)) throw e
    }
  },
  async freeBusy(userId, from, to): Promise<Interval[]> {
    // calendarView, not getSchedule: on a real tenant getSchedule missed an event created a second earlier
    const q = new URLSearchParams({ startDateTime: from.toISOString(), endDateTime: to.toISOString(), $select: 'showAs,isCancelled,start,end', $top: '500' })
    const busy: Interval[] = []
    for (let path: string | null = `/me/calendarView?${q}`; path; ) {
      const r = await call(userId, path)
      for (const e of r?.value ?? []) {
        if (!e.isCancelled && ['busy', 'tentative', 'oof'].includes(e.showAs)) busy.push({ start: fromGraph(e.start), end: fromGraph(e.end) })
      }
      path = r?.['@odata.nextLink']?.slice(GRAPH.length) ?? null
    }
    return busy
  },
  async getEvent(userId, eventId): Promise<EventState | null> {
    const e = await call(userId, `/me/events/${encodeURIComponent(eventId)}?$select=subject,start,end,isCancelled`)
    if (!e) return null
    return { cancelled: !!e.isCancelled, title: e.subject ?? '', start: fromGraph(e.start), end: fromGraph(e.end) }
  },
  async sendEmail(userId, mime) {
    const from = addressOf(fromHeader(mime))
    try {
      await sendMime(userId, mime)
    } catch (e) {
      if (!aliasRefused(e)) throw e
      // Exchange won't send as the brand alias: send from the person's own address, and tell the admins how to fix it
      const [u] = await sql<{ email: string }[]>`SELECT email FROM users WHERE id = ${userId}`
      if (from === u.email) throw e
      await sendMime(userId, mime.replace(/^From: (.*)$/m, (line) => line.replace(/<[^>]+>$|[^\s<>]+@[^\s<>]+$/, `<${u.email}>`)))
      await sql`INSERT INTO alias_warnings (domain, address) VALUES (${from.split('@')[1]}, ${from}) ON CONFLICT (domain) DO UPDATE SET address = EXCLUDED.address, at = now()`
      return
    }
    if (from.includes('@')) await sql`DELETE FROM alias_warnings WHERE domain = ${from.split('@')[1]}`
  },
}
