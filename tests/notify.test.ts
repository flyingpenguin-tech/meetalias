import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { sql } from '@/lib/db'
import { fakeProvider } from '@/lib/provider'
import { cancelBooking } from '@/lib/booking'
import { createMeeting, manageUrl } from '@/lib/meetings'
import { sendDigests, sendReminders } from '@/lib/notify'
import { saveHours, saveMeetingType, saveProfile } from '@/lib/settings'
import { bookSlot, decodeMime, input, makeUser, reset } from './helpers'

beforeEach(reset)
afterAll(() => sql.end())

const NOW = new Date('2030-03-01T00:00:00Z') // Friday
const MON_9 = new Date('2030-03-04T08:00:00Z') // Mon 09:00 Zagreb
const H = 3600_000

async function booked() {
  const u = await makeUser('mira@hooli.test', 'Europe/Zagreb')
  await saveHours(u.id, 'hooli', { 1: '09:00-12:00' })
  await saveMeetingType(u.id, 'hooli', null, { page: 'mira', name: 'Intro', slug: 'intro', durationMin: 30, bufferMin: 0, minNoticeMin: 0, horizonDays: 60, active: true })
  const { meeting } = await bookSlot('hooli', 'mira', 'intro', { start: MON_9, name: 'Jane', email: 'jane@acme.com', company: '', note: '', timezone: 'Europe/Zagreb' }, fakeProvider, NOW)
  fakeProvider.sent = []
  return { u, meeting }
}

describe('booker reminders', () => {
  it('emails the booker once, ~24h before, without a calendar card; a reschedule re-arms it', async () => {
    const { meeting } = await booked()
    expect(await sendReminders(fakeProvider, new Date(+MON_9 - 25 * H))).toBe(0) // too early
    expect(await sendReminders(fakeProvider, new Date(+MON_9 - 23 * H))).toBe(1)
    const mail = decodeMime(fakeProvider.sent[0].mime)
    expect(mail.header('To')).toBe('jane@acme.com')
    expect(mail.header('Subject')).toMatch(/^=\?UTF-8\?B\?/) // non-ASCII dash: encoded
    expect(Buffer.from(mail.header('Subject')!.slice(10, -2), 'base64').toString()).toMatch(/^Reminder: Intro with mira/)
    expect(mail.ics).toBe('')
    expect(mail.parts[0].body).toContain(manageUrl(meeting)!) // the plain-text part
    expect(await sendReminders(fakeProvider, new Date(+MON_9 - 22 * H))).toBe(0) // only once

    await sql`UPDATE meetings SET starts_at = starts_at + interval '1 hour', ends_at = ends_at + interval '1 hour' WHERE id = ${meeting.id}`
    expect(await sendReminders(fakeProvider, new Date(+MON_9 - 22 * H))).toBe(1)
  })

  it('skips cancelled bookings, staff meetings and bookings made less than a day ahead', async () => {
    const { u, meeting } = await booked()
    await createMeeting(u, input({ start: MON_9 }), fakeProvider)
    await sql`UPDATE meetings SET created_at = starts_at - interval '2 hours' WHERE id = ${meeting.id}`
    expect(await sendReminders(fakeProvider, new Date(+MON_9 - H))).toBe(0)
    await sql`UPDATE meetings SET created_at = ${NOW} WHERE id = ${meeting.id}`
    await cancelBooking(manageUrl(meeting)!.split('/b/')[1], '', fakeProvider, NOW)
    expect(await sendReminders(fakeProvider, new Date(+MON_9 - H))).toBe(0)
  })
})

describe('morning digest', () => {
  it('after 7:30 local, once a day, only for users who opted in, listing today and new bookings', async () => {
    const { u } = await booked() // Jane, Mon 09:00, booked "now" (created_at = real clock, so not "new" on 2030-03-04)
    await sql`UPDATE meetings SET created_at = ${new Date('2030-03-03T12:00:00Z')}`
    await createMeeting(u, input({ title: 'Ops sync', start: new Date('2030-03-04T13:00:00Z') }), fakeProvider)
    await createMeeting(u, input({ title: 'Tomorrow', start: new Date('2030-03-05T09:00:00Z') }), fakeProvider)
    fakeProvider.sent = []
    const morning = new Date('2030-03-04T06:45:00Z') // 07:45 Zagreb

    expect(await sendDigests(fakeProvider, morning)).toBe(0) // not opted in
    await saveProfile(u.id, { timezone: 'Europe/Zagreb', digest: true })
    expect(await sendDigests(fakeProvider, new Date('2030-03-04T06:00:00Z'))).toBe(0) // 07:00, too early
    expect(await sendDigests(fakeProvider, morning)).toBe(1)
    const mail = decodeMime(fakeProvider.sent[0].mime)
    expect(mail.header('To')).toBe('mira@hooli.test')
    expect(mail.header('Subject')).toBe('Today: 2 meetings')
    const text = mail.parts[0].body
    expect(text).toContain('Hooli')
    expect(text).toContain('Ops sync')
    expect(text).toContain('09:00–09:30  Intro: Jane')
    expect(text).not.toContain('Tomorrow')
    expect(text).toContain('Jane <jane@acme.com>')
    expect(await sendDigests(fakeProvider, new Date(+morning + H))).toBe(0) // once a day
  })

  it('comes at the time each user picked', async () => {
    const { u } = await booked()
    await saveProfile(u.id, { timezone: 'Europe/Zagreb', digest: true, digestAt: '06:15' })
    expect(await sendDigests(fakeProvider, new Date('2030-03-04T05:00:00Z'))).toBe(0) // 06:00 Zagreb
    expect(await sendDigests(fakeProvider, new Date('2030-03-04T05:20:00Z'))).toBe(1) // 06:20
    await expect(saveProfile(u.id, { timezone: 'Europe/Zagreb', digest: true, digestAt: '25:00' })).rejects.toMatchObject({ fields: { digestAt: expect.any(String) } })
  })

  it('sends nothing on an empty day', async () => {
    const u = await makeUser('mira@hooli.test')
    await saveProfile(u.id, { timezone: 'Europe/Zagreb', digest: true })
    expect(await sendDigests(fakeProvider, new Date('2030-03-04T06:45:00Z'))).toBe(0)
    expect(fakeProvider.sent).toEqual([])
  })
})
