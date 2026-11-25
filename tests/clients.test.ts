import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { sql } from '@/lib/db'
import { addContact, createClient, deleteClient, getClient, listClients, removeContact, renameClient, updateContact } from '@/lib/clients'
import { cancelMeeting, createMeeting, listMeetings, ValidationError } from '@/lib/meetings'
import { input, makeUser, reset } from './helpers'

beforeEach(reset)
afterAll(() => sql.end())

describe('clients', () => {
  it('creates, renames and rejects duplicate names (case-insensitive)', async () => {
    const acme = await createClient('hooli', ' Acme ')
    expect(acme).toMatchObject({ name: 'Acme', contacts: [] })
    await expect(createClient('hooli', 'ACME')).rejects.toMatchObject({ fields: { name: expect.stringContaining('already exists') } })
    await expect(createClient('hooli', '  ')).rejects.toBeInstanceOf(ValidationError)
    await createClient('hooli', 'Globex')
    await expect(renameClient('hooli', acme.id, 'globex')).rejects.toBeInstanceOf(ValidationError)
    expect((await renameClient('hooli', acme.id, 'Acme Corp')).name).toBe('Acme Corp')
  })

  it('manages contacts; an email belongs to one client only', async () => {
    const acme = await createClient('hooli', 'Acme')
    const globex = await createClient('hooli', 'Globex')
    let c = await addContact('hooli', acme.id, { name: 'Wile', email: ' Wile@Acme.com ' })
    expect(c.contacts).toEqual([{ id: expect.any(Number), name: 'Wile', email: 'wile@acme.com' }])
    await expect(addContact('hooli', globex.id, { name: '', email: 'wile@acme.com' })).rejects.toMatchObject({ fields: { email: expect.stringContaining('Acme') } })
    await expect(addContact('hooli', acme.id, { name: '', email: 'nope' })).rejects.toBeInstanceOf(ValidationError)

    c = await updateContact('hooli', c.contacts[0].id, { name: 'Wile E.', email: 'wile.e@acme.com' })
    expect(c.contacts[0]).toMatchObject({ name: 'Wile E.', email: 'wile.e@acme.com' })
    c = await removeContact('hooli', c.contacts[0].id)
    expect(c.contacts).toEqual([])
  })

  it('searches by name or contact email', async () => {
    const acme = await createClient('hooli', 'Acme')
    await addContact('hooli', acme.id, { name: '', email: 'road@runner.org' })
    await createClient('hooli', 'Globex')
    expect((await listClients('hooli', 'acm')).map((c) => c.name)).toEqual(['Acme'])
    expect((await listClients('hooli', 'runner')).map((c) => c.name)).toEqual(['Acme'])
    expect((await listClients('hooli', '')).map((c) => c.name)).toEqual(['Acme', 'Globex'])
  })

  it('links meetings to clients: history, filter, slug from client + title', async () => {
    const u = await makeUser('mira@hooli.test')
    const acme = await createClient('hooli', 'Acme')
    const { meeting } = await createMeeting(u, input({ title: 'Weekly', clientId: acme.id }))
    expect(meeting).toMatchObject({ clientId: acme.id, clientName: 'Acme', slug: expect.stringMatching(/^acme-weekly-[a-z2-9]{4}$/) })
    expect((await createMeeting(u, input({ title: 'Acme review', clientId: acme.id }))).meeting.slug).toEqual(expect.stringMatching(/^acme-review-[a-z2-9]{4}$/))
    await createMeeting(u, input({ title: 'Internal' }))

    expect((await listMeetings(u, 'upcoming', { clientId: acme.id })).map((m) => m.title).sort()).toEqual(['Acme review', 'Weekly'])
    await expect(createMeeting(u, input({ clientId: 9999 }))).rejects.toMatchObject({ fields: { client: 'Unknown client.' } })
    expect((await getClient('hooli', acme.id)).name).toBe('Acme')
  })

  it('deletes a client with its contacts; its meetings stay without a client; only within the brand', async () => {
    const u = await makeUser('mira@hooli.test')
    const acme = await createClient('hooli', 'Acme')
    await addContact('hooli', acme.id, { name: 'Ann', email: 'ann@acme.com' })
    const { meeting } = await createMeeting(u, input({ title: 'Weekly', clientId: acme.id }))
    await expect(deleteClient('northwind', acme.id)).rejects.toThrow()
    await deleteClient('hooli', acme.id)
    await expect(getClient('hooli', acme.id)).rejects.toThrow()
    expect(await sql`SELECT 1 FROM contacts WHERE email = 'ann@acme.com'`).toHaveLength(0)
    expect((await listMeetings(u, 'upcoming')).find((m) => m.id === meeting.id)).toMatchObject({ clientId: null, title: 'Weekly' })
    await addContact('hooli', (await createClient('hooli', 'Acme')).id, { name: 'Ann', email: 'ann@acme.com' }) // name and email are free again
  })

  it('admins filter by employee; employees cannot', async () => {
    const a = await makeUser('ana@hooli.test')
    const b = await makeUser('bo@hooli.test')
    const admin = await makeUser('admin@hooli.test')
    await createMeeting(a, input({ title: 'A' }))
    await createMeeting(b, input({ title: 'B' }))
    expect((await listMeetings(admin, 'upcoming', { organizerId: b.id })).map((m) => m.title)).toEqual(['B'])
    expect((await listMeetings(a, 'upcoming', { organizerId: b.id })).map((m) => m.title)).toEqual(['A'])
  })
})

describe('client list stats', () => {
  it('counts meetings, upcoming ones and the last meeting date; cancelled ones do not count', async () => {
    const u = await makeUser('mira@hooli.test')
    const acme = await createClient('hooli', 'Acme')
    const now = new Date('2030-03-10T00:00:00Z')
    await createMeeting(u, input({ clientId: acme.id, title: 'Past', start: new Date('2030-03-04T09:00:00Z') }))
    await createMeeting(u, input({ clientId: acme.id, title: 'Next', start: new Date('2030-03-20T09:00:00Z') }))
    const gone = (await createMeeting(u, input({ clientId: acme.id, title: 'Gone', start: new Date('2030-03-21T09:00:00Z') }))).meeting
    await cancelMeeting(u, gone.id)
    const [c] = await listClients('hooli', '', now)
    expect(c).toMatchObject({ meetings: 2, upcoming: 1, lastMet: new Date('2030-03-04T09:00:00Z') })
  })
})
