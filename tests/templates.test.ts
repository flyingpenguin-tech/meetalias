import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { sql } from '@/lib/db'
import { createMeeting } from '@/lib/meetings'
import { createClient, deleteClient } from '@/lib/clients'
import { deleteTemplate, getTemplate, listTemplates, saveTemplate } from '@/lib/templates'
import { input, makeUser, reset } from './helpers'

beforeEach(reset)
afterAll(() => sql.end())

describe('meeting templates', () => {
  it('saves a meeting as a template the whole site sees, without its time', async () => {
    const ana = await makeUser('ana@hooli.test')
    const bo = await makeUser('bo@hooli.test')
    const acme = await createClient('hooli', 'Acme')
    const { meeting } = await createMeeting(ana, input({ title: 'Weekly sync', durationMin: 45, clientId: acme.id, attendees: ['x@acme.com', 'bo@hooli.test'] }))
    const t = await saveTemplate(ana, meeting.id, '  Weekly   Acme ')
    expect(t).toMatchObject({ name: 'Weekly Acme', title: 'Weekly sync', description: 'Agenda: roadmap', durationMin: 45, clientId: acme.id })
    expect(t.attendees.sort()).toEqual(['bo@hooli.test', 'x@acme.com'])
    expect(await listTemplates('hooli')).toHaveLength(1) // shared with bo too
    expect(await listTemplates('northwind')).toHaveLength(0)
    await expect(saveTemplate(bo, meeting.id, 'Mine')).rejects.toThrow() // can't see ana's meeting
    await expect(saveTemplate(ana, meeting.id, 'weekly acme')).rejects.toMatchObject({ fields: { name: expect.stringContaining('already exists') } })
    await expect(saveTemplate(ana, meeting.id, ' ')).rejects.toMatchObject({ fields: { name: expect.any(String) } })
    await deleteClient('hooli', acme.id)
    expect(await getTemplate('hooli', t.id)).toMatchObject({ clientId: null })
  })

  it('deletes only on its own site', async () => {
    const ana = await makeUser('ana@hooli.test')
    const { meeting } = await createMeeting(ana, input())
    const t = await saveTemplate(ana, meeting.id, 'Kickoff')
    await expect(deleteTemplate('northwind', t.id)).rejects.toThrow()
    await deleteTemplate('hooli', t.id)
    expect(await listTemplates('hooli')).toEqual([])
  })
})
