import { randomUUID } from 'node:crypto'
import { sql } from '@/lib/db'
import { decrypt } from '@/lib/crypto'
import { googleClient } from '@/lib/install'
import { ProviderAuthError, WORDS, type CalendarEvent, type CreatedEvent, type EventInput, type EventState, type Provider, type Interval } from '@/lib/provider/types'

const CAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'
const tokens = new Map<number, { token: string; expires: number }>()

async function accessToken(userId: number): Promise<string> {
  const cached = tokens.get(userId)
  if (cached && cached.expires > Date.now() + 60_000) return cached.token
  const [user] = await sql<{ refreshToken: string | null }[]>`SELECT refresh_token FROM users WHERE id = ${userId}`
  if (!user?.refreshToken) throw new ProviderAuthError(`user ${userId} has no Google refresh token`)
  const client = await googleClient()
  if (!client) throw new Error('Google sign-in is not set up for this install')
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: decrypt(user.refreshToken),
      client_id: client.id,
      client_secret: client.secret,
    }),
  })
  const body = await res.json()
  if (!res.ok) {
    if (body.error === 'invalid_grant') throw new ProviderAuthError(`user ${userId}: refresh token revoked or expired`)
    throw new Error(`Google token refresh failed: ${res.status} ${JSON.stringify(body)}`)
  }
  tokens.set(userId, { token: body.access_token, expires: Date.now() + body.expires_in * 1000 })
  return body.access_token
}

async function call(userId: number, url: string, init: RequestInit = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { authorization: `Bearer ${await accessToken(userId)}`, 'content-type': 'application/json' },
  })
  if (res.status === 401) {
    tokens.delete(userId)
    throw new ProviderAuthError(`user ${userId}: Provider rejected the access token`)
  }
  const gone = res.status === 404 || res.status === 410
  if (!res.ok && !(gone && (init.method ?? 'GET') !== 'POST')) {
    throw new Error(`Google ${init.method ?? 'GET'} ${url} failed: ${res.status} ${await res.text()}`)
  }
  return res.status === 204 || gone ? null : res.json()
}

const eventBody = (ev: EventInput) => ({
  summary: ev.title,
  description: ev.description,
  start: { dateTime: ev.start.toISOString(), timeZone: ev.timezone },
  end: { dateTime: ev.end.toISOString(), timeZone: ev.timezone },
  // attendees on the guest list so Meet admits them without knocking
  attendees: ev.attendees.map((email) => ({ email })),
  recurrence: ev.recurrence ? [ev.recurrence] : [],
})

export const realGoogle: Provider = {
  sendsInvites: false,
  words: WORDS.google,
  async createEvent(userId, ev): Promise<CreatedEvent> {
    const body = {
      ...eventBody(ev),
      conferenceData: { createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } },
    }
    const e = await call(userId, `${CAL}?conferenceDataVersion=1&sendUpdates=none`, { method: 'POST', body: JSON.stringify(body) })
    if (!e.hangoutLink) throw new Error(`Google created event ${e.id} without a Meet link`)
    return { eventId: e.id, icalUid: e.iCalUID, meetUrl: e.hangoutLink }
  },
  async updateEvent(userId, eventId, ev) {
    await call(userId, `${CAL}/${encodeURIComponent(eventId)}?sendUpdates=none`, { method: 'PATCH', body: JSON.stringify(eventBody(ev)) })
  },
  async cancelEvent(userId, eventId) {
    await call(userId, `${CAL}/${encodeURIComponent(eventId)}?sendUpdates=none`, { method: 'DELETE' })
  },
  async freeBusy(userId, from, to): Promise<Interval[]> {
    const r = await call(userId, 'https://www.googleapis.com/calendar/v3/freeBusy', {
      method: 'POST',
      body: JSON.stringify({ timeMin: from.toISOString(), timeMax: to.toISOString(), items: [{ id: 'primary' }] }),
    })
    const cal = r.calendars?.primary
    if (cal?.errors?.length) throw new Error(`Google FreeBusy error: ${JSON.stringify(cal.errors)}`)
    return (cal?.busy ?? []).map((b: { start: string; end: string }) => ({ start: new Date(b.start), end: new Date(b.end) }))
  },
  async getEvent(userId, eventId): Promise<EventState | null> {
    const e = await call(userId, `${CAL}/${encodeURIComponent(eventId)}`)
    if (!e) return null
    return {
      cancelled: e.status === 'cancelled',
      title: e.summary ?? '',
      start: new Date(e.start?.dateTime ?? e.start?.date),
      end: new Date(e.end?.dateTime ?? e.end?.date),
    }
  },
  async listEvents(userId, calendarId, from, to) {
    const out: CalendarEvent[] = []
    let page = ''
    do {
      const q = new URLSearchParams({ singleEvents: 'true', timeMin: from.toISOString(), timeMax: to.toISOString(), maxResults: '250', ...(page && { pageToken: page }) })
      const r = await call(userId, `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?${q}`)
      if (!r) break // calendar gone
      for (const e of r.items ?? []) out.push(fromGoogleEvent(e))
      page = r.nextPageToken ?? ''
    } while (page)
    return out
  },
  async sendEmail(userId, mime) {
    await call(userId, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      body: JSON.stringify({ raw: Buffer.from(mime).toString('base64url') }),
    })
  },
}

type GoogleTime = { dateTime?: string; date?: string }
type GoogleEvent = {
  id: string; iCalUID?: string; status?: string; summary?: string; location?: string; htmlLink?: string; hangoutLink?: string
  start?: GoogleTime; end?: GoogleTime
  attendees?: { self?: boolean; responseStatus?: string }[]
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] }
}

/** One item of Google's events.list (singleEvents=true). */
export function fromGoogleEvent(e: GoogleEvent): CalendarEvent {
  const allDay = !e.start?.dateTime
  // all-day: dates like 2026-11-24, the end being the day after
  const at = (t?: GoogleTime) => new Date(t?.dateTime ?? `${t?.date}T00:00:00Z`)
  return {
    eventId: e.id,
    icalUid: e.iCalUID ?? '',
    title: e.summary ?? '',
    start: at(e.start),
    end: at(e.end),
    allDay,
    location: e.location ?? '',
    videoUrl: e.hangoutLink ?? e.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri ?? '',
    openUrl: e.htmlLink ?? '',
    declined: e.attendees?.find((a) => a.self)?.responseStatus === 'declined',
    cancelled: e.status === 'cancelled',
  }
}
