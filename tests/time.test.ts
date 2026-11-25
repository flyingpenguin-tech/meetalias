import { describe, expect, it } from 'vitest'
import { utcToZonedInput, zonedToUtc } from '@/lib/time'
import { buildIcs } from '@/lib/invite'

describe('zonedToUtc', () => {
  it('converts wall-clock time in a timezone, across DST', () => {
    expect(zonedToUtc('2026-01-15T10:00', 'Europe/Zagreb')!.toISOString()).toBe('2026-01-15T09:00:00.000Z') // CET
    expect(zonedToUtc('2026-07-15T10:00', 'Europe/Zagreb')!.toISOString()).toBe('2026-07-15T08:00:00.000Z') // CEST
    expect(zonedToUtc('2026-03-29T03:30', 'Europe/Zagreb')!.toISOString()).toBe('2026-03-29T01:30:00.000Z') // just after spring-forward
    expect(zonedToUtc('2026-11-01T09:00', 'America/New_York')!.toISOString()).toBe('2026-11-01T14:00:00.000Z')
  })
  it('round-trips with utcToZonedInput', () => {
    const d = new Date('2026-07-15T08:00:00Z')
    expect(utcToZonedInput(d, 'Europe/Zagreb')).toBe('2026-07-15T10:00')
    expect(zonedToUtc(utcToZonedInput(d, 'Asia/Kolkata'), 'Asia/Kolkata')!.toISOString()).toBe(d.toISOString())
  })
  it('rejects bad input', () => {
    expect(zonedToUtc('tomorrow', 'Europe/Zagreb')).toBeNull()
    expect(zonedToUtc('2026-01-15T10:00', 'Mars/Base')).toBeNull()
  })
})

describe('buildIcs', () => {
  it('escapes text and folds long lines at 75 octets', () => {
    const ics = buildIcs(
      { icalUid: 'u@google.com', sequence: 0, title: 'A, B; C\\D', description: 'x'.repeat(200), startsAt: new Date(0), endsAt: new Date(60_000), timezone: 'UTC', vanityUrl: 'https://m/x' },
      { email: 'o@x.tech', name: 'O' }, ['a@b.com'], 'invite',
    )
    expect(ics).toContain('SUMMARY:A\\, B\\; C\\\\D')
    for (const line of ics.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75)
  })
})

describe('VTIMEZONE', () => {
  const series = (timezone: string) => buildIcs(
    { icalUid: 'u@x', sequence: 0, title: 'T', description: '', startsAt: new Date('2030-03-04T09:00:00Z'), endsAt: new Date('2030-03-04T09:30:00Z'), timezone, vanityUrl: 'https://m/x', recurrence: 'RRULE:FREQ=WEEKLY' },
    { email: 'o@x.tech', name: 'O' }, ['a@b.com'], 'invite',
  )

  it('Europe/Zagreb: summer time from the last Sunday of March 02:00, back on the last Sunday of October 03:00', () => {
    const ics = series('Europe/Zagreb')
    expect(ics).toContain([
      'BEGIN:VTIMEZONE', 'TZID:Europe/Zagreb',
      'BEGIN:DAYLIGHT', 'DTSTART:19700329T020000', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT',
      'BEGIN:STANDARD', 'DTSTART:19701025T030000', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD',
      'END:VTIMEZONE', 'BEGIN:VEVENT',
    ].join('\r\n'))
    expect(ics).toContain('DTSTART;TZID=Europe/Zagreb:20300304T100000')
  })

  it('southern hemisphere and zones without daylight saving', () => {
    const syd = series('Australia/Sydney')
    expect(syd).toContain('BEGIN:STANDARD\r\nDTSTART:19700405T030000\r\nTZOFFSETFROM:+1100\r\nTZOFFSETTO:+1000\r\nRRULE:FREQ=YEARLY;BYMONTH=4;BYDAY=1SU')
    expect(syd).toContain('BEGIN:DAYLIGHT\r\nDTSTART:19701004T020000\r\nTZOFFSETFROM:+1000\r\nTZOFFSETTO:+1100\r\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=1SU')
    expect(series('Asia/Kolkata')).toContain('BEGIN:STANDARD\r\nDTSTART:19700101T000000\r\nTZOFFSETFROM:+0530\r\nTZOFFSETTO:+0530\r\nEND:STANDARD')
    expect(series('America/New_York')).toContain('TZOFFSETFROM:-0500\r\nTZOFFSETTO:-0400\r\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU')
  })
})
