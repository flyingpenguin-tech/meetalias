import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { sql } from '@/lib/db'
import { fakeProvider, ProviderAuthError } from '@/lib/provider'
import { cancelMeeting, createMeeting, getMeeting, listMeetings, resolveSlug, updateMeeting, usersNeedingAttention } from '@/lib/meetings'
import { syncAll } from '@/lib/sync'
import { syncCalendars } from '@/lib/calendar'
import { describeRepeat, nextOccurrence, occurrenceStart, parseRrule, seriesEnd, toRrule } from '@/lib/recurrence'
import { decodeMime, input, makeUser, reset } from './helpers'

beforeEach(reset)
afterAll(() => sql.end())

describe('recurrence helpers', () => {
  const first = new Date('2026-03-16T09:00:00Z') // Mon 10:00 Zagreb (CET)
  it('keeps the local time across DST', () => {
    expect(occurrenceStart(first, 'Europe/Zagreb', { freq: 'weekly', every: 1, count: null }, 2).toISOString()).toBe('2026-03-30T08:00:00.000Z') // 10:00 CEST
  })
  it('computes series end and next occurrence', () => {
    const end = new Date(first.getTime() + 30 * 60_000)
    expect(seriesEnd(first, end, 'Europe/Zagreb', { freq: 'weekly' as const, every: 2, count: 3 })!.toISOString()).toBe('2026-04-13T08:30:00.000Z')
    expect(seriesEnd(first, end, 'Europe/Zagreb', { freq: 'weekly' as const, every: 1, count: null })).toBeNull()
    const r = { freq: 'weekly' as const, every: 1 as const, count: 4 }
    expect(nextOccurrence(first, end, 'Europe/Zagreb', r, new Date('2026-03-24T12:00:00Z'))!.start.toISOString()).toBe('2026-03-30T08:00:00.000Z')
    expect(nextOccurrence(first, end, 'Europe/Zagreb', r, new Date('2026-03-16T09:10:00Z'))!.start).toEqual(first) // in progress
    expect(nextOccurrence(first, end, 'Europe/Zagreb', r, new Date('2026-04-07T00:00:00Z'))).toBeNull()
    expect(toRrule({ freq: 'weekly' as const, every: 2, count: 10 })).toBe('RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=10')
    const daily = { freq: 'daily' as const, every: 1 as const, count: 5 }
    expect(toRrule(daily)).toBe('RRULE:FREQ=DAILY;COUNT=5')
    expect(parseRrule(toRrule(daily))).toEqual(daily)
    expect(describeRepeat(daily)).toBe('Daily, 5 times')
    // 5 daily from Fri 9 Oct ends Tue 13 Oct; across the 25 Oct DST change the time stays 10:00 local
    expect(seriesEnd(new Date('2026-10-09T08:00:00Z'), new Date('2026-10-09T08:30:00Z'), 'Europe/Zagreb', daily)!.toISOString()).toBe('2026-10-13T08:30:00.000Z')
    expect(nextOccurrence(new Date('2026-10-24T08:00:00Z'), new Date('2026-10-24T08:30:00Z'), 'Europe/Zagreb', { ...daily, count: null }, new Date('2026-10-25T12:00:00Z'))!.start.toISOString()).toBe('2026-10-26T09:00:00.000Z')
  })
})

describe('recurring meetings', () => {
  it('creates a series in Google with one link, local-time .ics and a series description', async () => {
    const u = await makeUser('mira@hooli.test')
    const { meeting } = await createMeeting(u, input({ repeat: { freq: 'weekly' as const, every: 2, count: null } }))
    expect(meeting.recurrence).toBe('RRULE:FREQ=WEEKLY;INTERVAL=2')
    expect(fakeProvider.events.get(meeting.googleEventId)!.recurrence).toBe('RRULE:FREQ=WEEKLY;INTERVAL=2')
    expect((await resolveSlug(meeting.slug))?.meetUrl).toBe(meeting.meetUrl)

    const mail = decodeMime(fakeProvider.sent[0].mime)
    expect(mail.ics).toContain('DTSTART;TZID=Europe/Zagreb:20300304T100000')
    expect(mail.ics).toContain('RRULE:FREQ=WEEKLY;INTERVAL=2')
    expect(mail.html).toContain('Every 2 weeks, starting')
  })

  it('an open-ended series stays upcoming after its first occurrence; a finished one moves to past', async () => {
    const u = await makeUser('mira@hooli.test')
    const start = new Date('2026-01-05T09:00:00Z')
    await createMeeting(u, input({ title: 'Forever', start, repeat: { freq: 'weekly' as const, every: 1, count: null } }))
    await createMeeting(u, input({ title: 'Short', start, repeat: { freq: 'weekly' as const, every: 1, count: 3 } }))
    const now = new Date('2026-06-01T00:00:00Z')
    const upcoming = await listMeetings(u, 'upcoming', {}, now)
    expect(upcoming.map((m) => m.title)).toEqual(['Forever'])
    expect(upcoming[0].next!.start.getTime()).toBeGreaterThan(now.getTime())
    expect((await listMeetings(u, 'past', {}, now)).map((m) => m.title)).toEqual(['Short'])
  })

  it('edits and cancels the whole series', async () => {
    const u = await makeUser('mira@hooli.test')
    const { meeting } = await createMeeting(u, input({ repeat: { freq: 'weekly' as const, every: 1, count: 10 } }))
    const { meeting: m } = await updateMeeting(u, meeting.id, input({ repeat: { freq: 'weekly' as const, every: 2, count: 5 } }))
    expect(m).toMatchObject({ recurrence: 'RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=5', status: 'rescheduled' })
    expect(fakeProvider.events.get(m.googleEventId)!.recurrence).toBe('RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=5')
    await cancelMeeting(u, m.id)
    expect(fakeProvider.events.get(m.googleEventId)!.cancelled).toBe(true)
  })

  it('rejects a bad occurrence count', async () => {
    const u = await makeUser('mira@hooli.test')
    await expect(createMeeting(u, input({ repeat: { freq: 'weekly' as const, every: 1, count: 1 } }))).rejects.toMatchObject({ fields: { repeat: expect.any(String) } })
  })
})

describe('sync', () => {
  it('copies time and title changes made in Google Calendar, without sending email', async () => {
    const u = await makeUser('mira@hooli.test')
    const { meeting } = await createMeeting(u, input())
    fakeProvider.sent = []
    const ev = fakeProvider.events.get(meeting.googleEventId)!
    ev.start = new Date('2030-03-04T12:00:00Z')
    ev.end = new Date('2030-03-04T13:00:00Z')
    ev.title = 'Moved in Calendar'

    const r = await syncAll()
    expect(r).toMatchObject({ checked: 1, changed: 1, failed: [] })
    const m = await getMeeting(u, meeting.id)
    expect(m).toMatchObject({ title: 'Moved in Calendar', status: 'rescheduled', sequence: 1 })
    expect(m.startsAt.toISOString()).toBe('2030-03-04T12:00:00.000Z')
    expect(fakeProvider.sent).toHaveLength(0)

    expect((await syncAll()).changed).toBe(0) // nothing new
  })

  it('checks one-off meetings against the calendar listing instead of asking per meeting', async () => {
    const now = new Date('2030-03-01T00:00:00Z') // the meetings (4 March 2030) are inside the listed window
    const u = await makeUser('mira@hooli.test')
    const moved = (await createMeeting(u, input({ title: 'Moved' }))).meeting
    const kept = (await createMeeting(u, input({ title: 'Kept', start: new Date('2030-03-05T09:00:00Z') }))).meeting
    const deleted = (await createMeeting(u, input({ title: 'Deleted', start: new Date('2030-03-06T09:00:00Z') }))).meeting
    const series = (await createMeeting(u, input({ title: 'Series', start: new Date('2030-03-07T09:00:00Z'), repeat: { freq: 'weekly' as const, every: 1, count: 3 } }))).meeting
    const ev = fakeProvider.events.get(moved.googleEventId)!
    ev.start = new Date('2030-03-04T12:00:00Z')
    ev.end = new Date('2030-03-04T12:30:00Z')
    fakeProvider.events.delete(deleted.googleEventId)

    const { listed } = await syncCalendars(fakeProvider, now)
    const r = await syncAll(fakeProvider, now, listed)
    // asked: the moved one (a difference is always confirmed), the deleted one (missing from the listing) and the series
    // (listings hold occurrences, not the series); only the unchanged one came from the listing alone
    expect(r).toMatchObject({ checked: 4, changed: 2, failed: [], asked: 3 })
    expect((await getMeeting(u, moved.id)).startsAt.toISOString()).toBe('2030-03-04T12:00:00.000Z')
    expect((await getMeeting(u, kept.id)).status).toBe('scheduled')
    expect((await getMeeting(u, deleted.id)).status).toBe('cancelled')
    expect((await getMeeting(u, series.id)).status).toBe('scheduled')
  })

  it('keeps an edit made in the app after the calendar was listed', async () => {
    const now = new Date('2030-03-01T00:00:00Z')
    const u = await makeUser('mira@hooli.test')
    const m = (await createMeeting(u, input({ title: 'Edited' }))).meeting
    const { listed } = await syncCalendars(fakeProvider, now) // still has the old time
    await updateMeeting(u, m.id, input({ title: 'Edited', start: new Date('2030-03-04T15:00:00Z') }))
    expect((await syncAll(fakeProvider, now, listed)).changed).toBe(0)
    expect((await getMeeting(u, m.id)).startsAt.toISOString()).toBe('2030-03-04T15:00:00.000Z')
  })

  it('a passing provider failure is logged, not shown to the user as lost access', async () => {
    const u = await makeUser('mira@hooli.test')
    await createMeeting(u, input())
    fakeProvider.failNext = 'getEvent'
    expect((await syncAll()).failed).toEqual([u.id])
    const [row] = await sql`SELECT sync_error FROM users WHERE id = ${u.id}`
    expect(row.syncError).toBeNull()
  })

  it('skips removed people: their access is gone, so nothing is asked of Google', async () => {
    const { removeUser } = await import('@/lib/session')
    const u = await makeUser('mira@hooli.test')
    await createMeeting(u, input())
    await removeUser(u.id)
    expect(await syncAll()).toMatchObject({ checked: 0, failed: [] })
  })

  it('marks meetings deleted in Google as cancelled', async () => {
    const u = await makeUser('mira@hooli.test')
    const a = (await createMeeting(u, input({ title: 'A' }))).meeting
    const b = (await createMeeting(u, input({ title: 'B' }))).meeting
    fakeProvider.events.get(a.googleEventId)!.cancelled = true
    fakeProvider.events.delete(b.googleEventId)
    await syncAll()
    expect((await getMeeting(u, a.id)).status).toBe('cancelled')
    expect((await getMeeting(u, b.id)).status).toBe('cancelled')
    expect(await resolveSlug(a.slug)).toBeNull()
  })

  it('records revoked access per user, shows it to admins, and clears it once access works', async () => {
    const ana = await makeUser('ana@hooli.test')
    const bo = await makeUser('bo@hooli.test')
    await createMeeting(ana, input({ title: 'Ana 1' }))
    await createMeeting(ana, input({ title: 'Ana 2' }))
    const boMeeting = (await createMeeting(bo, input({ title: 'Bo' }))).meeting
    fakeProvider.events.get(boMeeting.googleEventId)!.title = 'Bo renamed'
    fakeProvider.revoked.add(ana.id)

    const r = await syncAll()
    expect(r.failed).toEqual([ana.id])
    expect((await getMeeting(bo, boMeeting.id)).title).toBe('Bo renamed') // others still sync

    const attention = await usersNeedingAttention()
    expect(attention).toEqual([expect.objectContaining({ email: 'ana@hooli.test', upcoming: 2, syncError: expect.stringContaining('Sign in again') })])
    const admin = await makeUser('admin@hooli.test')
    expect((await listMeetings(admin, 'upcoming', { organizerId: ana.id }))[0].organizerSyncError).toMatch(/revoked/)

    fakeProvider.revoked.clear()
    await syncAll()
    expect(await usersNeedingAttention()).toEqual([])
  })

  it('a revoked user’s own action records the error too', async () => {
    const u = await makeUser('mira@hooli.test')
    fakeProvider.revoked.add(u.id)
    await expect(createMeeting(u, input())).rejects.toBeInstanceOf(ProviderAuthError)
    expect((await usersNeedingAttention()).map((a) => a.email)).toEqual(['mira@hooli.test'])
  })

  it('ignores cancelled and finished meetings', async () => {
    const u = await makeUser('mira@hooli.test')
    await createMeeting(u, input({ start: new Date('2020-01-01T10:00:00Z') }))
    const { meeting } = await createMeeting(u, input())
    await cancelMeeting(u, meeting.id)
    expect((await syncAll()).checked).toBe(0)
  })
})
