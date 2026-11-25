import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { sql } from '@/lib/db'
import { fakeProvider } from '@/lib/provider'
import { cancelBooking, rescheduleBooking } from '@/lib/booking'
import { cancelMeeting, createMeeting, manageUrl, updateMeeting } from '@/lib/meetings'
import { sendDigests, sendReminders } from '@/lib/notify'
import { saveHours, saveMeetingType } from '@/lib/settings'
import { bookSlot, decodeMime, input, makeUser, reset } from './helpers'

// A provider that sends its own invites (Microsoft's Exchange): the app only adds a branded note.
beforeEach(async () => {
  await reset()
  fakeProvider.sendsInvites = true
})
afterAll(() => sql.end())

const NOW = new Date('2030-03-01T00:00:00Z')
const MON_9 = new Date('2030-03-04T08:00:00Z') // Mon 09:00 Zagreb
const H = 3600_000
const attendeeMail = () => fakeProvider.sent.map((s) => decodeMime(s.mime)).filter((m) => m.header('To') !== 'mira@hooli.test')

describe('provider sends its own invites', () => {
  it('create and a guest added later: a branded note without .ics; edit and cancel: no branded email', async () => {
    const u = await makeUser('mira@hooli.test')
    const { meeting, emailError } = await createMeeting(u, input(), fakeProvider)
    expect(emailError).toBeNull()
    const [note] = attendeeMail()
    expect(note.ics).toBe('')
    expect(fakeProvider.sent[0].mime).not.toContain('invite.ics')
    expect(note.html).toContain(`/m/${meeting.slug}`)
    expect(note.html).toContain('Agenda: roadmap')

    fakeProvider.sent = []
    await updateMeeting(u, meeting.id, input({ start: new Date('2030-03-05T09:00:00Z'), attendees: ['b@acme.com'] }), fakeProvider)
    // a guest added later gets the same branded note as on create; the provider tells everyone else
    expect(fakeProvider.sent.map((s) => decodeMime(s.mime).header('To'))).toEqual(['b@acme.com'])
    fakeProvider.sent = []
    await cancelMeeting(u, meeting.id, fakeProvider)
    expect(fakeProvider.sent).toEqual([])
  })

  it('booking: note with the manage link; client reschedule and cancel email only the organizer; reminders and digest still go out', async () => {
    const u = await makeUser('mira@hooli.test', 'Europe/Zagreb')
    await sql`UPDATE users SET digest = true WHERE id = ${u.id}`
    await saveHours(u.id, 'hooli', { 1: '09:00-12:00', 2: '09:00-12:00' })
    await saveMeetingType(u.id, 'hooli', null, { page: 'mira', name: 'Intro', slug: 'intro', durationMin: 30, bufferMin: 0, minNoticeMin: 0, horizonDays: 60, active: true })
    const { meeting } = await bookSlot('hooli', 'mira', 'intro', { start: MON_9, name: 'Jane', email: 'jane@acme.com', company: '', note: '', timezone: 'Europe/Zagreb' }, fakeProvider, NOW)
    const [note] = attendeeMail()
    expect(note.header('To')).toBe('jane@acme.com')
    expect(note.ics).toBe('')
    expect(note.parts[0].body).toContain(manageUrl(meeting)!)

    fakeProvider.sent = []
    await sql`UPDATE meetings SET created_at = ${NOW}`
    expect(await sendReminders(fakeProvider, new Date(+MON_9 - 23 * H))).toBe(1)
    expect(attendeeMail()).toHaveLength(1)
    expect(await sendDigests(fakeProvider, new Date('2030-03-04T07:00:00Z'))).toBe(1)

    fakeProvider.sent = []
    const token = manageUrl(meeting)!.split('/b/')[1]
    await rescheduleBooking(token, new Date('2030-03-05T08:00:00Z'), fakeProvider, NOW)
    await cancelBooking(token, '', fakeProvider, NOW)
    expect(attendeeMail()).toEqual([])
    expect(fakeProvider.sent).toHaveLength(2) // the organizer's "rescheduled/cancelled by client" notes
  })
})
