import { randomBytes } from 'node:crypto'
import { sql } from './db'
import { slugify } from './slugify'

export { slugify }

export async function isSlugTaken(slug: string): Promise<boolean> {
  const [row] = await sql`SELECT 1 FROM meetings WHERE slug = ${slug}`
  return !!row
}

const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789' // no look-alikes (l/1, o/0)

/** A free slug based on `text` with a random ending (`acme-weekly-k3f9`), so Meet links can't be found by guessing. */
export async function suggestSlug(text: string): Promise<string> {
  const base = slugify(text) || 'meeting'
  for (;;) {
    const slug = `${base}-${[...randomBytes(4)].map((b) => ALPHABET[b % 32]).join('')}`
    if (!(await isSlugTaken(slug))) return slug
  }
}
