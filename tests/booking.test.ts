import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { sql } from '@/lib/db'
import { fakeProvider, type Provider } from '@/lib/provider'
import { allow } from '@/lib/ratelimit'
import { ALREADY_SENT, PUBLIC_ACTIONS_PER_HOUR, UNAVAILABLE, availableSlots, bookingByToken, confirmBooking, discardHold, findHost, HOLD_GONE, holdByToken, listHolds, requestBooking, cancelBooking, lockedReason, rescheduleBooking, SlotTakenError, type BookingInput } from '@/lib/booking'
import { addContact, createClient, getClient, listClients, unconfirmedBookers } from '@/lib/clients'
import { getMeeting, manageUrl, ValidationError } from '@/lib/meetings'
import { deleteMeetingType, getSettings, saveHours, saveMeetingType, savePage, saveProfile } from '@/lib/settings'
import { bookSlot, decodeMime, makeUser, reset } from './helpers'

beforeEach(reset)
afterAll(() => sql.end())

const NOW = new Date('2030-03-01T00:00:00Z') // Friday
const MON_9 = new Date('2030-03-04T08:00:00Z') // Mon 09:00 Zagreb
const at = (iso: string) => new Date(iso)

async function host(over: Partial<Parameters<typeof saveMeetingType>[3]> = {}) {
  const u = await makeUser('mira@hooli.test', 'Europe/Zagreb')
  await saveHours(u.id, 'hooli', { 1: '09:00-12:00', 2: '09:00-12:00' })
  await saveMeetingType(u.id, 'hooli', null, { page: 'mira', name: '30 min intro', slug: '30min', durationMin: 30, bufferMin: 0, minNoticeMin: 240, horizonDays: 60, active: true, ...over })
  return u
}

const booker = (over: Partial<BookingInput> = {}): BookingInput => ({
  start: MON_9, name: 'Jane Doe', email: 'Jane@Acme.com', company: 'Acme', note: 'Talk roadmap', timezone: 'America/New_York', ...over,
})
const tokenOf = (m: Parameters<typeof manageUrl>[0]) => manageUrl(m)!.split('/b/')[1]

describe('availableSlots', () => {
  it('lists free times from weekly hours minus Google busy times', async () => {
    const u = await host()
    fakeProvider.busy.set(u.id, [{ start: at('2030-03-04T08:30:00Z'), end: at('2030-03-04T09:30:00Z') }])
    const slots = await availableSlots('hooli', 'mira', '30min', at('2030-03-04T00:00:00Z'), at('2030-03-05T00:00:00Z'), {}, fakeProvider, NOW)
    expect(slots.map((s) => s.toISOString())).toEqual([
      '2030-03-04T08:00:00.000Z', '2030-03-04T09:30:00.000Z', '2030-03-04T10:00:00.000Z', '2030-03-04T10:30:00.000Z',
    ])
  })

  it('404s unknown hosts and inactive types; caps the range', async () => {
    const u = await host()
    await expect(availableSlots('hooli', 'nobody', '30min', NOW, at('2030-03-05T00:00:00Z'), {}, fakeProvider, NOW)).rejects.toThrow()
    const [t] = await sql`SELECT id FROM meeting_types`
    await saveMeetingType(u.id, 'hooli', t.id, { page: 'mira', name: '30 min intro', slug: '30min', durationMin: 30, bufferMin: 0, minNoticeMin: 0, horizonDays: 60, active: false })
    await expect(availableSlots('hooli', 'mira', '30min', NOW, at('2030-03-05T00:00:00Z'), {}, fakeProvider, NOW)).rejects.toThrow()
  })
})

describe('bookSlot', () => {
  it('books: Provider event, booking meeting, new client, branded invite with reschedule link, organizer notice', async () => {
    const u = await host()
    const { meeting, emailError } = await bookSlot('hooli', 'mira', '30min', booker(), fakeProvider, NOW)
    expect(emailError).toBeNull()
    expect(meeting).toMatchObject({
      source: 'booking', title: '30 min intro: Jane Doe', attendees: ['jane@acme.com'], bookerName: 'Jane Doe',
      bookerTimezone: 'America/New_York', clientName: 'Acme', slug: expect.stringMatching(/^jane-doe-30-min-intro-[a-z2-9]{4}$/), status: 'scheduled',
    })
    expect(meeting.endsAt.toISOString()).toBe('2030-03-04T08:30:00.000Z')
    expect(fakeProvider.events.get(meeting.googleEventId)).toMatchObject({ userId: u.id, attendees: ['jane@acme.com'] })
    expect((await listClients('hooli'))[0].contacts).toEqual([expect.objectContaining({ email: 'jane@acme.com', name: 'Jane Doe' })])

    const [invite, notice] = fakeProvider.sent.map((s) => decodeMime(s.mime))
    expect(invite.header('To')).toBe('jane@acme.com')
    expect(invite.html).toContain('Mon, 4 Mar 2030, 03:00 – 03:30 (America/New_York)') // booker's timezone
    expect(invite.html).toMatch(/\/b\/[\w-]+\.[\w-]+/)
    // booker mail carries none of the booker's own text (F4): fixed title, no note
    const subject = Buffer.from(invite.header('Subject')!.slice(10, -2), 'base64').toString('utf8') // =?UTF-8?B?…?=
    expect(subject).toMatch(/^Invitation: 30 min intro with mira/)
    expect(subject).not.toContain('Jane')
    for (const part of [invite.html, invite.ics, ...invite.parts.map((p) => p.body)]) {
      expect(part).not.toContain('Jane Doe')
      expect(part).not.toContain('Talk roadmap')
    }
    expect(notice.header('To')).toBe('mira@hooli.test')
    expect(notice.header('Subject')).toBe('New booking: 30 min intro: Jane Doe')
    expect(notice.parts[0].body).toContain('Talk roadmap') // the organizer still sees the note
  })

  it('rejects times that are not free slots, and a second booking of the same time', async () => {
    await host()
    await expect(bookSlot('hooli', 'mira', '30min', booker({ start: at('2030-03-04T05:00:00Z') }), fakeProvider, NOW)).rejects.toBeInstanceOf(SlotTakenError)
    await expect(bookSlot('hooli', 'mira', '30min', booker({ start: at('2030-03-04T08:10:00Z') }), fakeProvider, NOW)).rejects.toBeInstanceOf(SlotTakenError)
    await bookSlot('hooli', 'mira', '30min', booker(), fakeProvider, NOW)
    await expect(bookSlot('hooli', 'mira', '30min', booker({ email: 'other@x.com' }), fakeProvider, NOW)).rejects.toBeInstanceOf(SlotTakenError)
  })

  it('validates booker details', async () => {
    await host()
    await expect(bookSlot('hooli', 'mira', '30min', booker({ name: ' ', email: 'nope' }), fakeProvider, NOW)).rejects.toMatchObject({
      fields: { name: expect.any(String), email: expect.any(String) },
    })
  })

  it('the database guard stops parallel bookings even when Google says both are free', async () => {
    await host()
    // Google lagging behind: FreeBusy never sees the first booking
    const blind: Provider = Object.assign(Object.create(fakeProvider), { freeBusy: async () => [] })
    const results = await Promise.allSettled([
      bookSlot('hooli', 'mira', '30min', booker({ email: 'a@x.com' }), blind, NOW),
      bookSlot('hooli', 'mira', '30min', booker({ email: 'b@x.com' }), blind, NOW),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: expect.any(SlotTakenError) })
    expect(await sql`SELECT id FROM meetings`).toHaveLength(1)
  })

  it('when Google fails on confirm, drops the meeting and keeps the hold so the link works again', async () => {
    await host()
    const { holdId } = await requestBooking('hooli', 'mira', '30min', booker(), fakeProvider, NOW)
    fakeProvider.failNext = 'createEvent'
    await expect(confirmBooking(holdId, fakeProvider, NOW)).rejects.toThrow('fake createEvent failure')
    expect(await sql`SELECT id FROM meetings`).toHaveLength(0)
    expect((await confirmBooking(holdId, fakeProvider, NOW)).meeting.status).toBe('scheduled')
  })
})

describe('email confirmation', () => {
  const linkIn = (mime: string) => /\/c\/([\w-]+\.[\w-]+)/.exec(decodeMime(mime).parts[0].body)![1]

  it('a request only holds the time and emails a link; the booking happens on confirm, once', async () => {
    const u = await host()
    const { holdId } = await requestBooking('hooli', 'mira', '30min', booker(), fakeProvider, NOW)
    expect(await sql`SELECT id FROM meetings`).toHaveLength(0)
    expect(fakeProvider.events.size).toBe(0)
    const [mail] = fakeProvider.sent.map((s) => decodeMime(s.mime))
    expect(fakeProvider.sent).toHaveLength(1)
    expect(mail.header('To')).toBe('jane@acme.com')
    expect(mail.parts[0].body).toContain('03:00') // booker's timezone
    expect(mail.parts[0].body).not.toContain('Jane') // no booker text from the host's Gmail
    expect(mail.parts[0].body).not.toContain('roadmap')
    const token = linkIn(fakeProvider.sent[0].mime)
    expect((await holdByToken(token))?.id).toBe(holdId)
    expect(await holdByToken(token.replace(/.$/, (c) => (c === 'a' ? 'b' : 'a')))).toBeNull()

    // hidden from everyone else while held
    const day = [at('2030-03-04T00:00:00Z'), at('2030-03-05T00:00:00Z')] as const
    expect((await availableSlots('hooli', 'mira', '30min', ...day, {}, fakeProvider, NOW)).map((s) => s.toISOString())).not.toContain(MON_9.toISOString())
    await expect(requestBooking('hooli', 'mira', '30min', booker({ email: 'other@x.com' }), fakeProvider, NOW)).rejects.toBeInstanceOf(SlotTakenError)
    expect(await listHolds(['hooli'], u.id, NOW)).toHaveLength(1)

    const { meeting } = await confirmBooking(holdId, fakeProvider, NOW)
    expect(meeting).toMatchObject({ status: 'scheduled', bookerEmail: 'jane@acme.com', clientName: 'Acme', description: 'Talk roadmap' })
    await expect(confirmBooking(holdId, fakeProvider, NOW)).rejects.toMatchObject({ fields: { form: HOLD_GONE } })
    expect(await sql`SELECT id FROM meetings`).toHaveLength(1)
    expect(await listHolds(['hooli'], u.id, NOW)).toHaveLength(0)
  })

  it('one pending link per address; holds count toward the per-booker limit', async () => {
    await host()
    await requestBooking('hooli', 'mira', '30min', booker(), fakeProvider, NOW)
    await expect(requestBooking('hooli', 'mira', '30min', booker({ start: at('2030-03-04T09:00:00Z') }), fakeProvider, NOW))
      .rejects.toMatchObject({ fields: { form: ALREADY_SENT } })
  })

  it('the hourly budget is per host and only valid requests spend it', async () => {
    const u = await host()
    const other = await makeUser('ana@hooli.test', 'Europe/Zagreb')
    await saveHours(other.id, 'hooli', { 1: '09:00-12:00' })
    await saveMeetingType(other.id, 'hooli', null, { page: 'ana', name: 'Intro', slug: 'intro', durationMin: 30, bufferMin: 0, minNoticeMin: 240, horizonDays: 60, active: true })
    // junk: bad email, a time that isn't offered
    for (let i = 0; i < PUBLIC_ACTIONS_PER_HOUR; i++) {
      await expect(requestBooking('hooli', 'mira', '30min', booker({ email: 'nope' }), fakeProvider, NOW)).rejects.toBeInstanceOf(ValidationError)
      await expect(requestBooking('hooli', 'mira', '30min', booker({ email: `j${i}@x.com`, start: at('2030-03-04T03:00:00Z') }), fakeProvider, NOW)).rejects.toBeInstanceOf(SlotTakenError)
    }
    await requestBooking('hooli', 'mira', '30min', booker(), fakeProvider, NOW)
    // spend the rest of mira's budget; ana is unaffected
    for (let i = 1; i < PUBLIC_ACTIONS_PER_HOUR; i++) allow(`public-actions:${u.id}`, PUBLIC_ACTIONS_PER_HOUR, 3600_000, NOW.getTime())
    await expect(requestBooking('hooli', 'mira', '30min', booker({ email: 'b@y.com', start: at('2030-03-04T09:00:00Z') }), fakeProvider, NOW))
      .rejects.toMatchObject({ fields: { form: UNAVAILABLE } })
    await requestBooking('hooli', 'ana', 'intro', booker({ email: 'b@y.com' }), fakeProvider, NOW)
  })

  it('a late click still books if the time is free, but not once someone else holds it', async () => {
    await host()
    const later = new Date(NOW.getTime() + 31 * 60_000)
    const a = await requestBooking('hooli', 'mira', '30min', booker(), fakeProvider, NOW)
    // an expired hold stays in the host's list for a day, so they can still confirm it
    expect(await listHolds(['hooli'], null, later)).toHaveLength(1)
    expect(await listHolds(['hooli'], null, new Date(NOW.getTime() + 25 * 3600_000))).toHaveLength(0)
    expect((await confirmBooking(a.holdId, fakeProvider, later)).meeting.status).toBe('scheduled')

    const b = await requestBooking('hooli', 'mira', '30min', booker({ email: 'b@x.com', start: at('2030-03-04T09:00:00Z') }), fakeProvider, NOW)
    await requestBooking('hooli', 'mira', '30min', booker({ email: 'c@y.com', start: at('2030-03-04T09:00:00Z') }), fakeProvider, later) // takes the expired time
    await expect(confirmBooking(b.holdId, fakeProvider, later)).rejects.toMatchObject({ fields: { form: HOLD_GONE } })
  })

  it('the host can discard a hold (only their own) or confirm it for the booker', async () => {
    const u = await host()
    const other = await makeUser('ana@hooli.test')
    const { holdId } = await requestBooking('hooli', 'mira', '30min', booker(), fakeProvider, NOW)
    await discardHold({ id: other.id, isAdmin: false }, holdId)
    expect(await listHolds(['hooli'], u.id, NOW)).toHaveLength(1)
    await discardHold({ id: u.id, isAdmin: false }, holdId)
    expect(await listHolds(['hooli'], u.id, NOW)).toHaveLength(0)
    expect(await availableSlots('hooli', 'mira', '30min', MON_9, at('2030-03-04T08:30:00Z'), {}, fakeProvider, NOW)).toHaveLength(1)

    const again = await requestBooking('hooli', 'mira', '30min', booker({ email: 'x@z.com' }), fakeProvider, NOW)
    const { meeting } = await confirmBooking(again.holdId, fakeProvider, NOW, { byHost: true })
    expect(meeting.attendees).toEqual(['x@z.com'])
  })
})

describe('client matching', () => {
  const book = (over: Partial<BookingInput>, day: number) =>
    bookSlot('hooli', 'mira', '30min', booker({ start: at(`2030-03-${String(day).padStart(2, '0')}T08:00:00Z`), ...over }), fakeProvider, NOW)

  it('by contact email, then company domain, then company name; free mail and name clashes make new clients', async () => {
    await host()
    const acme = await createClient('hooli', 'Acme')
    await addContact('hooli', acme.id, { name: 'Wile', email: 'wile@acme.com' })

    expect((await book({ email: 'wile@acme.com', company: 'Whatever' }, 4)).meeting.clientId).toBe(acme.id) // known contact
    expect((await book({ email: 'road@acme.com', company: '' }, 5)).meeting.clientId).toBe(acme.id) // same domain
    expect((await book({ email: 'boss@gmail.com', company: 'acme' }, 11)).meeting.clientId).toBe(acme.id) // company name
    // F1: matched by domain/name only → linked, but not a contact (never prefilled into new meetings)
    expect((await getClient('hooli', acme.id)).contacts.map((c) => c.email)).toEqual(['wile@acme.com'])
    expect((await listClients('hooli')).find((c) => c.id === acme.id)!.contacts.map((c) => c.email)).toEqual(['wile@acme.com'])
    expect((await unconfirmedBookers('hooli', acme.id)).map((b) => b.email)).toEqual(['boss@gmail.com', 'road@acme.com'])

    // staff confirm one; from then on they're a contact and no longer unconfirmed
    await addContact('hooli', acme.id, { name: 'Road', email: 'road@acme.com' })
    expect((await unconfirmedBookers('hooli', acme.id)).map((b) => b.email)).toEqual(['boss@gmail.com'])

    const a = (await book({ email: 'jane@gmail.com', name: 'Jane Doe', company: '' }, 12)).meeting
    const b = (await book({ email: 'jane.doe@gmail.com', name: 'Jane Doe', company: '' }, 18)).meeting
    expect(a.clientName).toBe('Jane Doe')
    expect(b.clientName).toBe('Jane Doe (jane.doe@gmail.com)') // free mail: no domain match, same name kept apart
  })
})

describe('self-service by token', () => {
  it('reschedules into a new slot (overlapping its own old time is fine) and notifies both sides', async () => {
    await host({ durationMin: 60, slug: '60min', name: '1 hour' })
    const { meeting } = await bookSlot('hooli', 'mira', '60min', booker(), fakeProvider, NOW)
    fakeProvider.sent = []
    const token = tokenOf(meeting)

    const slots = await availableSlots('hooli', 'mira', '60min', at('2030-03-04T00:00:00Z'), at('2030-03-05T00:00:00Z'), { token }, fakeProvider, NOW)
    expect(slots.map((s) => s.toISOString())).toContain('2030-03-04T08:30:00.000Z') // own booking not counted as busy

    const { meeting: m } = await rescheduleBooking(token, at('2030-03-04T08:30:00Z'), fakeProvider, NOW)
    expect(m).toMatchObject({ status: 'rescheduled', sequence: 1 })
    expect(m.startsAt.toISOString()).toBe('2030-03-04T08:30:00.000Z')
    expect(fakeProvider.events.get(m.googleEventId)!.start.toISOString()).toBe('2030-03-04T08:30:00.000Z')
    const [update, notice] = fakeProvider.sent.map((s) => decodeMime(s.mime))
    expect(update.ics).toContain('SEQUENCE:1')
    expect(notice.header('Subject')).toBe('Rescheduled by client: 1 hour: Jane Doe')
  })

  it('a booking next to another event can still move onto part of its own old time', async () => {
    const u = await host({ durationMin: 60, slug: '60min', name: '1 hour' })
    fakeProvider.busy.set(u.id, [{ start: at('2030-03-04T07:30:00Z'), end: MON_9 }]) // right before: free/busy merges the two
    const { meeting } = await bookSlot('hooli', 'mira', '60min', booker(), fakeProvider, NOW)
    const token = tokenOf(meeting)
    const slots = await availableSlots('hooli', 'mira', '60min', at('2030-03-04T00:00:00Z'), at('2030-03-05T00:00:00Z'), { token }, fakeProvider, NOW)
    expect(slots.map((s) => s.toISOString())).toContain('2030-03-04T08:30:00.000Z')
    const { meeting: m } = await rescheduleBooking(token, at('2030-03-04T08:30:00Z'), fakeProvider, NOW)
    expect(m.startsAt.toISOString()).toBe('2030-03-04T08:30:00.000Z')
  })

  it('moves with its own length, even after its type got shorter', async () => {
    const u = await host({ durationMin: 60, slug: '60min', name: '1 hour' })
    const { meeting } = await bookSlot('hooli', 'mira', '60min', booker(), fakeProvider, NOW)
    await saveMeetingType(u.id, 'hooli', meeting.meetingTypeId, { page: 'mira', name: '1 hour', slug: '60min', durationMin: 30, bufferMin: 0, minNoticeMin: 240, horizonDays: 60, active: true })
    fakeProvider.busy.set(u.id, [{ start: at('2030-03-04T10:30:00Z'), end: at('2030-03-04T11:00:00Z') }]) // 11:30 Zagreb
    const token = tokenOf(meeting)
    const slots = (await availableSlots('hooli', 'mira', '60min', at('2030-03-04T00:00:00Z'), at('2030-03-05T00:00:00Z'), { token }, fakeProvider, NOW)).map((s) => s.toISOString())
    expect(slots).not.toContain('2030-03-04T10:00:00.000Z') // 30 free minutes, but the booking is 60
    expect(slots).toContain('2030-03-04T09:00:00.000Z')
    await expect(rescheduleBooking(token, at('2030-03-04T10:00:00Z'), fakeProvider, NOW)).rejects.toBeInstanceOf(SlotTakenError)
  })

  it('puts the old time back if Google fails during reschedule', async () => {
    await host()
    const { meeting } = await bookSlot('hooli', 'mira', '30min', booker(), fakeProvider, NOW)
    fakeProvider.failNext = 'updateEvent'
    await expect(rescheduleBooking(tokenOf(meeting), at('2030-03-04T09:00:00Z'), fakeProvider, NOW)).rejects.toThrow()
    const u = await makeUser('admin@hooli.test')
    expect((await getMeeting(u, meeting.id)).startsAt).toEqual(MON_9)
  })

  it('cancels with a reason; afterwards the link only explains', async () => {
    await host()
    const { meeting } = await bookSlot('hooli', 'mira', '30min', booker(), fakeProvider, NOW)
    fakeProvider.sent = []
    const token = tokenOf(meeting)
    const { meeting: m } = await cancelBooking(token, 'Found another date', fakeProvider, NOW)
    expect(m).toMatchObject({ status: 'cancelled', cancelReason: 'Found another date' })
    expect(fakeProvider.events.get(m.googleEventId)!.cancelled).toBe(true)
    expect(decodeMime(fakeProvider.sent[0].mime).ics).toContain('METHOD:CANCEL')
    expect(decodeMime(fakeProvider.sent[1].mime).parts[0].body).toContain('Reason: Found another date')

    expect(lockedReason((await bookingByToken(token))!, NOW)).toMatch(/cancelled/)
    await expect(rescheduleBooking(token, at('2030-03-04T09:00:00Z'), fakeProvider, NOW)).rejects.toBeInstanceOf(ValidationError)
    // the freed slot can be booked again
    expect((await bookSlot('hooli', 'mira', '30min', booker({ email: 'new@x.com' }), fakeProvider, NOW)).meeting.status).toBe('scheduled')
  })

  it('rejects forged tokens and locks past meetings', async () => {
    await host()
    const { meeting } = await bookSlot('hooli', 'mira', '30min', booker(), fakeProvider, NOW)
    const token = tokenOf(meeting)
    expect(await bookingByToken(token.slice(0, -2) + 'xx')).toBeNull()
    expect(await bookingByToken('garbage')).toBeNull()
    expect(lockedReason(meeting, at('2030-03-05T00:00:00Z'))).toMatch(/already taken place/)
    await expect(cancelBooking(token, '', fakeProvider, at('2030-03-05T00:00:00Z'))).rejects.toBeInstanceOf(ValidationError)
  })
})

describe('settings', () => {
  it('validates handles, hours and meeting types', async () => {
    const u = await makeUser('mira@hooli.test')
    const other = await makeUser('ana@hooli.test')
    await expect(saveProfile(u.id, { timezone: 'Nowhere/City', digest: false })).rejects.toMatchObject({ fields: { timezone: expect.any(String) } })

    await expect(saveHours(u.id, 'hooli', { 1: '09:00-12:00, 11:00-13:00', 3: 'nine to five' })).rejects.toMatchObject({
      fields: { day1: 'Ranges overlap.', day3: expect.any(String) },
    })
    const ok = { page: 'mira', name: 'Intro', slug: 'intro', durationMin: 30, bufferMin: 0, minNoticeMin: 0, horizonDays: 30, active: true }
    await saveMeetingType(other.id, 'hooli', null, { ...ok, page: 'ana' })
    await expect(saveMeetingType(u.id, 'hooli', null, { ...ok, page: 'clients' })).rejects.toMatchObject({ fields: { page: expect.stringContaining('reserved') } })
    await expect(saveMeetingType(u.id, 'hooli', null, { ...ok, page: 'setup' })).rejects.toMatchObject({ fields: { page: expect.stringContaining('reserved') } })
    await expect(saveMeetingType(u.id, 'hooli', null, { ...ok, page: 'ana' })).rejects.toMatchObject({ fields: { page: expect.stringContaining('taken') } })
    await saveMeetingType(u.id, 'hooli', null, ok)
    await expect(saveMeetingType(u.id, 'hooli', null, ok)).rejects.toMatchObject({ fields: { slug: expect.stringContaining('already') } })
    await expect(saveMeetingType(u.id, 'hooli', null, { ...ok, slug: 'x2', durationMin: 1, horizonDays: 0 })).rejects.toMatchObject({
      fields: { durationMin: expect.any(String), horizonDays: expect.any(String) },
    })
    const mine = (await sql<{ id: number }[]>`SELECT id FROM meeting_types WHERE user_id = ${u.id}`)[0].id
    await expect(saveMeetingType(other.id, 'hooli', mine, { ...ok, page: 'ana' })).rejects.toBeInstanceOf(ValidationError) // not theirs
  })

  it('a person can have several booking pages per brand, each with its own meeting types', async () => {
    const u = await makeUser('mira@hooli.test')
    const t = { name: 'Intro', slug: 'intro', durationMin: 30, bufferMin: 0, minNoticeMin: 0, horizonDays: 30, active: true }
    const intro = await saveMeetingType(u.id, 'hooli', null, { ...t, page: 'mira' })
    await saveMeetingType(u.id, 'hooli', null, { ...t, page: 'now' }) // same slug on another page is fine
    await saveMeetingType(u.id, 'hooli', null, { ...t, name: 'Deep dive', slug: 'deep-dive', page: 'now' })
    expect((await findHost('hooli', 'mira'))!.types.map((x) => x.slug)).toEqual(['intro'])
    expect((await findHost('hooli', 'now'))!.types.map((x) => x.slug).sort()).toEqual(['deep-dive', 'intro'])
    expect(await findHost('northwind', 'now')).toBeNull()

    // moving the last type off a page frees its link
    await saveMeetingType(u.id, 'hooli', intro.id, { ...t, slug: 'hello', page: 'now' })
    expect(await findHost('hooli', 'mira')).toBeNull()
    const ana = await makeUser('ana@hooli.test')
    await saveMeetingType(ana.id, 'hooli', null, { ...t, page: 'mira' })
    expect((await findHost('hooli', 'mira'))!.host.email).toBe('ana@hooli.test')
  })

  it('each booking page has its own title and intro; only its owner can change them', async () => {
    const u = await makeUser('mira@hooli.test')
    const t = { name: 'Intro', slug: 'intro', durationMin: 30, bufferMin: 0, minNoticeMin: 0, horizonDays: 30, active: true }
    await saveMeetingType(u.id, 'hooli', null, { ...t, page: 'now' })
    expect((await findHost('hooli', 'now'))!.page).toEqual({ title: '', intro: '' })
    const [page] = (await getSettings(u.id, 'hooli')).pages
    await savePage(u.id, 'hooli', page.id, { title: '  Quick   chat ', intro: 'Line one\r\nLine two' })
    expect((await findHost('hooli', 'now'))!.page).toEqual({ title: 'Quick chat', intro: 'Line one\nLine two' })
    await expect(savePage(u.id, 'hooli', page.id, { title: 'x'.repeat(101), intro: '' })).rejects.toMatchObject({ fields: { title: expect.any(String) } })
    const ana = await makeUser('ana@hooli.test')
    await expect(savePage(ana.id, 'hooli', page.id, { title: 'Hijack', intro: '' })).rejects.toBeInstanceOf(ValidationError)
    await expect(savePage(u.id, 'northwind', page.id, { title: 'Wrong brand', intro: '' })).rejects.toBeInstanceOf(ValidationError)
    expect((await findHost('hooli', 'now'))!.page.title).toBe('Quick chat')
  })
})

describe('MAX_PAGES (hosted plans)', () => {
  it('booking pages per person: more types on your page are fine, a second page is not; moving the only type is', async () => {
    vi.stubEnv('MAX_PAGES', '1')
    try {
      const u = await host()
      const type = (page: string, slug: string) => ({ page, name: slug, slug, durationMin: 30, bufferMin: 0, minNoticeMin: 0, horizonDays: 60, active: true })
      await saveMeetingType(u.id, 'hooli', null, type('mira', 'review'))
      await expect(saveMeetingType(u.id, 'hooli', null, type('workshops', 'brand')))
        .rejects.toMatchObject({ fields: { page: 'Your plan includes 1 booking page per person. Add this type to your page, or contact us for more.' } })
      expect((await getSettings(u.id, 'hooli')).pages.map((p) => p.handle)).toEqual(['mira']) // nothing half-saved
      const other = await makeUser('ana@hooli.test', 'Europe/Zagreb') // the limit is per person
      await saveMeetingType(other.id, 'hooli', null, type('ana', 'intro'))
      const [solo] = (await getSettings(other.id, 'hooli')).types
      await saveMeetingType(other.id, 'hooli', solo.id, type('ana-h', 'intro')) // renaming the page: the old one is freed
      expect((await getSettings(other.id, 'hooli')).pages.map((p) => p.handle)).toEqual(['ana-h'])
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('deleting a meeting type', () => {
  it('only its owner can; the page goes with its last type; booked meetings stay but can no longer be rescheduled', async () => {
    const u = await host()
    const { meeting } = await bookSlot('hooli', 'mira', '30min', booker(), fakeProvider, NOW)
    const [type] = (await getSettings(u.id, 'hooli')).types
    const other = await makeUser('eve@hooli.test')
    await deleteMeetingType(other.id, 'hooli', type.id)
    expect(await findHost('hooli', 'mira')).not.toBeNull()

    await deleteMeetingType(u.id, 'hooli', type.id)
    expect(await findHost('hooli', 'mira')).toBeNull()
    expect((await sql`SELECT count(*)::int AS n FROM booking_pages`)[0].n).toBe(0)
    expect((await sql`SELECT meeting_type_id FROM meetings WHERE id = ${meeting.id}`)[0]).toEqual({ meetingTypeId: null })
    await expect(rescheduleBooking(tokenOf(meeting), at('2030-03-05T08:00:00Z'), fakeProvider, NOW)).rejects.toThrow(/no longer exists/)
  })
})
