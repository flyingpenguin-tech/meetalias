import { sql } from './db'
import { assertActive, type BrandKey } from './brand'
import { ValidationError } from './errors'
import { SLUG_RE } from './slugify'
import { isValidTimeZone } from './time'
import { parseRanges, type HoursRange } from './slots'
import { count, planLimit } from './plan'

export type MeetingType = {
  id: number
  userId: number
  brand: BrandKey
  pageId: number | null
  name: string
  slug: string
  durationMin: number
  bufferMin: number
  minNoticeMin: number
  horizonDays: number
  active: boolean
}

/** Handles that would clash with app routes. */
export const RESERVED_HANDLES = new Set(['m', 'b', 'brands', 'api', 'login', 'logout', 'settings', 'profile', 'clients', 'new', 'meetings', 'admin', 'static', 'public', 'favicon.ico', 'robots.txt', '_next', 'setup'])

export async function getSettings(userId: number, brand: BrandKey) {
  const [user] = await sql<{ timezone: string; digest: boolean; digestAt: string }[]>`SELECT timezone, digest, digest_at FROM users WHERE id = ${userId}`
  const pages = await sql<{ id: number; handle: string; title: string; intro: string }[]>`SELECT id, handle, title, intro FROM booking_pages WHERE user_id = ${userId} AND brand = ${brand} ORDER BY handle`
  const hours = await sql<HoursRange[]>`
    SELECT weekday, start_min, end_min FROM availability WHERE user_id = ${userId} AND brand = ${brand} ORDER BY weekday, start_min`
  const types = await sql<MeetingType[]>`SELECT * FROM meeting_types WHERE user_id = ${userId} AND brand = ${brand} ORDER BY duration_min, name`
  return { timezone: user.timezone, digest: user.digest, digestAt: user.digestAt, pages, hours, types }
}

export async function getProfile(userId: number) {
  const [u] = await sql<{ name: string; headline: string; timezone: string; digest: boolean; digestAt: string }[]>`
    SELECT name, headline, timezone, digest, digest_at FROM users WHERE id = ${userId}`
  return u
}

/** Name and headline shown on booking pages and in invites. A saved name is kept over the one from Google. */
export async function saveDetails(userId: number, input: { name: string; headline: string }) {
  const name = input.name.replace(/\s+/g, ' ').trim()
  const headline = input.headline.replace(/\s+/g, ' ').trim()
  const f: Record<string, string> = {}
  if (!name) f.name = 'Enter your name.'
  else if (name.length > 100) f.name = 'Max 100 characters.'
  if (headline.length > 120) f.headline = 'Max 120 characters.'
  if (Object.keys(f).length) throw new ValidationError(f)
  await sql`UPDATE users SET name = ${name}, name_custom = true, headline = ${headline} WHERE id = ${userId}`
}

/** `digestAt`: local time of the morning email, "HH:MM". */
export async function saveProfile(userId: number, input: { timezone: string; digest: boolean; digestAt?: string }) {
  const digestAt = input.digestAt || '07:30'
  const f: Record<string, string> = {}
  if (!isValidTimeZone(input.timezone)) f.timezone = 'Unknown timezone.'
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(digestAt)) f.digestAt = 'Use a time like 07:30.'
  if (Object.keys(f).length) throw new ValidationError(f)
  await sql`UPDATE users SET timezone = ${input.timezone}, digest = ${input.digest}, digest_at = ${digestAt} WHERE id = ${userId}`
}

/** The booking page's heading and intro text, shown to visitors. */
export async function savePage(userId: number, brand: BrandKey, pageId: number, input: { title: string; intro: string }) {
  const title = input.title.replace(/\s+/g, ' ').trim()
  const intro = input.intro.replace(/\r\n?/g, '\n').trim()
  const f: Record<string, string> = {}
  if (title.length > 100) f.title = 'Max 100 characters.'
  if (intro.length > 1000) f.intro = 'Max 1000 characters.'
  if (Object.keys(f).length) throw new ValidationError(f)
  const [row] = await sql`UPDATE booking_pages SET title = ${title}, intro = ${intro} WHERE id = ${pageId} AND user_id = ${userId} AND brand = ${brand} RETURNING id`
  if (!row) throw new ValidationError({ title: 'Booking page not found.' })
}

/** Replaces the weekly hours. `byWeekday[1]` = Monday's ranges as text, e.g. "09:00-12:00, 13:00-17:00". */
export async function saveHours(userId: number, brand: BrandKey, byWeekday: Record<number, string>) {
  const rows: HoursRange[] = []
  const f: Record<string, string> = {}
  for (let d = 1; d <= 7; d++) {
    try {
      const ranges = parseRanges(byWeekday[d] ?? '').sort((a, b) => a.startMin - b.startMin)
      if (ranges.some((r, i) => i > 0 && r.startMin < ranges[i - 1].endMin)) throw new Error('Ranges overlap.')
      rows.push(...ranges.map((r) => ({ weekday: d, ...r })))
    } catch (e) {
      f[`day${d}`] = (e as Error).message
    }
  }
  if (Object.keys(f).length) throw new ValidationError(f)
  await sql.begin(async (tx) => {
    await tx`DELETE FROM availability WHERE user_id = ${userId} AND brand = ${brand}`
    for (const r of rows) {
      await tx`INSERT INTO availability (user_id, brand, weekday, start_min, end_min) VALUES (${userId}, ${brand}, ${r.weekday}, ${r.startMin}, ${r.endMin})`
    }
  })
}

/** `page` is the booking page's handle: the type is booked at /<page>/<slug>. */
export type MeetingTypeInput = Omit<MeetingType, 'id' | 'userId' | 'brand' | 'pageId'> & { page: string }

/** Deletes a meeting type, and its booking page if no other type uses it. Meetings already booked stay. */
export async function deleteMeetingType(userId: number, brand: BrandKey, id: number) {
  await sql.begin(async (tx) => {
    await tx`DELETE FROM meeting_types WHERE id = ${id} AND user_id = ${userId} AND brand = ${brand}`
    await tx`DELETE FROM booking_pages p WHERE user_id = ${userId} AND brand = ${brand} AND NOT EXISTS (SELECT 1 FROM meeting_types t WHERE t.page_id = p.id)`
  })
}

export async function saveMeetingType(userId: number, brand: BrandKey, id: number | null, input: MeetingTypeInput): Promise<MeetingType> {
  assertActive(brand)
  const t = { ...input, name: input.name.trim(), slug: input.slug.trim().toLowerCase(), page: input.page.trim().toLowerCase() }
  const f: Record<string, string> = {}
  if (!SLUG_RE.test(t.page) || t.page.length < 2 || t.page.length > 40) f.page = 'Use 2–40 lowercase letters, numbers and dashes.'
  else if (RESERVED_HANDLES.has(t.page)) f.page = `“${t.page}” is reserved, pick another.`
  if (!t.name || t.name.length > 100) f.name = 'Name is required (max 100 characters).'
  if (!SLUG_RE.test(t.slug) || t.slug.length > 40) f.slug = 'Use lowercase letters, numbers and dashes.'
  if (!Number.isInteger(t.durationMin) || t.durationMin < 5 || t.durationMin > 600) f.durationMin = 'Duration must be 5–600 minutes.'
  if (!Number.isInteger(t.bufferMin) || t.bufferMin < 0 || t.bufferMin > 240) f.bufferMin = 'Buffer must be 0–240 minutes.'
  if (!Number.isInteger(t.minNoticeMin) || t.minNoticeMin < 0 || t.minNoticeMin > 60 * 24 * 60) f.minNoticeMin = 'Minimum notice must be 0–1440 hours.'
  if (!Number.isInteger(t.horizonDays) || t.horizonDays < 1 || t.horizonDays > 365) f.horizonDays = 'Booking window must be 1–365 days.'
  if (Object.keys(f).length) throw new ValidationError(f)
  try {
    return await sql.begin(async (tx) => {
      const [page] = await tx<{ id: number; userId: number }[]>`
        INSERT INTO booking_pages (user_id, brand, handle) VALUES (${userId}, ${brand}, ${t.page})
        ON CONFLICT (brand, handle) DO UPDATE SET handle = EXCLUDED.handle RETURNING id, user_id`
      if (page.userId !== userId) throw new ValidationError({ page: `“${t.page}” is already taken.` })
      const [row] = id
        ? await tx<MeetingType[]>`
            UPDATE meeting_types SET page_id = ${page.id}, name = ${t.name}, slug = ${t.slug}, duration_min = ${t.durationMin}, buffer_min = ${t.bufferMin},
              min_notice_min = ${t.minNoticeMin}, horizon_days = ${t.horizonDays}, active = ${t.active}
            WHERE id = ${id} AND user_id = ${userId} AND brand = ${brand} RETURNING *`
        : await tx<MeetingType[]>`
            INSERT INTO meeting_types (user_id, brand, page_id, name, slug, duration_min, buffer_min, min_notice_min, horizon_days, active)
            VALUES (${userId}, ${brand}, ${page.id}, ${t.name}, ${t.slug}, ${t.durationMin}, ${t.bufferMin}, ${t.minNoticeMin}, ${t.horizonDays}, ${t.active})
            RETURNING *`
      if (!row) throw new ValidationError({ name: 'Meeting type not found.' })
      // a page lives while a type uses it, so renaming a type's page frees the old handle
      await tx`DELETE FROM booking_pages p WHERE user_id = ${userId} AND brand = ${brand} AND NOT EXISTS (SELECT 1 FROM meeting_types t WHERE t.page_id = p.id)`
      const max = planLimit('MAX_PAGES')
      if (max) {
        const [{ n }] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM booking_pages WHERE user_id = ${userId}`
        if (n > max) throw new ValidationError({ page: `Your plan includes ${count(max, 'booking page')} per person. Add this type to ${max === 1 ? 'your page' : 'one of your pages'}, or contact us for more.` })
      }
      return row
    })
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new ValidationError({ slug: `“${t.page}” already has a meeting type with link “${t.slug}”.` })
    throw e
  }
}
