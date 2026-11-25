import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sql } from '@/lib/db'
import { encrypt } from '@/lib/crypto'
import { fakeProvider } from '@/lib/provider'
import { createMeeting, cancelMeeting, listMeetings } from '@/lib/meetings'
import { listCalendarItems, showsOwnCalendar, syncAfterSignIn, syncCalendars, upcomingTimeline } from '@/lib/calendar'
import { removeUser } from '@/lib/session'
import { fromGoogleEvent, realGoogle } from '@/lib/google/real'
import { input, makeUser, reset } from './helpers'

beforeEach(reset)
afterAll(() => sql.end())

const NOW = new Date('2030-03-01T09:00:00Z')
const at = (days: number, hours = 0) => new Date(NOW.getTime() + days * 864e5 + hours * 36e5)
const titles = async (userId: number, view: 'upcoming' | 'past' = 'upcoming') => (await listCalendarItems(userId, view, NOW)).map((e) => e.title)

describe('calendar events sync (primary calendar)', () => {
  it('right after sign-in, the person’s calendar is there without waiting for the sync loop', async () => {
    const u = await makeUser('ana@hooli.test')
    const soon = new Date(Date.now() + 864e5)
    fakeProvider.addCalendarEvent(u.id, { title: 'Tomorrow', start: soon, end: new Date(soon.getTime() + 36e5) })
    await syncAfterSignIn(u.id, fakeProvider)
    expect((await listCalendarItems(u.id, 'upcoming', new Date())).map((e) => e.title)).toEqual(['Tomorrow'])
  })

  it('stores events from outside the app in the window, not the app’s own, declined or cancelled ones', async () => {
    const u = await makeUser('ana@hooli.test')
    await createMeeting(u, input({ title: 'Made in the app', start: at(2) }))
    fakeProvider.addCalendarEvent(u.id, { title: 'Partner coordination', start: at(1, 9), end: at(1, 10), videoUrl: 'https://meet.google.com/abc', location: 'Office' })
    fakeProvider.addCalendarEvent(u.id, { title: 'Declined', start: at(1), end: at(1, 1), declined: true })
    fakeProvider.addCalendarEvent(u.id, { title: 'Cancelled', start: at(1), end: at(1, 1), cancelled: true })
    fakeProvider.addCalendarEvent(u.id, { title: 'Too far ahead', start: at(91), end: at(91, 1) })
    fakeProvider.addCalendarEvent(u.id, { title: 'Last week', start: at(-7), end: at(-7, 1) })
    fakeProvider.addCalendarEvent(u.id, { title: 'Too long ago', start: at(-31), end: at(-31, 1) })
    await syncCalendars(fakeProvider, NOW)
    expect(await titles(u.id)).toEqual(['Partner coordination'])
    expect(await titles(u.id, 'past')).toEqual(['Last week'])
    const [e] = await listCalendarItems(u.id, 'upcoming', NOW)
    expect(e).toMatchObject({ location: 'Office', videoUrl: 'https://meet.google.com/abc', allDay: false })
    expect(e.openUrl).toMatch(/^https:\/\/calendar\.google\.com\//)
  })

  it('follows moves and deletions in the calendar, and drops what left the window', async () => {
    const u = await makeUser('ana@hooli.test')
    const moved = fakeProvider.addCalendarEvent(u.id, { title: 'Moved', start: at(1), end: at(1, 1) })
    fakeProvider.addCalendarEvent(u.id, { title: 'Deleted', start: at(2), end: at(2, 1) })
    await syncCalendars(fakeProvider, NOW)
    expect(await titles(u.id)).toEqual(['Moved', 'Deleted'])
    fakeProvider.calendars.get(u.id)!.set('primary', [{ ...moved, start: at(3), end: at(3, 1) }])
    await syncCalendars(fakeProvider, NOW)
    const items = await listCalendarItems(u.id, 'upcoming', NOW)
    expect(items.map((e) => [e.title, e.startsAt.toISOString()])).toEqual([['Moved', at(3).toISOString()]])
    // 40 days later the event is long past the 30-day window
    await syncCalendars(fakeProvider, at(40))
    expect(await sql`SELECT 1 FROM calendar_events`).toHaveLength(0)
  })

  it('leaves out every occurrence of an app series, and the event of a cancelled app meeting', async () => {
    const u = await makeUser('ana@hooli.test')
    const { meeting } = await createMeeting(u, input({ title: 'Weekly', start: at(1), repeat: { freq: 'weekly', every: 1, count: null } }))
    // Google lists a series' occurrences with their own ids and the series' iCalUID
    fakeProvider.addCalendarEvent(u.id, { eventId: `${meeting.googleEventId}_20300309T090000Z`, icalUid: meeting.icalUid, title: 'Weekly', start: at(8), end: at(8, 1) })
    const { meeting: gone } = await createMeeting(u, input({ title: 'Called off', start: at(4) }))
    await cancelMeeting(u, gone.id)
    await syncCalendars(fakeProvider, NOW)
    expect(await titles(u.id)).toEqual([])
  })

  it('puts all-day events at midnight in the person’s timezone', async () => {
    const u = await makeUser('ana@hooli.test', 'Asia/Ho_Chi_Minh')
    fakeProvider.addCalendarEvent(u.id, { title: 'Holiday', allDay: true, start: new Date('2030-03-03T00:00:00Z'), end: new Date('2030-03-04T00:00:00Z') })
    await syncCalendars(fakeProvider, NOW)
    const [e] = await listCalendarItems(u.id, 'upcoming', NOW)
    expect([e.allDay, e.startsAt.toISOString(), e.endsAt.toISOString()]).toEqual([true, '2030-03-02T17:00:00.000Z', '2030-03-03T17:00:00.000Z'])
  })

  it('keeps only https links: anything in an invite could be a javascript: link', async () => {
    const u = await makeUser('ana@hooli.test')
    fakeProvider.addCalendarEvent(u.id, { title: 'Sneaky', start: at(1), end: at(1, 1), videoUrl: 'javascript:alert(1)', openUrl: 'http://example.com' })
    await syncCalendars(fakeProvider, NOW)
    expect(await listCalendarItems(u.id, 'upcoming', NOW)).toMatchObject([{ videoUrl: '', openUrl: '' }])
  })

  it('a revoked user loses their stored events and gets the broken-access banner; the others still sync', async () => {
    const a = await makeUser('ana@hooli.test')
    const b = await makeUser('bo@hooli.test')
    fakeProvider.addCalendarEvent(a.id, { title: 'A’s', start: at(1), end: at(1, 1) })
    fakeProvider.addCalendarEvent(b.id, { title: 'B’s', start: at(1), end: at(1, 1) })
    await syncCalendars(fakeProvider, NOW)
    fakeProvider.revoked.add(a.id)
    fakeProvider.addCalendarEvent(b.id, { title: 'B’s second', start: at(2), end: at(2, 1) })
    const r = await syncCalendars(fakeProvider, NOW)
    expect(r.failed).toEqual([a.id])
    expect(await titles(a.id)).toEqual([])
    expect((await sql`SELECT sync_error FROM users WHERE id = ${a.id}`)[0].syncError).toBeTruthy()
    expect(await titles(b.id)).toEqual(['B’s', 'B’s second'])
  })

  it('a user removed by an admin keeps no copy of their calendar', async () => {
    const u = await makeUser('ana@hooli.test')
    fakeProvider.addCalendarEvent(u.id, { title: 'Private thing', start: at(1), end: at(1, 1) })
    await syncCalendars(fakeProvider, NOW)
    await removeUser(u.id)
    expect(await titles(u.id)).toEqual([])
    await syncCalendars(fakeProvider, NOW) // and the sync doesn't bring it back
    expect(await titles(u.id)).toEqual([])
  })
})

describe('the meeting list with calendar events', () => {
  it('counts timed calendar events with app meetings, soonest first; all-day events don’t count', async () => {
    const u = await makeUser('ana@hooli.test')
    await createMeeting(u, input({ title: 'App meeting', start: at(2) }))
    fakeProvider.addCalendarEvent(u.id, { title: 'Invite', start: at(1), end: at(1, 1) })
    fakeProvider.addCalendarEvent(u.id, { title: 'Holiday', allDay: true, start: new Date('2030-03-01T00:00:00Z'), end: new Date('2030-03-02T00:00:00Z') })
    await syncCalendars(fakeProvider, NOW)
    const meetings = await listMeetings(u, 'upcoming', { brands: ['hooli'] }, NOW)
    const live = upcomingTimeline(meetings, await listCalendarItems(u.id, 'upcoming', NOW))
    expect(live.map((c) => c.event?.title ?? c.meeting?.title)).toEqual(['Invite', 'App meeting'])
  })

  it('shows calendar events only in the owner’s own view, never with a client filter', () => {
    const admin = { id: 1, isAdmin: true }
    expect(showsOwnCalendar({ id: 2, isAdmin: false }, {})).toBe(true)
    expect(showsOwnCalendar(admin, {})).toBe(true) // "Everyone": their own calendar, nobody else's
    expect(showsOwnCalendar(admin, { organizerId: 1 })).toBe(true)
    expect(showsOwnCalendar(admin, { organizerId: 2 })).toBe(false)
    expect(showsOwnCalendar({ id: 2, isAdmin: false }, { clientId: 5 })).toBe(false)
  })

  it('stores events per person: nobody’s list holds another person’s events', async () => {
    const a = await makeUser('ana@hooli.test')
    const b = await makeUser('bo@hooli.test')
    fakeProvider.addCalendarEvent(b.id, { title: 'Bo’s dentist', start: at(1), end: at(1, 1) })
    await syncCalendars(fakeProvider, NOW)
    expect(await titles(a.id)).toEqual([])
  })

  it('an admin sees a colleague’s app meeting once, not again as their own calendar event', async () => {
    const admin = { ...(await makeUser('ana@hooli.test')), isAdmin: true }
    const colleague = await makeUser('bo@hooli.test')
    const { meeting } = await createMeeting(colleague, input({ title: 'Bo’s meeting with Ana', start: at(1), attendees: ['ana@hooli.test'] }))
    fakeProvider.addCalendarEvent(admin.id, { icalUid: meeting.icalUid, title: 'Bo’s meeting with Ana', start: at(1), end: at(1, 0.5) })
    await syncCalendars(fakeProvider, NOW)
    const meetings = await listMeetings(admin, 'upcoming', { brands: ['hooli'] }, NOW)
    const live = upcomingTimeline(meetings, await listCalendarItems(admin.id, 'upcoming', NOW))
    expect(live.map((c) => (c.meeting ? 'meeting' : 'event'))).toEqual(['meeting'])
  })
})

describe('Google events.list', () => {
  // Google's documented answer shape, hand-written
  const item = (over: object) => ({ id: 'ev1', iCalUID: 'ev1@google.com', status: 'confirmed', summary: 'Kumulativ coordination', htmlLink: 'https://www.google.com/calendar/event?eid=ZXYx',
    start: { dateTime: '2030-03-02T18:15:00+07:00' }, end: { dateTime: '2030-03-02T19:00:00+07:00' }, ...over })

  it('reads timed, all-day, declined, cancelled and video-link events', () => {
    expect(fromGoogleEvent(item({ location: 'Zagreb', hangoutLink: 'https://meet.google.com/xyz' }))).toEqual({
      eventId: 'ev1', icalUid: 'ev1@google.com', title: 'Kumulativ coordination', start: new Date('2030-03-02T11:15:00Z'), end: new Date('2030-03-02T12:00:00Z'),
      allDay: false, location: 'Zagreb', videoUrl: 'https://meet.google.com/xyz', openUrl: 'https://www.google.com/calendar/event?eid=ZXYx', declined: false, cancelled: false,
    })
    const allDay = fromGoogleEvent(item({ start: { date: '2030-03-03' }, end: { date: '2030-03-05' } }))
    expect([allDay.allDay, allDay.start.toISOString(), allDay.end.toISOString()]).toEqual([true, '2030-03-03T00:00:00.000Z', '2030-03-05T00:00:00.000Z'])
    expect(fromGoogleEvent(item({ attendees: [{ email: 'x@y.z', responseStatus: 'accepted' }, { self: true, responseStatus: 'declined' }] })).declined).toBe(true)
    expect(fromGoogleEvent(item({ status: 'cancelled' })).cancelled).toBe(true)
    expect(fromGoogleEvent(item({ conferenceData: { entryPoints: [{ entryPointType: 'phone', uri: 'tel:+1' }, { entryPointType: 'video', uri: 'https://zoom.us/j/1' }] } })).videoUrl).toBe('https://zoom.us/j/1')
    // a private event of the owner comes with its title; it's shown in full
    expect(fromGoogleEvent(item({ visibility: 'private', summary: 'Doctor' })).title).toBe('Doctor')
  })

  describe('over HTTP', () => {
    const urls: string[] = []
    beforeEach(async () => {
      urls.length = 0
      await sql`UPDATE install_settings SET google_client_id = 'cid', google_client_secret = ${encrypt('secret')}`
      vi.stubGlobal('fetch', async (url: string) => {
        urls.push(String(url))
        const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } })
        if (String(url).endsWith('/token')) return json({ access_token: 'at', expires_in: 3600 })
        const page = new URL(url).searchParams.get('pageToken')
        return page ? json({ items: [item({ id: 'ev2' })] }) : json({ items: [item({})], nextPageToken: 'p2' })
      })
    })
    afterEach(async () => {
      vi.unstubAllGlobals()
      await sql`UPDATE install_settings SET google_client_id = NULL, google_client_secret = NULL`
    })

    it('reads every page, expanded into single occurrences, within the window', async () => {
      const u = await makeUser('listing@hooli.test')
      await sql`UPDATE users SET refresh_token = ${encrypt('rt')} WHERE id = ${u.id}`
      const events = await realGoogle.listEvents!(u.id, 'primary', at(-30), at(90))
      expect(events.map((e) => e.eventId)).toEqual(['ev1', 'ev2'])
      const q = new URL(urls.find((x) => x.includes('/calendars/primary/events'))!).searchParams
      expect([q.get('singleEvents'), q.get('timeMin'), q.get('timeMax')]).toEqual(['true', at(-30).toISOString(), at(90).toISOString()])
    })
  })
})
