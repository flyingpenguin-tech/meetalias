import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { sql } from '@/lib/db'
import { createMeeting, cancelMeeting, listMeetingsBetween } from '@/lib/meetings'
import { periodOf, todayIn, validDate } from '@/lib/period'
import { occurrencesBetween } from '@/lib/recurrence'
import { input, makeUser, reset } from './helpers'

beforeEach(reset)
afterAll(() => sql.end())

describe('Day / Week / Month periods', () => {
  it('weeks start on Monday, at midnight in the person’s timezone', () => {
    const p = periodOf('week', '2026-11-26', 'Europe/Zagreb') // a Thursday
    expect([p.from.toISOString(), p.to.toISOString(), p.prev, p.next]).toEqual(['2026-11-22T23:00:00.000Z', '2026-11-29T23:00:00.000Z', '2026-11-16', '2026-11-30'])
    expect(p.label).toBe('23 – 29 November 2026')
    expect(periodOf('week', '2026-11-23', 'Asia/Ho_Chi_Minh').from.toISOString()).toBe('2026-11-22T17:00:00.000Z') // a Monday stays itself
    expect(periodOf('week', '2026-12-30', 'UTC').label).toBe('28 Dec 2026 – 3 Jan 2027')
    expect(periodOf('week', '2026-12-02', 'UTC').label).toBe('30 Nov – 6 Dec 2026')
  })

  it('days and months step to their neighbours, across year ends and DST', () => {
    const d = periodOf('day', '2026-03-29', 'Europe/Zagreb') // the spring DST change: a 23-hour day
    expect([d.to.getTime() - d.from.getTime(), d.prev, d.next, d.label]).toEqual([23 * 36e5, '2026-03-28', '2026-03-30', 'Sunday 29 March 2026'])
    const m = periodOf('month', '2026-12-15', 'Europe/Zagreb')
    expect([m.from.toISOString(), m.to.toISOString(), m.prev, m.next, m.label]).toEqual(['2026-11-30T23:00:00.000Z', '2026-12-31T23:00:00.000Z', '2026-11-01', '2027-01-01', 'December 2026'])
  })

  it('takes only real dates from the URL, and knows today in the person’s timezone', () => {
    expect([validDate('2026-02-28'), validDate('2026-02-30'), validDate('2026-2-3'), validDate(undefined)]).toEqual(['2026-02-28', null, null, null])
    expect(todayIn('Asia/Ho_Chi_Minh', new Date('2026-11-23T18:00:00Z'))).toBe('2026-11-24')
  })
})

describe('meetings in a period', () => {
  const week = (date: string) => periodOf('week', date, 'Europe/Zagreb')

  it('shows every occurrence of a series in the period, and one-off meetings once', async () => {
    const u = await makeUser('ana@hooli.test')
    // Mondays 10:00 Zagreb from 2 Sep 2030, every week, no end
    await createMeeting(u, input({ title: 'Weekly', start: new Date('2030-09-02T08:00:00Z'), repeat: { freq: 'weekly', every: 1, count: null } }))
    await createMeeting(u, input({ title: 'One-off', start: new Date('2030-09-25T08:00:00Z') }))
    const month = periodOf('month', '2030-09-10', 'Europe/Zagreb')
    const list = await listMeetingsBetween(u, { brands: ['hooli'] }, month.from, month.to)
    expect(list.map((m) => `${m.title} ${m.next!.start.toISOString().slice(0, 10)}`)).toEqual([
      'Weekly 2030-09-02', 'Weekly 2030-09-09', 'Weekly 2030-09-16', 'Weekly 2030-09-23', 'One-off 2030-09-25', 'Weekly 2030-09-30',
    ])
    const w = week('2030-09-26')
    expect((await listMeetingsBetween(u, { brands: ['hooli'] }, w.from, w.to)).map((m) => m.title)).toEqual(['Weekly', 'One-off'])
    const before = week('2030-08-20')
    expect(await listMeetingsBetween(u, { brands: ['hooli'] }, before.from, before.to)).toEqual([])
  })

  it('a series with an end stops there; cancelled meetings still show, marked', async () => {
    const u = await makeUser('ana@hooli.test')
    await createMeeting(u, input({ title: 'Three times', start: new Date('2030-09-02T08:00:00Z'), repeat: { freq: 'weekly', every: 1, count: 3 } }))
    const { meeting } = await createMeeting(u, input({ title: 'Called off', start: new Date('2030-09-04T08:00:00Z') }))
    await cancelMeeting(u, meeting.id)
    const month = periodOf('month', '2030-09-01', 'Europe/Zagreb')
    const list = await listMeetingsBetween(u, { brands: ['hooli'] }, month.from, month.to)
    expect(list.map((m) => [m.title, m.status])).toEqual([['Three times', 'scheduled'], ['Called off', 'cancelled'], ['Three times', 'scheduled'], ['Three times', 'scheduled']])
  })

  it('occurrences keep their local time across DST and overlap the period edges', () => {
    const r = { freq: 'daily' as const, every: 1 as const, count: null }
    const occ = occurrencesBetween(new Date('2026-10-20T08:00:00Z'), new Date('2026-10-20T09:00:00Z'), 'Europe/Zagreb', r, new Date('2026-10-24T08:30:00Z'), new Date('2026-10-27T00:00:00Z'))
    // the 24th's started before the period and is still running, so it's in; after 25 Oct, 10:00 Zagreb is 09:00 UTC
    expect(occ.map((o) => o.start.toISOString())).toEqual(['2026-10-24T08:00:00.000Z', '2026-10-25T09:00:00.000Z', '2026-10-26T09:00:00.000Z'])
  })
})
