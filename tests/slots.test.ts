import { describe, expect, it } from 'vitest'
import { computeSlots, parseRanges, type SlotParams } from '@/lib/slots'

const iso = (d: Date[]) => d.map((x) => x.toISOString())
const base = (over: Partial<SlotParams> = {}): SlotParams => ({
  hours: [{ weekday: 1, startMin: 9 * 60, endMin: 11 * 60 }], // Mondays 09–11
  timezone: 'Europe/Zagreb',
  durationMin: 30,
  bufferMin: 0,
  minNoticeMin: 0,
  horizonDays: 60,
  busy: [],
  now: new Date('2026-01-01T00:00:00Z'),
  from: new Date('2026-01-12T00:00:00Z'), // Mon 12 Jan
  to: new Date('2026-01-13T00:00:00Z'),
  ...over,
})

describe('computeSlots', () => {
  it('fills the weekly hours in the organizer timezone', () => {
    expect(iso(computeSlots(base()))).toEqual([
      '2026-01-12T08:00:00.000Z', '2026-01-12T08:30:00.000Z', '2026-01-12T09:00:00.000Z', '2026-01-12T09:30:00.000Z',
    ])
  })

  it('handles several ranges per day and longer meetings at 30 min steps', () => {
    const hours = [{ weekday: 1, startMin: 9 * 60, endMin: 10 * 60 }, { weekday: 1, startMin: 14 * 60, endMin: 15 * 60 + 30 }]
    expect(iso(computeSlots(base({ hours, durationMin: 60 })))).toEqual([
      '2026-01-12T08:00:00.000Z', '2026-01-12T13:00:00.000Z', '2026-01-12T13:30:00.000Z',
    ])
  })

  it('removes busy times, with buffers on both sides, including busy blocks crossing a range edge', () => {
    const busy = [{ start: new Date('2026-01-12T07:30:00Z'), end: new Date('2026-01-12T08:15:00Z') }] // 08:30–09:15 local
    expect(iso(computeSlots(base({ busy })))).toEqual(['2026-01-12T08:30:00.000Z', '2026-01-12T09:00:00.000Z', '2026-01-12T09:30:00.000Z'])
    expect(iso(computeSlots(base({ busy, bufferMin: 20 })))).toEqual(['2026-01-12T09:00:00.000Z', '2026-01-12T09:30:00.000Z'])
  })

  it('respects minimum notice and the booking horizon', () => {
    expect(iso(computeSlots(base({ now: new Date('2026-01-12T07:50:00Z'), minNoticeMin: 60 })))).toEqual(['2026-01-12T09:00:00.000Z', '2026-01-12T09:30:00.000Z'])
    expect(computeSlots(base({ now: new Date('2026-01-01T00:00:00Z'), horizonDays: 7 }))).toEqual([])
  })

  it('keeps local hours across DST (Zagreb springs forward on 29 Mar 2026)', () => {
    const p = base({ now: new Date('2026-03-20T00:00:00Z'), from: new Date('2026-03-23T00:00:00Z'), to: new Date('2026-04-07T00:00:00Z'), durationMin: 120 })
    expect(iso(computeSlots(p))).toEqual(['2026-03-23T08:00:00.000Z', '2026-03-30T07:00:00.000Z', '2026-04-06T07:00:00.000Z'])
  })

  it('works for an organizer far from UTC; the client timezone only changes display', () => {
    const p = base({ timezone: 'America/Los_Angeles', from: new Date('2026-01-12T00:00:00Z'), to: new Date('2026-01-14T00:00:00Z'), durationMin: 120 })
    expect(iso(computeSlots(p))).toEqual(['2026-01-12T17:00:00.000Z'])
  })

  it('a range ending at midnight', () => {
    const p = base({ hours: [{ weekday: 1, startMin: 23 * 60, endMin: 1440 }], from: new Date('2026-01-11T00:00:00Z'), to: new Date('2026-01-14T00:00:00Z'), durationMin: 60 })
    expect(iso(computeSlots(p))).toEqual(['2026-01-12T22:00:00.000Z'])
  })
})

describe('parseRanges', () => {
  it('parses and validates', () => {
    expect(parseRanges('09:00-12:00, 13:30-17:00')).toEqual([{ startMin: 540, endMin: 720 }, { startMin: 810, endMin: 1020 }])
    expect(parseRanges(' ')).toEqual([])
    expect(() => parseRanges('9-5')).toThrow()
    expect(() => parseRanges('17:00-09:00')).toThrow()
  })
})
