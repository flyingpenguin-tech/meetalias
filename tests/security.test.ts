import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// server actions and routes read the request through next/headers; give them a fixed client IP
const req = vi.hoisted(() => ({ ip: '203.0.113.9' }))
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-for': req.ip, host: 'meet.example.test' }),
  cookies: async () => ({ get: () => undefined, set: () => {} }),
}))

import { sql } from '@/lib/db'
import { fakeProvider } from '@/lib/provider'
import { availableSlots, bookingByToken, BUSY_TODAY, DAILY_BOOKINGS_PER_HOST, MAX_RESCHEDULES, rescheduleBooking, sweepUnfinishedBookings, type BookingInput } from '@/lib/booking'
import { ipKey } from '@/lib/ratelimit'
import { createClient, listClients } from '@/lib/clients'
import { decrypt, encrypt, sign } from '@/lib/crypto'
import { toId } from '@/lib/errors'
import { brandProblems, configProblems } from '@/lib/config-guard'
import { readLimits } from '@/lib/limits'
import { readBrands } from '@/lib/brands-config'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildIcs } from '@/lib/invite'
import { manageUrl } from '@/lib/meetings'
import { saveHours, saveMeetingType } from '@/lib/settings'
import { signOutEverywhere, userForSession } from '@/lib/session'
import { readSession, renewedToken, sessionCookie, sessionToken } from '@/lib/session-token'
import { bookAction, cancelBookingAction, rescheduleAction } from '@/app/book-actions'
import { POST as logout } from '@/app/api/auth/logout/route'
import { proxy } from '@/proxy'
import { bookSlot, makeUser, reset } from './helpers'

beforeEach(reset)
afterAll(() => sql.end())

const NOW = new Date('2030-03-01T00:00:00Z')
const DAY = 864e5
const at = (iso: string) => new Date(iso)

async function host() {
  const u = await makeUser('mira@hooli.test', 'Europe/Zagreb')
  await saveHours(u.id, 'hooli', { 1: '09:00-12:00' })
  await saveMeetingType(u.id, 'hooli', null, { page: 'mira', name: 'Intro', slug: 'intro', durationMin: 30, bufferMin: 0, minNoticeMin: 0, horizonDays: 30, active: true })
  return u
}
const booker = (over: Partial<BookingInput> = {}): BookingInput => ({
  start: at('2030-03-04T08:00:00Z'), name: 'Jane', email: 'jane@acme.com', company: '', note: '', timezone: 'Europe/Zagreb', ...over,
})
const fd = (o: Record<string, string>) => {
  const f = new FormData()
  for (const [k, v] of Object.entries(o)) f.set(k, v)
  return f
}

describe('F9: token types are separate', () => {
  it('a booking token is not a session and a session is not a booking token; tampered and expired are rejected', async () => {
    const u = await makeUser('ana@hooli.test')
    const bookingToken = sign({ b: u.id }, 'booking')
    const session = sessionToken(u.id, 0)
    expect(readSession(bookingToken)).toBeNull()
    expect(await userForSession(bookingToken)).toBeNull()
    expect(await bookingByToken(session)).toBeNull()
    // right key, wrong shape
    expect(readSession(sign({ uid: u.id }, 'session'))).toBeNull()
    expect(readSession(sign({ uid: 'x', v: 0, exp: Date.now() + DAY }, 'session'))).toBeNull()
    expect(await bookingByToken(sign({ b: '1' }, 'booking'))).toBeNull()
    expect(await bookingByToken(sign({ b: 1e20 }, 'booking'))).toBeNull()
    // tampered / garbage / expired
    for (let i = session.indexOf('.') + 1; i < session.length; i++) {
      const c = session[i] === 'A' ? 'B' : 'A' // every single-character change of the signature is refused
      expect(readSession(session.slice(0, i) + c + session.slice(i + 1))).toBeNull()
    }
    expect(readSession(`${session}.extra`)).toBeNull()
    expect(readSession('%%%.%%%')).toBeNull()
    expect(readSession(sessionToken(u.id, 0, Date.now() - 8 * DAY))).toBeNull()
    expect(await userForSession(session)).toMatchObject({ id: u.id })
  })
})

describe('F10: revocable sessions', () => {
  it('signing out everywhere kills old cookies; a new sign-in works', async () => {
    const u = await makeUser('ana@hooli.test')
    const old = sessionToken(u.id, 0)
    expect(await userForSession(old)).not.toBeNull()
    await signOutEverywhere(u.id)
    expect(await userForSession(old)).toBeNull()
    expect(await userForSession(sessionToken(u.id, 1))).not.toBeNull()
  })

  it('renews while in use and expires after 7 days idle', () => {
    const now = Date.now()
    expect(renewedToken(sessionToken(1, 0, now), now)).toBeNull() // fresh: no new cookie needed
    const old = sessionToken(1, 0, now - 2 * DAY)
    expect(readSession(renewedToken(old, now)!)!.exp).toBe(now + 7 * DAY)
    expect(renewedToken(sessionToken(1, 0, now - 7 * DAY - 1000), now)).toBeNull() // idle too long: gone
  })

  it('uses the __Host- cookie on https; the proxy renews it', () => {
    expect(sessionCookie()).toBe('__Host-session')
    const req = new NextRequest('https://meet.example.test/', { headers: { cookie: `__Host-session=${sessionToken(1, 0, Date.now() - 2 * DAY)}` } })
    const set = proxy(req).headers.get('set-cookie') ?? ''
    expect(set).toMatch(/^__Host-session=/)
    expect(set).toMatch(/Secure/i)
    expect(set).toMatch(/HttpOnly/i)
  })

  it('logout bumps the version and refuses foreign origins', async () => {
    const u = await makeUser('ana@hooli.test')
    const cookie = `__Host-session=${sessionToken(u.id, 0)}`
    const evil = await logout(new NextRequest('https://meet.example.test/api/auth/logout', { method: 'POST', headers: { cookie, origin: 'https://evil.example' } }))
    expect(evil.status).toBe(403)
    expect(await userForSession(sessionToken(u.id, 0))).not.toBeNull()
    const ok = await logout(new NextRequest('https://meet.example.test/api/auth/logout', { method: 'POST', headers: { cookie, origin: 'https://meet.example.test' } }))
    expect(ok.status).toBe(303)
    expect(await userForSession(sessionToken(u.id, 0))).toBeNull()
  })
})

describe('F20: ids', () => {
  it('accepts only positive int4 values', () => {
    expect(toId('42')).toBe(42)
    expect(toId(2147483647)).toBe(2147483647)
    for (const bad of ['abc', '1e400', '99999999999', '0', '-1', '01', '1.5', '', undefined, null, ' 1']) expect(toId(bad)).toBeNull()
  })
})

describe('F18: small hardening', () => {
  it('client search treats % and _ literally', async () => {
    await createClient('hooli', '100% Juice')
    await createClient('hooli', 'Plain_Name')
    await createClient('hooli', 'Other')
    expect((await listClients('hooli', '%')).map((c) => c.name)).toEqual(['100% Juice'])
    expect((await listClients('hooli', '_')).map((c) => c.name)).toEqual(['Plain_Name'])
  })

  it('token decryption needs the full 16-byte tag', () => {
    const [iv, tag, data] = encrypt('refresh-token').split('.')
    expect(decrypt([iv, tag, data].join('.'))).toBe('refresh-token')
    const short = Buffer.from(tag, 'base64url').subarray(0, 4).toString('base64url')
    expect(() => decrypt([iv, short, data].join('.'))).toThrow()
  })

  it('/api/slots never asks Google about times outside now..booking horizon', async () => {
    await host()
    const spy = vi.spyOn(fakeProvider, 'freeBusy')
    await availableSlots('hooli', 'mira', 'intro', at('2030-02-20T00:00:00Z'), at('2030-03-20T00:00:00Z'), {}, fakeProvider, NOW)
    const [, from] = spy.mock.calls[0]
    expect(from.getTime()).toBeGreaterThanOrEqual(NOW.getTime() - 3600_000) // only the buffer pad before now
    spy.mockClear()
    // wholly past the 30-day horizon: no Google call at all
    expect(await availableSlots('hooli', 'mira', 'intro', at('2030-04-05T00:00:00Z'), at('2030-04-10T00:00:00Z'), {}, fakeProvider, NOW)).toEqual([])
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
  })
})

describe('F4: reschedule/cancel abuse', () => {
  it('refuses a 4th client reschedule', async () => {
    await host()
    const { meeting } = await bookSlot('hooli', 'mira', 'intro', booker(), fakeProvider, NOW)
    const token = manageUrl(meeting)!.split('/b/')[1]
    for (const t of ['08:30', '09:00', '09:30']) await rescheduleBooking(token, at(`2030-03-04T${t}:00Z`), fakeProvider, NOW)
    expect(MAX_RESCHEDULES).toBe(3)
    const sent = fakeProvider.sent.length
    await expect(rescheduleBooking(token, at('2030-03-04T10:00:00Z'), fakeProvider, NOW)).rejects.toMatchObject({ fields: { form: expect.stringContaining('contact the organizer') } })
    expect(fakeProvider.sent.length).toBe(sent) // no more mail
  })

  it('rate-limits the public reschedule and cancel actions per IP', async () => {
    const empty = { errors: {}, values: {} }
    const results = []
    for (let i = 0; i < 6; i++) results.push(await rescheduleAction('bad-token', empty, fd({ start: '2030-03-04T08:00:00Z' })))
    for (let i = 0; i < 6; i++) results.push(await cancelBookingAction('bad-token', empty, fd({ reason: '' })))
    expect(results.slice(0, 10).every((r) => r.errors.form === 'This booking link is not valid.')).toBe(true)
    expect(results.slice(10).every((r) => /Too many changes/.test(r.errors.form))).toBe(true)
  })
})

describe('F8: Meet links', () => {
  it('/m/* answers 429 after the per-IP limit', () => {
    const req = () => new NextRequest('https://meet.example.test/m/some-link', { headers: { 'x-forwarded-for': '198.51.100.7' } })
    const codes = Array.from({ length: 31 }, () => proxy(req()).status)
    expect(codes.slice(0, 30).every((c) => c !== 429)).toBe(true)
    expect(codes[30]).toBe(429)
  })
})

describe('F11: calendar files and booker input', () => {
  it('escapes every newline form and special character, so nothing can inject a property', () => {
    const ics = buildIcs(
      { icalUid: 'u@x', sequence: 0, title: 'a;b\rATTENDEE:mailto:evil@x.example', description: 'l1\r\nl2\nl3\rl4,\\', startsAt: new Date(0), endsAt: new Date(60_000), timezone: 'UTC', vanityUrl: 'https://m/x' },
      { email: 'o@x.tech', name: 'Evil"\r\nATTENDEE:mailto:x@y' }, ['a@b.com'], 'invite',
    )
    const lines = ics.replace(/\r\n /g, '').split('\r\n')
    expect(lines).toContain('SUMMARY:a\\;b\\nATTENDEE:mailto:evil@x.example')
    expect(lines.find((l) => l.startsWith('DESCRIPTION:'))).toBe('DESCRIPTION:l1\\nl2\\nl3\\nl4\\,\\\\\\n\\nJoin: https://m/x')
    expect(lines).toContain('ORGANIZER;CN="EvilATTENDEE:mailto:x@y":mailto:o@x.tech')
    expect(lines.filter((l) => l.startsWith('ATTENDEE'))).toEqual(['ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:a@b.com'])
    expect(ics.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/) // no bare CR or LF anywhere
  })

  it('strips control characters from booker name, company and note', async () => {
    await host()
    const { meeting } = await bookSlot('hooli', 'mira', 'intro', booker({ name: 'Eve\r\nBcc: x@y', company: 'A\u0000cme', note: 'hi\r\nthere\u0007' }), fakeProvider, NOW)
    expect(meeting.bookerName).toBe('Eve  Bcc: x@y')
    expect(meeting.bookerNote).toBe('hi\nthere')
    expect(meeting.clientName).toBe('A cme')
  })
})

describe('startup guard', () => {
  const ok = { SECRET_KEY: 'x'.repeat(32), NODE_ENV: 'production', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's', ALLOWED_DOMAIN: 'example.com', BRANDS_FILE: 'tests/brands.json' }
  const local = { SECRET_KEY: 'x'.repeat(32), NODE_ENV: 'production', GOOGLE_FAKE: '1', ALLOWED_DOMAIN: 'example.com', BRANDS_FILE: 'e2e/brands/brands.json' }

  it('allows a real production config and fake mode on http URLs (tests, local scans)', () => {
    expect(configProblems(ok)).toEqual([])
    expect(configProblems(local)).toEqual([])
  })

  it('limits: defaults when unset, changed by env, and a bad value stops the start instead of loosening anything', () => {
    expect(readLimits({}).limits).toMatchObject({ BOOKINGS_PER_DAY: 8, BOOKING_HOLD_MINUTES: 30, SESSION_DAYS: 7, MAX_IMAGE_KB: 256 })
    expect(readLimits({ BOOKINGS_PER_DAY: ' 20 ', MAX_RESCHEDULES: '0' })).toMatchObject({ limits: { BOOKINGS_PER_DAY: 20, MAX_RESCHEDULES: 0 }, problems: [] })
    for (const bad of ['0', '-1', '2.5', 'lots', '1001']) {
      expect(readLimits({ BOOKINGS_PER_DAY: bad })).toMatchObject({ limits: { BOOKINGS_PER_DAY: 8 }, problems: [expect.stringContaining('BOOKINGS_PER_DAY must be a whole number from 1 to 1000')] })
    }
    expect(configProblems({ ...ok, SYNC_MINUTES: 'often' })).toEqual([expect.stringContaining('SYNC_MINUTES')])
  })

  it('refuses fake mode with https URLs, http URLs in production, a bad brands file, and a short or missing SECRET_KEY', () => {
    // brand URLs are checked once the brands are loaded from the database
    const https = [{ key: 'a', url: 'https://meet.a.test' }]
    const http = [{ key: 'b', url: 'http://localhost:3100' }]
    expect(brandProblems(https, ok)).toEqual([])
    expect(brandProblems(http, local)).toEqual([])
    expect(brandProblems(https, { ...ok, GOOGLE_FAKE: '1' })).toEqual([expect.stringContaining('GOOGLE_FAKE')])
    expect(brandProblems(http, { ...local, GOOGLE_FAKE: undefined })).toEqual([expect.stringContaining('must be https')])
    expect(configProblems({ ...ok, BRANDS_FILE: undefined })).toEqual([]) // no brands file is fine: brands live in the database
    expect(configProblems({ ...ok, BRANDS_FILE: 'tests/nope.json' })).toEqual([]) // only imported once; after that it may go
    expect(configProblems({ ...ok, BRANDS_FILE: 'package.json' })).toEqual([expect.stringContaining('must be a JSON array')])
    expect(configProblems({ ...ok, SECRET_KEY: 'short' })).toEqual([expect.stringContaining('SECRET_KEY')])
    expect(configProblems({ ...ok, SECRET_KEY: undefined })).toEqual([expect.stringContaining('SECRET_KEY')])
    // Google settings and the allowed domain live in the database now; env no longer needs them
    expect(configProblems({ ...ok, ALLOWED_DOMAIN: undefined, GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined })).toEqual([])
  })

  it('checks each brand in the brands file and says what to fix', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brands-'))
    const file = join(dir, 'brands.json')
    const brand = { key: 'acme', name: 'Acme', url: 'https://meet.acme.test/', color: '#123456' }
    const read = (v: unknown) => (writeFileSync(file, JSON.stringify(v)), readBrands(file))
    expect(read([brand])).toEqual([{ ...brand, url: 'https://meet.acme.test', logo: null, icon: null, senderDomain: null, noReply: null, owner: null }])
    expect(() => read([])).toThrow(/at least one brand/)
    expect(() => read([brand, brand])).toThrow(/brand 2: "key" must be unique/)
    expect(() => read([{ ...brand, url: 'https://meet.acme.test/path' }])).toThrow(/"url"/)
    expect(() => read([{ ...brand, color: 'blue' }])).toThrow(/"color"/)
    expect(() => read([{ ...brand, icon: '../.env' }])).toThrow(/file name/)
    expect(() => read([{ ...brand, icon: 'missing.png' }])).toThrow(/not found/)
  })
})

describe('bot protection', () => {
  it('rate-limits IPv6 per /64 network', () => {
    expect(ipKey('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64')
    expect(ipKey('2001:0db8:0001:0002::9')).toBe('2001:db8:1:2::/64')
    expect(ipKey('2001:db8::1')).toBe('2001:db8:0:0::/64')
    expect(ipKey('2001:db8:1:3::1')).not.toBe(ipKey('2001:db8:1:2::1'))
    expect(ipKey('::ffff:192.0.2.7')).toBe('192.0.2.7')
    expect(ipKey('192.0.2.7')).toBe('192.0.2.7')
  })

  it('allows 2 upcoming bookings per email and 4 per company domain; free mail has no domain limit', async () => {
    await host()
    const t = (min: number) => new Date(at('2030-03-04T08:00:00Z').getTime() + min * 60_000)
    await bookSlot('hooli', 'mira', 'intro', booker({ start: t(0), email: 'a@acme.com' }), fakeProvider, NOW)
    await bookSlot('hooli', 'mira', 'intro', booker({ start: t(30), email: 'a@acme.com' }), fakeProvider, NOW)
    await expect(bookSlot('hooli', 'mira', 'intro', booker({ start: t(60), email: 'A@acme.com' }), fakeProvider, NOW))
      .rejects.toMatchObject({ fields: { form: expect.stringContaining('already have upcoming meetings') } })
    await bookSlot('hooli', 'mira', 'intro', booker({ start: t(60), email: 'b@acme.com' }), fakeProvider, NOW)
    await bookSlot('hooli', 'mira', 'intro', booker({ start: t(90), email: 'c@acme.com' }), fakeProvider, NOW)
    await expect(bookSlot('hooli', 'mira', 'intro', booker({ start: t(120), email: 'd@acme.com' }), fakeProvider, NOW)).rejects.toThrow()
    for (const [i, e] of ['p@gmail.com', 'q@gmail.com'].entries()) { // 5th and 6th from gmail.com: fine
      await bookSlot('hooli', 'mira', 'intro', booker({ start: t(120 + i * 30), email: e }), fakeProvider, NOW)
    }
  })

  it('stops public booking for a host after the daily maximum and alerts the host once', async () => {
    const u = await host()
    const [{ id: typeId }] = await sql`SELECT id FROM meeting_types`
    for (let i = 0; i < DAILY_BOOKINGS_PER_HOST; i++) {
      // created now, far in the future, cancelled: they still count (a bot could cancel and book again)
      await sql`INSERT INTO meetings (brand, organizer_id, meeting_type_id, title, starts_at, ends_at, timezone, source, status, booker_email,
                                      google_event_id, ical_uid, meet_url, slug)
                VALUES ('hooli', ${u.id}, ${typeId}, 'x', ${at(`2031-01-0${i + 1}T08:00:00Z`)}, ${at(`2031-01-0${i + 1}T08:30:00Z`)}, 'UTC',
                        'booking', 'cancelled', ${`bot${i}@x.example`}, 'e', 'u', 'm', ${`bot-${i}`})`
    }
    expect(await availableSlots('hooli', 'mira', 'intro', at('2030-03-04T00:00:00Z'), at('2030-03-05T00:00:00Z'), {}, fakeProvider, NOW)).toEqual([])
    await expect(bookSlot('hooli', 'mira', 'intro', booker(), fakeProvider, NOW)).rejects.toMatchObject({ fields: { form: BUSY_TODAY } })
    const alerts = fakeProvider.sent.filter((m) => m.mime.includes('Online booking paused'))
    expect(alerts).toHaveLength(1) // once per day, not per attempt
    expect(alerts[0].userId).toBe(u.id)
  })

  it('drops bookings that never got a calendar event, once they are 15 minutes old', async () => {
    const u = await host()
    await sql`INSERT INTO meetings (brand, organizer_id, title, starts_at, ends_at, timezone, source, google_event_id, ical_uid, meet_url, slug)
              VALUES ('hooli', ${u.id}, 'x', ${at('2031-01-01T08:00:00Z')}, ${at('2031-01-01T08:30:00Z')}, 'UTC', 'booking', '', '', '', 'stuck')`
    expect(await sweepUnfinishedBookings()).toBe(0) // may still be in progress
    expect(await sweepUnfinishedBookings(new Date(Date.now() + 16 * 60_000))).toBe(1)
  })

  it('junk from many networks never spends the public budget, so real bookers still get through', async () => {
    const empty = { errors: {}, values: {} }
    const results = []
    for (let i = 0; i < 40; i++) {
      req.ip = `198.18.${i}.1`
      results.push((await bookAction('nobody', 'intro', empty, fd({ start: '2030-03-04T08:00:00Z', name: 'Bot', email: 'bot@x.example' }))).errors.form)
    }
    req.ip = '203.0.113.9'
    expect(new Set(results)).toEqual(new Set(['This booking link is not valid.']))
  })
})

describe('removing people and the seat limit', () => {
  it('a removed person loses their session, Google token, booking page and seat; restoring gives the seat back', async () => {
    const { removeUser, restoreUser, seats, isRemoved, maxUsers } = await import('@/lib/session')
    const { findHost } = await import('@/lib/booking')
    const u = await makeUser('ana@hooli.test')
    await makeUser('luka@hooli.test')
    await saveMeetingType(u.id, 'hooli', null, { page: 'ana', name: 'Intro', slug: 'intro', durationMin: 30, bufferMin: 0, minNoticeMin: 0, horizonDays: 30, active: true })
    const session = sessionToken(u.id, 0)
    expect(await seats()).toMatchObject({ used: 2 })
    expect(await findHost('hooli', 'ana')).not.toBeNull()

    await removeUser(u.id)
    expect(await userForSession(session)).toBeNull()
    expect(await isRemoved('ANA@hooli.test')).toBe(true)
    expect(await findHost('hooli', 'ana')).toBeNull()
    const [row] = await sql`SELECT refresh_token FROM users WHERE id = ${u.id}`
    expect(row.refreshToken).toBeNull()
    expect((await seats()).used).toBe(1)

    await restoreUser(u.id)
    expect(await isRemoved('ana@hooli.test')).toBe(false)
    expect((await seats()).used).toBe(2)

    expect(maxUsers({ MAX_USERS: '5' })).toBe(5)
    expect(maxUsers({})).toBeNull()
    expect(maxUsers({ MAX_USERS: 'x' })).toBeNull()
  })
})

describe('email senders', () => {
  it('quotes a plain sender name, so a comma in it stays one address', async () => {
    const { buildNoticeEmail } = await import('@/lib/invite')
    const mime = buildNoticeEmail({ organizer: { email: 'noreply@acme.test', name: 'Acme, "Inc."' }, subject: 'Hi', text: 'x' })
    expect(mime).toContain('From: "Acme, Inc." <noreply@acme.test>\r\n')
    expect(buildNoticeEmail({ organizer: { email: 'a@acme.test', name: 'Željka' }, subject: 'Hi', text: 'x' })).toMatch(/^From: =\?UTF-8\?B\?[^ ]+\?= <a@acme\.test>\r\n/)
  })
})
