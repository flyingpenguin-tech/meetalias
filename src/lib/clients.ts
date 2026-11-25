import { sql } from './db'
import type { BrandKey } from './brand'
import { EMAIL_RE, NotFoundError, ValidationError } from './errors'

export type Contact = { id: number; name: string; email: string }
export type Client = { id: number; name: string; contacts: Contact[] }

const isUniqueViolation = (e: unknown) => (e as { code?: string }).code === '23505'

/** A client in the list, with team-wide meeting counts (cancelled and pending bookings left out). */
export type ClientSummary = Client & { meetings: number; upcoming: number; lastMet: Date | null }

export async function listClients(brand: BrandKey, q = '', now = new Date()): Promise<ClientSummary[]> {
  const like = `%${q.trim().toLowerCase().replace(/[\\%_]/g, '\\$&')}%`
  return sql<ClientSummary[]>`
    SELECT c.id, c.name,
      COALESCE((SELECT json_agg(json_build_object('id', k.id, 'name', k.name, 'email', k.email) ORDER BY k.email)
                FROM contacts k WHERE k.client_id = c.id), '[]') AS contacts,
      s.meetings, s.upcoming, s.last_met
    FROM clients c
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS meetings,
        (count(*) FILTER (WHERE CASE WHEN m.recurrence IS NULL THEN m.ends_at ELSE COALESCE(m.series_ends_at, 'infinity') END >= ${now}))::int AS upcoming,
        max(m.starts_at) FILTER (WHERE m.starts_at < ${now}) AS last_met
      FROM meetings m WHERE m.client_id = c.id AND m.status <> 'cancelled' AND m.google_event_id <> '') s
    WHERE c.brand = ${brand}
      AND (${q.trim() === ''} OR lower(c.name) LIKE ${like}
           OR EXISTS (SELECT 1 FROM contacts k WHERE k.client_id = c.id AND k.email LIKE ${like}))
    ORDER BY lower(c.name)`
}

export async function getClient(brand: BrandKey, id: number): Promise<Client> {
  const [c] = (await sql<Client[]>`
    SELECT c.id, c.name,
      COALESCE((SELECT json_agg(json_build_object('id', k.id, 'name', k.name, 'email', k.email) ORDER BY k.email)
                FROM contacts k WHERE k.client_id = c.id), '[]') AS contacts
    FROM clients c WHERE c.id = ${id} AND c.brand = ${brand}`)
  if (!c) throw new NotFoundError()
  return c
}

function cleanName(name: string) {
  const n = name.trim()
  if (!n) throw new ValidationError({ name: 'Name is required.' })
  if (n.length > 200) throw new ValidationError({ name: 'Name is too long.' })
  return n
}

export async function createClient(brand: BrandKey, name: string): Promise<Client> {
  const n = cleanName(name)
  try {
    const [c] = await sql<{ id: number }[]>`INSERT INTO clients (brand, name) VALUES (${brand}, ${n}) RETURNING id`
    return getClient(brand, c.id)
  } catch (e) {
    if (isUniqueViolation(e)) throw new ValidationError({ name: `A client named “${n}” already exists.` })
    throw e
  }
}

export async function renameClient(brand: BrandKey, id: number, name: string): Promise<Client> {
  const n = cleanName(name)
  await getClient(brand, id)
  try {
    await sql`UPDATE clients SET name = ${n} WHERE id = ${id}`
  } catch (e) {
    if (isUniqueViolation(e)) throw new ValidationError({ name: `A client named “${n}” already exists.` })
    throw e
  }
  return getClient(brand, id)
}

function cleanContact(c: { name: string; email: string }) {
  const email = c.email.trim().toLowerCase()
  if (!EMAIL_RE.test(email)) throw new ValidationError({ email: 'Enter a valid email address.' })
  return { name: c.name.trim().slice(0, 200), email }
}

async function contactClash(brand: BrandKey, email: string) {
  const [other] = await sql<{ name: string }[]>`
    SELECT c.name FROM contacts k JOIN clients c ON c.id = k.client_id WHERE k.brand = ${brand} AND k.email = ${email}`
  return new ValidationError({ email: `${email} is already a contact of ${other?.name ?? 'another client'}.` })
}

export async function addContact(brand: BrandKey, clientId: number, contact: { name: string; email: string }): Promise<Client> {
  const c = cleanContact(contact)
  await getClient(brand, clientId)
  try {
    await sql`INSERT INTO contacts (brand, client_id, name, email) VALUES (${brand}, ${clientId}, ${c.name}, ${c.email})`
  } catch (e) {
    if (isUniqueViolation(e)) throw await contactClash(brand, c.email)
    throw e
  }
  return getClient(brand, clientId)
}

export async function updateContact(brand: BrandKey, contactId: number, contact: { name: string; email: string }): Promise<Client> {
  const c = cleanContact(contact)
  const [row] = await sql<{ clientId: number }[]>`SELECT client_id FROM contacts WHERE id = ${contactId} AND brand = ${brand}`
  if (!row) throw new NotFoundError()
  try {
    await sql`UPDATE contacts SET name = ${c.name}, email = ${c.email} WHERE id = ${contactId}`
  } catch (e) {
    if (isUniqueViolation(e)) throw await contactClash(brand, c.email)
    throw e
  }
  return getClient(brand, row.clientId)
}

export async function removeContact(brand: BrandKey, contactId: number): Promise<Client> {
  const [row] = await sql<{ clientId: number }[]>`DELETE FROM contacts WHERE id = ${contactId} AND brand = ${brand} RETURNING client_id`
  if (!row) throw new NotFoundError()
  return getClient(brand, row.clientId)
}

/** Deletes the client and its contacts; its meetings stay, without a client. Only within the brand. */
export async function deleteClient(brand: BrandKey, id: number) {
  const [row] = await sql`DELETE FROM clients WHERE id = ${id} AND brand = ${brand} RETURNING id`
  if (!row) throw new NotFoundError()
}

/** Free email providers: a shared domain there says nothing about the company. */
export const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'gmx.de', 'gmx.net', 'web.de', 'yandex.com', 'mail.com', 'zoho.com', 't-online.de', 'hotmail.co.uk', 'yahoo.co.uk', 'net.hr', 'gmail.hr'])

/**
 * Finds or creates the client for a public booker. Bookers are unverified, so only an exact contact email joins them to
 * a client; a domain or company-name match links the booking to that client without making the booker a contact
 * (staff confirm them on the client page).
 * 1. known contact email → its client
 * 2. company-domain email (not free mail) → the client with contacts on that domain (booker stays unconfirmed)
 * 3. company name matching an existing client → that client (booker stays unconfirmed)
 * 4. otherwise a new client (named after the company, or the person) with the booker as its only contact
 */
export async function matchClient(brand: BrandKey, booker: { email: string; name: string; company: string }): Promise<number> {
  const email = booker.email.trim().toLowerCase()
  const name = booker.name.trim().slice(0, 200)
  const [known] = await sql<{ clientId: number }[]>`SELECT client_id FROM contacts WHERE brand = ${brand} AND email = ${email}`
  if (known) return known.clientId

  const domain = email.split('@')[1]
  if (!FREE_MAIL.has(domain)) {
    const [byDomain] = await sql<{ clientId: number }[]>`
      SELECT client_id FROM contacts WHERE brand = ${brand} AND split_part(email, '@', 2) = ${domain}
      GROUP BY client_id ORDER BY count(*) DESC, client_id LIMIT 1`
    if (byDomain) return byDomain.clientId
  }
  const company = booker.company.trim().slice(0, 200)
  if (company) {
    const [byName] = await sql<{ id: number }[]>`SELECT id FROM clients WHERE brand = ${brand} AND lower(name) = lower(${company})`
    if (byName) return byName.id
  }
  // a person's name can belong to someone else already: then add the email to keep them apart
  const base = company || name || domain
  let clientId: number | undefined
  for (const candidate of [base, `${base} (${email})`]) {
    const [c] = await sql<{ id: number }[]>`
      INSERT INTO clients (brand, name) VALUES (${brand}, ${candidate}) ON CONFLICT (brand, lower(name)) DO NOTHING RETURNING id`
    if (c) {
      clientId = c.id
      break
    }
  }
  if (!clientId) throw new Error(`could not create a client for ${email}`)
  // a parallel booking may have added the same contact; then that one wins
  const [added] = await sql<{ clientId: number }[]>`
    INSERT INTO contacts (brand, client_id, name, email) VALUES (${brand}, ${clientId}, ${name}, ${email})
    ON CONFLICT (brand, email) DO UPDATE SET email = EXCLUDED.email RETURNING client_id`
  return added.clientId
}

/** People who booked a meeting linked to this client but aren't its contacts: shown to staff to confirm, never prefilled. */
export async function unconfirmedBookers(brand: BrandKey, clientId: number): Promise<{ name: string; email: string }[]> {
  return sql<{ name: string; email: string }[]>`
    SELECT DISTINCT ON (m.booker_email) coalesce(m.booker_name, '') AS name, m.booker_email AS email
    FROM meetings m
    WHERE m.client_id = ${clientId} AND m.brand = ${brand} AND m.source = 'booking' AND m.booker_email IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM contacts k WHERE k.brand = ${brand} AND k.email = m.booker_email)
    ORDER BY m.booker_email, m.created_at DESC`
}
