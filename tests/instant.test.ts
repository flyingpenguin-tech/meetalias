import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { sql } from '@/lib/db'
import { fakeProvider } from '@/lib/provider'
import { cancelMeeting, countCancelled, createInstantMeeting, createMeeting, deleteCancelledMeetings, deleteMeeting, endMeetingNow, getMeeting } from '@/lib/meetings'
import { input, makeUser, reset } from './helpers'

beforeEach(reset)
afterAll(() => sql.end())

const NOW = new Date('2030-05-06T10:00:00Z')

describe('instant meetings', () => {
  it('starts now for 30 minutes, no guests, with a Meet link and a link nobody can guess', async () => {
    const u = await makeUser('ana@hooli.test')
    const { meeting: a } = await createInstantMeeting(u, fakeProvider, NOW)
    const { meeting: b } = await createInstantMeeting(u, fakeProvider, NOW)
    expect([a.title, a.startsAt, a.endsAt.getTime() - a.startsAt.getTime(), a.attendees]).toEqual(['Instant meeting', NOW, 30 * 60_000, []])
    expect(a.meetUrl).toMatch(/^https:\/\/meet\.google\.com\//)
    expect(a.slug).toMatch(/^now-[0-9a-f]{12}$/)
    expect(b.slug).not.toBe(a.slug)
    expect(fakeProvider.events.get(a.googleEventId)).toMatchObject({ start: NOW, attendees: [] }) // blocks the calendar
    expect(fakeProvider.sent).toHaveLength(0) // nobody to invite
  })

  it('can have a link of its own, checked like any other', async () => {
    const u = await makeUser('ana@hooli.test')
    expect((await createInstantMeeting(u, fakeProvider, NOW, 'quick-chat')).meeting.slug).toBe('quick-chat')
    await expect(createInstantMeeting(u, fakeProvider, NOW, 'quick-chat')).rejects.toMatchObject({ fields: { slug: expect.stringContaining('already taken') } })
    await expect(createInstantMeeting(u, fakeProvider, NOW, 'Quick Chat!')).rejects.toMatchObject({ fields: { slug: expect.stringContaining('lowercase') } })
  })

  it('End now frees the calendar from now on, without emails', async () => {
    const u = await makeUser('ana@hooli.test')
    const { meeting } = await createInstantMeeting(u, fakeProvider, NOW)
    const later = new Date(NOW.getTime() + 12 * 60_000)
    const ended = await endMeetingNow(u, meeting.id, fakeProvider, later)
    expect([ended.endsAt, ended.status]).toEqual([later, 'scheduled'])
    expect(fakeProvider.events.get(meeting.googleEventId)!.end).toEqual(later)
    expect(fakeProvider.sent).toHaveLength(0)
    // ended at once: a calendar event must end after it starts
    const { meeting: quick } = await createInstantMeeting(u, fakeProvider, NOW)
    expect((await endMeetingNow(u, quick.id, fakeProvider, new Date(NOW.getTime()))).endsAt).toEqual(new Date(NOW.getTime() + 1000))
  })

  it('only a single meeting that is on right now can be ended, and only by who may see it', async () => {
    const u = await makeUser('ana@hooli.test')
    const other = await makeUser('bo@hooli.test')
    const { meeting: future } = await createMeeting(u, input({ start: new Date('2030-05-07T10:00:00Z') }))
    await expect(endMeetingNow(u, future.id, fakeProvider, NOW)).rejects.toThrow()
    const { meeting: series } = await createMeeting(u, input({ start: NOW, repeat: { freq: 'weekly', every: 1, count: null } }))
    await expect(endMeetingNow(u, series.id, fakeProvider, new Date(NOW.getTime() + 60_000))).rejects.toThrow()
    const { meeting: mine } = await createInstantMeeting(u, fakeProvider, NOW)
    await expect(endMeetingNow(other, mine.id, fakeProvider, new Date(NOW.getTime() + 60_000))).rejects.toThrow()
    expect((await getMeeting(u, mine.id)).endsAt).toEqual(new Date(NOW.getTime() + 30 * 60_000))
  })
})

describe('deleting meetings', () => {
  const gone = async (id: number) => (await sql`SELECT 1 FROM meetings WHERE id = ${id}`).length === 0

  it('an upcoming one is cancelled first: guests told, calendar event gone, then removed', async () => {
    const u = await makeUser('ana@hooli.test')
    const { meeting } = await createMeeting(u, input({ start: new Date('2030-05-07T10:00:00Z') }))
    fakeProvider.sent.length = 0
    await deleteMeeting(u, meeting.id, fakeProvider, NOW)
    expect(fakeProvider.events.get(meeting.googleEventId)!.cancelled).toBe(true)
    expect(fakeProvider.sent).toHaveLength(1) // the cancellation to client@acme.com
    expect(await gone(meeting.id)).toBe(true)
    expect(await sql`SELECT 1 FROM meeting_attendees WHERE meeting_id = ${meeting.id}`).toHaveLength(0)
  })

  it('one that is over leaves the calendar quietly; a cancelled one only leaves the app', async () => {
    const u = await makeUser('ana@hooli.test')
    const { meeting: over } = await createInstantMeeting(u, fakeProvider, NOW)
    fakeProvider.sent.length = 0
    await deleteMeeting(u, over.id, fakeProvider, new Date(NOW.getTime() + 3600_000))
    expect([fakeProvider.events.get(over.googleEventId)!.cancelled, fakeProvider.sent.length, await gone(over.id)]).toEqual([true, 0, true])
    const { meeting: off } = await createMeeting(u, input({ start: new Date('2030-05-07T10:00:00Z') }))
    await cancelMeeting(u, off.id)
    fakeProvider.failNext = 'cancelEvent' // must not be called again
    await deleteMeeting(u, off.id, fakeProvider, NOW)
    expect(await gone(off.id)).toBe(true)
  })

  it('deletes a meeting of another site the person may use, as the all-sites list offers it', async () => {
    const ops = await makeUser('ana@hooli.test', 'Europe/Zagreb', 'northwind')
    const { meeting } = await createMeeting(ops, input())
    await cancelMeeting(ops, meeting.id, fakeProvider)
    await deleteMeeting({ ...ops, brand: 'hooli' }, meeting.id, fakeProvider, NOW)
    await expect(getMeeting(ops, meeting.id)).rejects.toThrow()
  })

  it('nobody deletes what they may not see; Delete all cancelled takes only the list’s own scope', async () => {
    const ana = await makeUser('ana@hooli.test')
    const bo = await makeUser('bo@hooli.test')
    const { meeting: anas } = await createMeeting(ana, input())
    await expect(deleteMeeting(bo, anas.id, fakeProvider, NOW)).rejects.toThrow()
    const { meeting: a1 } = await createMeeting(ana, input({ title: 'A off' }))
    const { meeting: b1 } = await createMeeting(bo, input({ title: 'B off' }))
    await cancelMeeting(ana, a1.id)
    await cancelMeeting(bo, b1.id)
    expect(await countCancelled(ana, { brands: ['hooli'] })).toBe(1)
    expect(await deleteCancelledMeetings(ana, { brands: ['hooli'] })).toBe(1)
    expect([await gone(a1.id), await gone(b1.id), await gone(anas.id)]).toEqual([true, false, false]) // Bo's stays, and Ana's live one
    const admin = { ...ana, isAdmin: true }
    expect(await deleteCancelledMeetings(admin, { brands: ['hooli'], organizerId: ana.id })).toBe(0) // filtered to Ana: none left
    expect(await deleteCancelledMeetings(admin, { brands: ['hooli'] })).toBe(1) // "Everyone"
  })
})
