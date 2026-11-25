import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { sql } from '@/lib/db'
import { fakeProvider } from '@/lib/provider'
import { cancelMeeting, countMeetings, createMeeting, getMeeting, listMeetings, listPastPage, NotFoundError, parseCursor, resolveSlug, updateMeeting, ValidationError } from '@/lib/meetings'
import { decodeMime, input, makeUser, reset } from './helpers'

beforeEach(reset)
afterAll(() => sql.end())

describe('createMeeting', () => {
  it('creates a Google event with Meet, saves it and emails a branded invite with .ics', async () => {
    const mira = await makeUser('mira@hooli.test')
    const { meeting, emailError } = await createMeeting(mira, input({ attendees: ['Client@Acme.com', 'mira@hooli.test', 'client@acme.com', 'b@acme.com'] }))

    expect(emailError).toBeNull()
    expect(meeting).toMatchObject({ title: 'Acme weekly', slug: expect.stringMatching(/^acme-weekly-[a-z2-9]{4}$/), status: 'scheduled', source: 'staff', brand: 'hooli' })
    expect(meeting.attendees).toEqual(['b@acme.com', 'client@acme.com']) // deduped, lowercased, organizer dropped
    expect(meeting.endsAt.toISOString()).toBe('2030-03-04T09:30:00.000Z')

    const ev = fakeProvider.events.get(meeting.googleEventId)!
    expect(ev).toMatchObject({ userId: mira.id, attendees: ['client@acme.com', 'b@acme.com'], cancelled: false })
    expect(meeting.meetUrl).toMatch(/^https:\/\/meet\.google\.com\//)

    expect(fakeProvider.sent).toHaveLength(1)
    const mail = decodeMime(fakeProvider.sent[0].mime)
    expect(fakeProvider.sent[0].userId).toBe(mira.id)
    expect(mail.header('From')).toBe('"mira" <mira@hooli.test>')
    expect(mail.header('To')).toBe('b@acme.com, client@acme.com')
    expect(mail.html).toContain(`https://meet.example.test/m/${meeting.slug}`)
    expect(mail.html).toContain('Mon, 4 Mar 2030, 10:00 – 10:30 (Europe/Zagreb)')
    expect(mail.ics).toContain('METHOD:REQUEST')
    expect(mail.ics).toContain(`UID:${meeting.icalUid}`)
    expect(mail.ics).toContain('DTSTART:20300304T090000Z')
    expect(mail.ics).toContain('ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:client@acme.com')
  })

  it('suggests a unique slug and rejects a taken custom slug', async () => {
    const u = await makeUser('mira@hooli.test')
    // F8: generated links end in a random suffix, so they can't be guessed
    const a = (await createMeeting(u, input())).meeting.slug
    const b = (await createMeeting(u, input())).meeting.slug
    expect([a, b]).toEqual([expect.stringMatching(/^acme-weekly-[a-z2-9]{4}$/), expect.stringMatching(/^acme-weekly-[a-z2-9]{4}$/)])
    expect(a).not.toBe(b)
    expect((await createMeeting(u, input({ title: 'Čaj & kava!' }))).meeting.slug).toEqual(expect.stringMatching(/^caj-kava-[a-z2-9]{4}$/))
    expect((await createMeeting(u, input({ slug: 'custom-link' }))).meeting.slug).toBe('custom-link')

    const before = fakeProvider.events.size
    await expect(createMeeting(u, input({ slug: 'custom-link' }))).rejects.toMatchObject({ fields: { slug: expect.stringContaining('taken') } })
    await expect(createMeeting(u, input({ slug: 'Bad Slug' }))).rejects.toBeInstanceOf(ValidationError)
    expect(fakeProvider.events.size).toBe(before) // nothing created in Google
  })

  it('validates input', async () => {
    const u = await makeUser('mira@hooli.test')
    await expect(createMeeting(u, input({ title: ' ', start: null, durationMin: 2, attendees: ['nope'] }))).rejects.toMatchObject({
      fields: { title: expect.any(String), start: expect.any(String), duration: expect.any(String), attendees: expect.stringContaining('nope') },
    })
  })

  it('saves nothing when Google fails', async () => {
    const u = await makeUser('mira@hooli.test')
    fakeProvider.failNext = 'createEvent'
    await expect(createMeeting(u, input())).rejects.toThrow()
    expect(await sql`SELECT * FROM meetings`).toHaveLength(0)
  })

  it('keeps the meeting and reports it when the invite email fails', async () => {
    const u = await makeUser('mira@hooli.test')
    fakeProvider.failNext = 'sendEmail'
    const r = await createMeeting(u, input())
    expect(r.emailError).toMatch(/saved.*could not be sent/)
    expect(await getMeeting(u, r.meeting.id)).toBeTruthy()
  })

  it('sends no email for a meeting without attendees', async () => {
    const u = await makeUser('mira@hooli.test')
    await createMeeting(u, input({ attendees: [] }))
    expect(fakeProvider.sent).toHaveLength(0)
  })
})

describe('updateMeeting / cancelMeeting', () => {
  it('reschedules: updates Google + DB, bumps sequence, emails kept guests the update, invites new ones, cancels removed ones', async () => {
    const u = await makeUser('mira@hooli.test')
    const { meeting } = await createMeeting(u, input({ attendees: ['a@acme.com', 'b@acme.com'] }))
    fakeProvider.sent = []

    const { meeting: m } = await updateMeeting(u, meeting.id, input({ start: new Date('2030-03-05T13:00:00Z'), durationMin: 60, attendees: ['a@acme.com', 'c@acme.com'] }))

    expect(m).toMatchObject({ status: 'rescheduled', sequence: 1, attendees: ['a@acme.com', 'c@acme.com'] })
    expect(fakeProvider.events.get(m.googleEventId)!.start.toISOString()).toBe('2030-03-05T13:00:00.000Z')
    const [update, invite, cancel] = fakeProvider.sent.map((s) => decodeMime(s.mime))
    expect(update.header('To')).toBe('a@acme.com')
    expect(invite.header('To')).toBe('c@acme.com')
    expect(invite.ics).toContain('METHOD:REQUEST')
    expect(update.ics).toContain('SEQUENCE:1')
    expect(update.header('Subject')).toMatch(/^=\?UTF-8\?B\?/) // non-ASCII dash → encoded
    expect(cancel.header('To')).toBe('b@acme.com')
    expect(cancel.ics).toContain('METHOD:CANCEL')
  })

  it('adding a guest invites only the new guest; the others hear nothing', async () => {
    const u = await makeUser('mira@hooli.test')
    const { meeting } = await createMeeting(u, input({ attendees: ['a@acme.com'] }))
    fakeProvider.sent = []
    await updateMeeting(u, meeting.id, input({ attendees: ['a@acme.com', 'b@acme.com'] }))
    expect(fakeProvider.sent.map((s) => decodeMime(s.mime).header('To'))).toEqual(['b@acme.com'])
    expect(decodeMime(fakeProvider.sent[0].mime).header('Subject')).toMatch(/Invitation|=\?UTF-8/)
  })

  it('editing only the title keeps the status scheduled', async () => {
    const u = await makeUser('mira@hooli.test')
    const { meeting } = await createMeeting(u, input())
    const { meeting: m } = await updateMeeting(u, meeting.id, input({ title: 'Renamed' }))
    expect(m).toMatchObject({ title: 'Renamed', status: 'scheduled', slug: meeting.slug })
  })

  it('cancels: Provider event removed, status cancelled, cancel email, slug no longer resolves', async () => {
    const u = await makeUser('mira@hooli.test')
    const { meeting } = await createMeeting(u, input())
    expect((await resolveSlug(meeting.slug))?.meetUrl).toBe(meeting.meetUrl)
    fakeProvider.sent = []

    const { meeting: m } = await cancelMeeting(u, meeting.id)
    expect(m.status).toBe('cancelled')
    expect(fakeProvider.events.get(m.googleEventId)!.cancelled).toBe(true)
    expect(decodeMime(fakeProvider.sent[0].mime).ics).toContain('STATUS:CANCELLED')
    expect(await resolveSlug(meeting.slug)).toBeNull()
    expect(await resolveSlug('does-not-exist')).toBeNull()
    await expect(updateMeeting(u, m.id, input())).rejects.toBeInstanceOf(ValidationError)
  })

  it('admin edits act on Google as the organizer', async () => {
    const u = await makeUser('mira@hooli.test')
    const admin = await makeUser('admin@hooli.test')
    const { meeting } = await createMeeting(u, input())
    fakeProvider.sent = []
    await cancelMeeting(admin, meeting.id)
    expect(fakeProvider.sent[0].userId).toBe(u.id)
  })
})

describe('visibility', () => {
  it('employees see only their own meetings; admins see all', async () => {
    const a = await makeUser('ana@hooli.test')
    const b = await makeUser('bo@hooli.test')
    const admin = await makeUser('admin@hooli.test')
    const ma = (await createMeeting(a, input({ title: 'A' }))).meeting
    const mb = (await createMeeting(b, input({ title: 'B' }))).meeting

    expect((await listMeetings(a, 'upcoming')).map((m) => m.title)).toEqual(['A'])
    expect((await listMeetings(admin, 'upcoming')).map((m) => m.title).sort()).toEqual(['A', 'B'])
    await expect(getMeeting(a, mb.id)).rejects.toBeInstanceOf(NotFoundError)
    await expect(cancelMeeting(a, mb.id)).rejects.toBeInstanceOf(NotFoundError)
    expect((await getMeeting(admin, ma.id)).title).toBe('A')
  })

  it('splits upcoming and past', async () => {
    const u = await makeUser('mira@hooli.test')
    await createMeeting(u, input({ title: 'Old', start: new Date('2020-01-01T10:00:00Z') }))
    await createMeeting(u, input({ title: 'New' }))
    expect((await listMeetings(u, 'upcoming')).map((m) => m.title)).toEqual(['New'])
    expect((await listMeetings(u, 'past')).map((m) => m.title)).toEqual(['Old'])
  })

  it('lists every meeting, past and upcoming, with no cap, newest past and soonest upcoming first', async () => {
    const u = await makeUser('mira@hooli.test')
    // more than the 500 the lists used to stop at
    const add = (title: string, start: string, n: number) => sql`
      INSERT INTO meetings (brand, organizer_id, title, starts_at, ends_at, timezone, google_event_id, ical_uid, meet_url, slug)
      SELECT 'hooli', ${u.id}, ${title}, ${start}::timestamptz - i * interval '1 day', ${start}::timestamptz - i * interval '1 day' + interval '30 minutes',
        'UTC', 'ev-' || ${title} || i, 'uid', 'https://meet', ${title} || '-' || i FROM generate_series(1, ${n}) i`
    const now = new Date('2026-01-01T00:00:00Z')
    await add('old', '2020-01-01T10:00:00Z', 500)
    await add('latest', '2025-06-02T10:00:00Z', 1)
    const past = await listMeetings(u, 'past', {}, now)
    expect(past).toHaveLength(501)
    expect(past[0].title).toBe('latest')
    await sql`DELETE FROM meetings`
    await add('far', '2040-01-01T10:00:00Z', 500)
    await add('soonest', '2030-01-02T10:00:00Z', 1)
    const upcoming = await listMeetings(u, 'upcoming', {}, now)
    expect(upcoming).toHaveLength(501)
    expect(upcoming[0].title).toBe('soonest')
  })

  it('pages past meetings newest first, each exactly once, even when two start at the same time', async () => {
    const u = await makeUser('mira@hooli.test')
    const now = new Date('2026-01-01T00:00:00Z')
    await sql`
      INSERT INTO meetings (brand, organizer_id, title, starts_at, ends_at, timezone, google_event_id, ical_uid, meet_url, slug)
      SELECT 'hooli', ${u.id}, 'm' || i, '2025-01-01T10:00:00Z'::timestamptz + (i / 2) * interval '1 day', '2025-01-01T10:30:00Z'::timestamptz + (i / 2) * interval '1 day',
        'UTC', 'ev' || i, 'uid', 'https://meet', 'm-' || i FROM generate_series(1, 5) i`
    const seen: string[] = []
    let before = null
    for (let pages = 0; pages < 10; pages++) {
      const p = await listPastPage(u, {}, before, 2, now)
      seen.push(...p.meetings.map((m) => m.title))
      if (!p.older) break
      before = parseCursor(p.older)
    }
    expect(seen).toEqual(['m5', 'm4', 'm3', 'm2', 'm1'])
    expect(await countMeetings(u, 'past', {}, now)).toBe(5)
    expect(await countMeetings(u, 'upcoming', {}, now)).toBe(0)
    for (const junk of ['', 'x', '2025-01-01_1', '2025-01-01T10:00:00.000Z_99999999999', "2025-01-01T10:00:00.000Z_1' OR 1=1"]) expect(parseCursor(junk)).toBeNull()
  })
})
