import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sql } from '@/lib/db'
import { encrypt } from '@/lib/crypto'
import { createMeeting, cancelMeeting, vanityUrl } from '@/lib/meetings'
import { forgetTokens, fromGraphRecurrence, realMicrosoft as ms, toGraphRecurrence } from '@/lib/microsoft/real'
import { readFileSync } from 'node:fs'
import { decodeMime, input, makeUser, microsoftInstall, reset } from './helpers'

// Graph mocked at the fetch level. Where a response was recorded on a real Microsoft 365 tenant, the test replays it
// from tests/fixtures/graph/ (fake-valued); the rest are hand-written in the documented shape.

type Call = { method: string; url: string; body: string; headers: Record<string, string> }
const calls: Call[] = []
let reply: (c: Call) => Response | undefined
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const graph = (path: string) => calls.filter((c) => c.url.startsWith('https://graph.microsoft.com/v1.0' + path))
/** A recorded Graph exchange (scrubbed: fake names, addresses and IDs). */
const recorded = (name: string) => JSON.parse(readFileSync(`${__dirname}/fixtures/graph/${name}.json`, 'utf8')) as { request: { body: unknown }; response: { status: number; body: unknown } }
const replay = (name: string) => { const r = recorded(name).response; return json(r.body, r.status) }
const EVENT = { id: 'AAMkAD-ev1', iCalUId: '040000008200E00074C5B7101A82E008-ev1', onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0' } }

let userId: number
beforeEach(async () => {
  await reset()
  calls.length = 0
  forgetTokens()
  reply = () => undefined
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const c = { method: init.method ?? 'GET', url: String(url), body: String(init.body ?? ''), headers: (init.headers ?? {}) as Record<string, string> }
    calls.push(c)
    if (c.url.endsWith('/oauth2/v2.0/token')) return json({ access_token: 'at', refresh_token: 'rt-new', expires_in: 3600 })
    const r = reply(c)
    if (r) return r
    if (c.method === 'POST' && c.url.endsWith('/me/events')) return json(EVENT, 201)
    if (c.method === 'PATCH') return json(EVENT)
    if (c.url.endsWith('/cancel') || c.url.endsWith('/me/sendMail')) return new Response(null, { status: 202 })
    throw new Error(`unexpected ${c.method} ${c.url}`)
  })
  await microsoftInstall.on()
  userId = (await makeUser('ana@contoso.test')).id
  await sql`UPDATE users SET refresh_token = ${encrypt('rt-old')}`
})
afterEach(() => vi.unstubAllGlobals())
afterAll(microsoftInstall.back)

const ev = (over = {}) => ({
  title: 'Acme weekly', description: 'Agenda', start: new Date('2030-03-04T09:00:00Z'), end: new Date('2030-03-04T09:30:00Z'),
  timezone: 'Europe/Zagreb', attendees: ['client@acme.com'], recurrence: null as string | null, ...over,
})

describe('Graph calendar', () => {
  it('creates an Outlook event with attendees and Teams, in local time, and maps the IDs and join URL', async () => {
    expect(await ms.createEvent(userId, ev())).toEqual({ eventId: EVENT.id, icalUid: EVENT.iCalUId, meetUrl: EVENT.onlineMeeting.joinUrl })
    const [c] = graph('/me/events')
    const body = JSON.parse(c.body)
    expect(body).toMatchObject({
      subject: 'Acme weekly',
      isOnlineMeeting: true,
      onlineMeetingProvider: 'teamsForBusiness',
      start: { dateTime: '2030-03-04T10:00:00', timeZone: 'Europe/Zagreb' },
      end: { dateTime: '2030-03-04T10:30:00', timeZone: 'Europe/Zagreb' },
      attendees: [{ emailAddress: { address: 'client@acme.com' }, type: 'required' }],
      recurrence: null,
    })
    expect(c.headers.authorization).toBe('Bearer at')
  })

  it('takes the IDs and join URL from a real create response', async () => {
    reply = (c) => (c.method === 'POST' && c.url.endsWith('/me/events') ? replay('08-event-create') : undefined)
    expect(await ms.createEvent(userId, ev())).toEqual({ eventId: 'fake-id-5', icalUid: 'fake-iCalUId-7', meetUrl: 'https://teams.microsoft.com/l/meetup-join/fake-joinUrl-9' })
  })

  it('reads the join URL back when the create response has none yet', async () => {
    reply = (c) => {
      if (c.method === 'POST' && c.url.endsWith('/me/events')) return json({ ...EVENT, onlineMeeting: null }, 201)
      if (c.url.includes('$select=onlineMeeting')) return json({ onlineMeeting: EVENT.onlineMeeting })
    }
    expect((await ms.createEvent(userId, ev())).meetUrl).toBe(EVENT.onlineMeeting.joinUrl)
  })

  it('updates with PATCH and cancels with the reason as the comment', async () => {
    await ms.updateEvent(userId, 'ev/1', ev({ title: 'Moved' }))
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', url: 'https://graph.microsoft.com/v1.0/me/events/ev%2F1' })
    expect(JSON.parse(calls.at(-1)!.body).subject).toBe('Moved')
    await ms.cancelEvent(userId, 'ev1', 'Client asked to move it')
    expect(calls.at(-1)).toMatchObject({ method: 'POST', url: 'https://graph.microsoft.com/v1.0/me/events/ev1/cancel' })
    expect(JSON.parse(calls.at(-1)!.body)).toEqual({ comment: 'Client asked to move it' })
  })

  it('cancelling an event already deleted in Outlook is fine', async () => {
    reply = (c) => (c.url.endsWith('/cancel') ? json({ error: { code: 'ErrorItemNotFound' } }, 404) : undefined)
    await expect(ms.cancelEvent(userId, 'gone')).resolves.toBeUndefined()
  })

  it('reads busy times from the calendar view in UTC, across pages; free and cancelled time is not busy', async () => {
    const item = (showAs: string, from: string, to: string, isCancelled = false) =>
      ({ showAs, isCancelled, start: { dateTime: `2030-03-04T${from}:00.0000000`, timeZone: 'UTC' }, end: { dateTime: `2030-03-04T${to}:00.0000000`, timeZone: 'UTC' } })
    reply = (c) => {
      if (c.url.includes('/me/calendarView?page=2')) return json({ value: [item('oof', '16:00', '17:00')] })
      if (c.url.includes('/me/calendarView')) return json({ value: [item('busy', '09:00', '10:00'), item('tentative', '12:00', '12:30'), item('free', '14:00', '15:00'), item('busy', '15:00', '15:30', true)],
        '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/calendarView?page=2' })
    }
    const busy = await ms.freeBusy(userId, new Date('2030-03-04T00:00:00Z'), new Date('2030-03-05T00:00:00Z'))
    expect(busy).toEqual([
      { start: new Date('2030-03-04T09:00:00Z'), end: new Date('2030-03-04T10:00:00Z') },
      { start: new Date('2030-03-04T12:00:00Z'), end: new Date('2030-03-04T12:30:00Z') },
      { start: new Date('2030-03-04T16:00:00Z'), end: new Date('2030-03-04T17:00:00Z') },
    ])
    const c = graph('/me/calendarView')[0]
    expect(new URL(c.url).searchParams.get('startDateTime')).toBe('2030-03-04T00:00:00.000Z')
    expect(c.headers.prefer).toBe('outlook.timezone="UTC"')
  })

  it('reads an event back; a 404 and the cancelled flag both read as cancelled', async () => {
    reply = (c) => {
      if (c.url.includes('/me/events/live')) return json({ subject: 'Acme', isCancelled: false, start: { dateTime: '2030-03-04T09:00:00.0000000', timeZone: 'UTC' }, end: { dateTime: '2030-03-04T09:30:00.0000000', timeZone: 'UTC' } })
      if (c.url.includes('/me/events/cancelled')) return json({ subject: 'Acme', isCancelled: true, start: { dateTime: '2030-03-04T09:00:00.0000000', timeZone: 'UTC' }, end: { dateTime: '2030-03-04T09:30:00.0000000', timeZone: 'UTC' } })
      // a cancelled event is gone from the organizer's calendar: a real tenant read it back as this 404
      if (c.url.includes('/me/events/deleted')) return replay('13-event-get-cancelled')
    }
    expect(await ms.getEvent(userId, 'live')).toEqual({ cancelled: false, title: 'Acme', start: new Date('2030-03-04T09:00:00Z'), end: new Date('2030-03-04T09:30:00Z') })
    expect((await ms.getEvent(userId, 'cancelled'))?.cancelled).toBe(true)
    expect(await ms.getEvent(userId, 'deleted')).toBeNull()
  })
})

describe('recurrence', () => {
  const start = new Date('2030-03-04T09:00:00Z') // a Monday, 10:00 in Zagreb
  it.each([
    ['RRULE:FREQ=DAILY', { pattern: { type: 'daily', interval: 1 }, range: { type: 'noEnd' } }],
    ['RRULE:FREQ=DAILY;COUNT=5', { pattern: { type: 'daily', interval: 1 }, range: { type: 'numbered', numberOfOccurrences: 5 } }],
    ['RRULE:FREQ=WEEKLY', { pattern: { type: 'weekly', interval: 1, daysOfWeek: ['monday'] }, range: { type: 'noEnd' } }],
    ['RRULE:FREQ=WEEKLY;COUNT=4', { pattern: { type: 'weekly', interval: 1, daysOfWeek: ['monday'] }, range: { type: 'numbered', numberOfOccurrences: 4 } }],
    ['RRULE:FREQ=WEEKLY;INTERVAL=2', { pattern: { type: 'weekly', interval: 2, daysOfWeek: ['monday'] }, range: { type: 'noEnd' } }],
    ['RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=6', { pattern: { type: 'weekly', interval: 2, daysOfWeek: ['monday'] }, range: { type: 'numbered', numberOfOccurrences: 6 } }],
  ])('%s converts to Graph and back', (rule, shape) => {
    const g = toGraphRecurrence(rule, start, 'Europe/Zagreb')!
    expect(g).toEqual({ ...shape, pattern: { ...shape.pattern, ...(shape.pattern.type === 'weekly' && { firstDayOfWeek: 'monday' }) }, range: { ...shape.range, startDate: '2030-03-04' } })
    expect(fromGraphRecurrence(g)).toBe(rule)
  })

  it.each([['25-series-daily-get', 'RRULE:FREQ=DAILY;COUNT=4'], ['28-series-weekly-get', 'RRULE:FREQ=WEEKLY;COUNT=4'], ['31-series-biweekly-get', 'RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=4']])(
    'reads the series Exchange returned (%s)', (name, rule) => {
      expect(fromGraphRecurrence((recorded(name).response.body as { recurrence: never }).recurrence)).toBe(rule)
    })

  it('takes the weekday from the local date, not the UTC one', () => {
    // Monday 00:30 in Zagreb is still Sunday in UTC
    expect(toGraphRecurrence('RRULE:FREQ=WEEKLY', new Date('2030-03-03T23:30:00Z'), 'Europe/Zagreb')!.pattern.daysOfWeek).toEqual(['monday'])
  })

  it('reads rules the app does not make as none', () => {
    expect(fromGraphRecurrence({ pattern: { type: 'absoluteMonthly', interval: 1 }, range: { type: 'noEnd' } })).toBeNull()
    expect(fromGraphRecurrence({ pattern: { type: 'weekly', interval: 1, daysOfWeek: ['monday', 'friday'] }, range: { type: 'noEnd' } })).toBeNull()
    expect(fromGraphRecurrence({ pattern: { type: 'daily', interval: 1 }, range: { type: 'endDate' } })).toBeNull()
    expect(fromGraphRecurrence(null)).toBeNull()
  })
})

describe('Graph mail', () => {
  const mime = (from: string) => `From: =?UTF-8?B?QWNtZQ==?= <${from}>\r\nTo: client@acme.com\r\nSubject: Hi\r\nMIME-Version: 1.0\r\n\r\nbody`
  const sentFrom = (c: Call) => /^From: (.*)$/m.exec(Buffer.from(c.body, 'base64').toString())?.[1]
  const refuse = (c: Call) =>
    c.url.endsWith('/me/sendMail') && Buffer.from(c.body, 'base64').toString().includes('@acme-brand.test')
      ? json({ error: { code: 'ErrorSendAsDenied', message: 'The user account which was used to submit this request does not have the right to send mail on behalf of the specified sending account.' } }, 403)
      : undefined

  it('sends raw MIME, base64, as text/plain', async () => {
    await ms.sendEmail(userId, mime('ana@contoso.test'))
    const [c] = graph('/me/sendMail')
    expect(c.headers['content-type']).toBe('text/plain')
    expect(Buffer.from(c.body, 'base64').toString()).toBe(mime('ana@contoso.test'))
  })

  it('a refused alias is resent from the primary address and warns admins once per brand; an alias send that works clears it', async () => {
    reply = refuse
    await ms.sendEmail(userId, mime('ana@acme-brand.test'))
    await ms.sendEmail(userId, mime('no-reply@acme-brand.test'))
    const sends = graph('/me/sendMail')
    expect(sends.map(sentFrom)).toEqual([
      '=?UTF-8?B?QWNtZQ==?= <ana@acme-brand.test>', '=?UTF-8?B?QWNtZQ==?= <ana@contoso.test>',
      '=?UTF-8?B?QWNtZQ==?= <no-reply@acme-brand.test>', '=?UTF-8?B?QWNtZQ==?= <ana@contoso.test>',
    ])
    expect(await sql`SELECT domain, address FROM alias_warnings`).toEqual([{ domain: 'acme-brand.test', address: 'no-reply@acme-brand.test' }])

    reply = () => undefined
    await ms.sendEmail(userId, mime('ana@acme-brand.test'))
    expect(await sql`SELECT 1 FROM alias_warnings`).toHaveLength(0)
  })

  it('other send errors are not retried', async () => {
    reply = (c) => (c.url.endsWith('/me/sendMail') ? json({ error: { code: 'ErrorQuotaExceeded' } }, 403) : undefined)
    await expect(ms.sendEmail(userId, mime('ana@acme-brand.test'))).rejects.toThrow('ErrorQuotaExceeded')
    expect(graph('/me/sendMail')).toHaveLength(1)
  })
})

describe('a meeting on a Microsoft install', () => {
  it('creates the Teams event, sends only the branded note, and leaves the cancel notice to Exchange', async () => {
    const user = { id: userId, email: 'ana@contoso.test', name: 'Ana', timezone: 'Europe/Zagreb', isAdmin: false, brand: 'hooli' as const }
    const { meeting } = await createMeeting(user, input({ slug: 'acme-weekly' }), ms)
    expect(meeting.meetUrl).toBe(EVENT.onlineMeeting.joinUrl)
    expect(vanityUrl(meeting)).toContain('/m/acme-weekly')
    const notes = graph('/me/sendMail').map((c) => decodeMime(Buffer.from(c.body, 'base64').toString()))
    expect(notes).toHaveLength(1)
    expect(notes[0].ics).toBe('')
    expect(notes[0].html).toContain('/m/acme-weekly')

    await cancelMeeting(user, meeting.id, ms)
    expect(graph(`/me/events/${EVENT.id}/cancel`)).toHaveLength(1)
    expect(graph('/me/sendMail')).toHaveLength(1)
  })
})
