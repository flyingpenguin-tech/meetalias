import { sql } from './db'
import type { BrandKey } from './brand'
import { NotFoundError, ValidationError } from './errors'
import { getMeeting } from './meetings'
import type { SessionUser } from './session'

/** A saved starting point for New meeting, shared by everyone on the site. */
export type Template = { id: number; name: string; title: string; description: string; durationMin: number; clientId: number | null; attendees: string[] }

export const listTemplates = (brand: BrandKey) =>
  sql<Template[]>`SELECT id, name, title, description, duration_min, client_id, attendees FROM meeting_templates WHERE brand = ${brand} ORDER BY lower(name)`

export async function getTemplate(brand: BrandKey, id: number): Promise<Template> {
  const [t] = await sql<Template[]>`SELECT id, name, title, description, duration_min, client_id, attendees FROM meeting_templates WHERE id = ${id} AND brand = ${brand}`
  if (!t) throw new NotFoundError()
  return t
}

/** Saves a meeting the user can see (title, agenda, length, client, guests) as a template. */
export async function saveTemplate(user: SessionUser, meetingId: number, rawName: string): Promise<Template> {
  const name = rawName.trim().replace(/\s+/g, ' ')
  if (!name || name.length > 60) throw new ValidationError({ name: 'Give the template a name of up to 60 characters.' })
  const m = await getMeeting(user, meetingId)
  const durationMin = Math.round((m.endsAt.getTime() - m.startsAt.getTime()) / 60_000)
  try {
    const [t] = await sql<Template[]>`
      INSERT INTO meeting_templates (brand, name, title, description, duration_min, client_id, attendees)
      VALUES (${m.brand}, ${name}, ${m.title}, ${m.description}, ${durationMin}, ${m.clientId}, ${m.attendees})
      RETURNING id, name, title, description, duration_min, client_id, attendees`
    return t
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new ValidationError({ name: `A template called “${name}” already exists.` })
    throw e
  }
}

export async function deleteTemplate(brand: BrandKey, id: number) {
  const r = await sql`DELETE FROM meeting_templates WHERE id = ${id} AND brand = ${brand} RETURNING id`
  if (!r.length) throw new NotFoundError()
}
