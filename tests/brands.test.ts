import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { sql } from '@/lib/db'
import { fakeProvider } from '@/lib/provider'
import { brandForHost, canUseBrand } from '@/lib/brand'
import { createMeeting, getMeeting, listMeetings, NotFoundError } from '@/lib/meetings'
import { createClient, listClients } from '@/lib/clients'
import { availableSlots, bookableBrand, findHost, SlotTakenError } from '@/lib/booking'
import { saveHours, saveMeetingType } from '@/lib/settings'
import { bookSlot, decodeMime, input, makeUser, reset } from './helpers'

beforeEach(reset)
afterAll(() => sql.end())

const NOW = new Date('2030-03-01T00:00:00Z')
const MON_9 = new Date('2030-03-04T08:00:00Z') // Mon 09:00 Zagreb
const type = { page: 'mira', name: 'Intro', slug: 'intro', durationMin: 30, bufferMin: 0, minNoticeMin: 0, horizonDays: 60, active: true }
const booker = (email: string) => ({ start: MON_9, name: email.split('@')[0], email, company: '', note: '', timezone: 'Europe/Zagreb' })

describe('brand from host', () => {
  it('maps each domain to its brand; unknown hosts get hooli', () => {
    expect(brandForHost('meet.example.test')).toBe('hooli')
    expect(brandForHost('meet.northwind.test')).toBe('northwind')
    expect(brandForHost('MEET.PERSONAL.TEST')).toBe('personal')
    expect(brandForHost('evil.example.com')).toBe('hooli')
    expect(brandForHost(null)).toBe('hooli')
  })

  it('the personal brand is open to its owner only; company brands to all staff', () => {
    expect(canUseBrand('mira@hooli.test', 'personal')).toBe(true)
    expect(canUseBrand('ana@hooli.test', 'personal')).toBe(false)
    expect(canUseBrand('ana@hooli.test', 'northwind')).toBe(true)
  })
})

describe('brand scoping', () => {
  it('meetings and clients appear only on the brand they were created on', async () => {
    const fp = await makeUser('ana@hooli.test')
    const ops = { ...fp, brand: 'northwind' as const }
    const { meeting } = await createMeeting(ops, input(), fakeProvider)
    expect(meeting.brand).toBe('northwind')
    expect((await listMeetings(ops, 'upcoming', {}, NOW)).map((m) => m.id)).toEqual([meeting.id])
    expect(await listMeetings(fp, 'upcoming', {}, NOW)).toEqual([])
    await expect(getMeeting(fp, meeting.id)).rejects.toBeInstanceOf(NotFoundError)

    await createClient('northwind', 'Acme')
    expect((await listClients('northwind')).map((c) => c.name)).toEqual(['Acme'])
    expect(await listClients('hooli')).toEqual([])
    await createClient('hooli', 'Acme') // same name is fine in another brand
  })

  it('admins see everyone’s meetings on both company brands, but only within that brand', async () => {
    const bo = await makeUser('bo@hooli.test')
    const admin = await makeUser('admin@hooli.test')
    const a = (await createMeeting(bo, input({ title: 'FP' }), fakeProvider)).meeting
    const b = (await createMeeting({ ...bo, brand: 'northwind' }, input({ title: 'Ops' }), fakeProvider)).meeting
    expect((await listMeetings(admin, 'upcoming', {}, NOW)).map((m) => m.id)).toEqual([a.id])
    expect((await listMeetings({ ...admin, brand: 'northwind' }, 'upcoming', {}, NOW)).map((m) => m.id)).toEqual([b.id])
  })

  it('a client chosen from another brand is rejected', async () => {
    const u = await makeUser('ana@hooli.test')
    const c = await createClient('northwind', 'Acme')
    await expect(createMeeting(u, input({ clientId: c.id }), fakeProvider)).rejects.toMatchObject({ fields: { client: expect.any(String) } })
  })
})

describe('sender and links per brand', () => {
  it('Northwind invites come from the northwind.test alias, others from the primary address; links use the brand domain', async () => {
    const u = await makeUser('ana@hooli.test')
    for (const [brand, from, host] of [
      ['northwind', 'ana@northwind.test', 'meet.northwind.test'],
      ['hooli', 'ana@hooli.test', 'meet.example.test'],
      ['personal', 'ana@hooli.test', 'meet.personal.test'],
    ] as const) {
      fakeProvider.sent = []
      const { meeting } = await createMeeting({ ...u, brand }, input({ title: `T ${brand}` }), fakeProvider)
      const mail = decodeMime(fakeProvider.sent[0].mime)
      expect(mail.header('From')).toContain(`<${from}>`)
      expect(mail.html).toContain(`https://${host}/m/${meeting.slug}`)
    }
  })
})

describe('dashboard across sites', () => {
  it('lists the chosen sites together; the default stays the current site', async () => {
    const fp = await makeUser('mira@hooli.test')
    const ops = { ...fp, brand: 'northwind' as const }
    await createMeeting(fp, input({ title: 'FP one' }), fakeProvider)
    await createMeeting(ops, input({ title: 'Ops one' }), fakeProvider)
    const titles = async (brands?: ('hooli' | 'northwind')[]) => (await listMeetings(fp, 'upcoming', { brands }, NOW)).map((m) => m.title).sort()
    expect(await titles()).toEqual(['FP one'])
    expect(await titles(['hooli', 'northwind'])).toEqual(['FP one', 'Ops one'])
    expect(await titles(['northwind'])).toEqual(['Ops one'])
  })
})

describe('booking across brands', () => {
  async function mira() {
    const u = await makeUser('mira@hooli.test')
    for (const b of ['hooli', 'northwind'] as const) {
      await saveHours(u.id, b, { 1: '09:00-12:00' })
      await saveMeetingType(u.id, b, null, type)
    }
    return u
  }

  it('a slot booked under one brand is no longer offered under the other', async () => {
    await mira()
    const day = [new Date('2030-03-04T00:00:00Z'), new Date('2030-03-05T00:00:00Z')] as const
    expect((await availableSlots('hooli', 'mira', 'intro', ...day, {}, fakeProvider, NOW)).map(Number)).toContain(+MON_9)
    const { meeting } = await bookSlot('northwind', 'mira', 'intro', booker('jane@globex.com'), fakeProvider, NOW)
    expect(meeting.brand).toBe('northwind')
    expect((await availableSlots('hooli', 'mira', 'intro', ...day, {}, fakeProvider, NOW)).map(Number)).not.toContain(+MON_9)
    expect((await listClients('northwind')).length).toBe(1)
    expect(await listClients('hooli')).toEqual([])
  })

  it('automated mail comes from the site\'s no-reply alias; the invite still comes from the organizer', async () => {
    await mira()
    const { requestBooking, confirmBooking } = await import('@/lib/booking')
    const { holdId } = await requestBooking('northwind', 'mira', 'intro', booker('jane@globex.com'), fakeProvider, NOW)
    await confirmBooking(holdId, fakeProvider, NOW)
    const [confirm, invite, notice] = fakeProvider.sent.map((s) => decodeMime(s.mime).header('From'))
    expect(confirm).toBe('"Northwind" <no-reply@northwind.test>')
    expect(invite).toContain('<mira@northwind.test>')
    expect(notice).toBe('"Northwind" <no-reply@northwind.test>')
  })

  it('the database rejects the same slot booked on two brands at once', async () => {
    await mira()
    const results = await Promise.allSettled([
      bookSlot('northwind', 'mira', 'intro', booker('a@x.com'), fakeProvider, NOW),
      bookSlot('hooli', 'mira', 'intro', booker('b@y.com'), fakeProvider, NOW),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: expect.any(SlotTakenError) })
  })

  it('personal booking pages exist only for the owner; links on the wrong domain find the right brand', async () => {
    const v = await mira()
    const ana = await makeUser('ana@hooli.test')
    await saveMeetingType(ana.id, 'personal', null, { ...type, page: 'ana' }) // stale data must not open a personal page
    expect(await findHost('personal', 'ana')).toBeNull()
    expect(await bookableBrand('ana')).toBeNull()

    expect(await bookableBrand('mira', 'intro')).toBe('hooli')
    await saveMeetingType(v.id, 'personal', null, { ...type, slug: 'coffee' })
    expect(await bookableBrand('mira', 'coffee')).toBe('personal')
    expect(await findHost('personal', 'mira')).not.toBeNull()
  })
})

describe('brand colour warning', () => {
  it('warns about accents too light for white text, not about readable ones', async () => {
    const { brandWarnings, contrastOnWhite } = await import('@/lib/brands-config')
    expect(contrastOnWhite('#ffffff')).toBeCloseTo(1)
    expect(contrastOnWhite('#000000')).toBeCloseTo(21)
    const b = { key: 'x', name: 'X', url: 'https://x.test', logo: null, icon: null, senderDomain: null, noReply: null, owner: null }
    expect(brandWarnings([{ ...b, color: '#2557c9' }])).toEqual([])
    expect(brandWarnings([{ ...b, color: '#fdcb00' }])[0]).toMatch(/"x".*#fdcb00.*darker/)
  })
})
