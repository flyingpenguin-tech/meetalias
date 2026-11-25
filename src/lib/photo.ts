import { sql } from './db'
import { ValidationError } from './errors'
import { LIMITS } from './limits'

// Profile photos live in Postgres (the app's filesystem is read-only) and are served from our own domain,
// so booking pages never send visitors to Google and the CSP stays img-src 'self'.

export const MAX_PHOTO_BYTES = LIMITS.MAX_IMAGE_KB * 1024
export const TOO_LARGE = `The image is too large (${LIMITS.MAX_IMAGE_KB} KB at most).`

/** The image type from the file's first bytes; never trust the name or the browser's type. */
export function sniffImage(b: Uint8Array): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return 'image/webp'
  return null
}

/** URL of a user's photo, or null; `version` is null when they have none. */
export const photoUrl = (userId: number, version: number | null | undefined) => (version ? `/api/photo/${userId}?v=${version}` : null)

export async function savePhoto(userId: number, bytes: Uint8Array) {
  if (!bytes.length) throw new ValidationError({ photo: 'Choose an image.' })
  if (bytes.length > MAX_PHOTO_BYTES) throw new ValidationError({ photo: TOO_LARGE })
  const type = sniffImage(bytes)
  if (!type) throw new ValidationError({ photo: 'Use a JPEG, PNG or WebP image.' })
  await sql`UPDATE users SET photo = ${Buffer.from(bytes)}, photo_type = ${type}, photo_version = photo_version + 1 WHERE id = ${userId}`
}

export async function removePhoto(userId: number) {
  await sql`UPDATE users SET photo = NULL, photo_type = NULL, photo_version = photo_version + 1 WHERE id = ${userId}`
}

/** Google's account photos are only ever on googleusercontent.com; anything else is refused (no fetching arbitrary URLs). */
export function googlePhotoSource(picture: string | null): string | null {
  if (!picture) return null
  try {
    const u = new URL(picture)
    if (u.protocol !== 'https:' || !(u.hostname === 'googleusercontent.com' || u.hostname.endsWith('.googleusercontent.com'))) return null
    // ask for a 256 px square instead of the default 96 px
    return u.href.replace(/=s\d+(-c)?$/, '') + '=s256-c'
  } catch {
    return null
  }
}

/** Copies the Google account photo into the app, once; it isn't loaded live from Google. */
export async function photoFromGoogle(userId: number, fetcher: typeof fetch = fetch) {
  const [u] = await sql<{ googlePicture: string | null }[]>`SELECT google_picture FROM users WHERE id = ${userId}`
  const src = googlePhotoSource(u?.googlePicture ?? null)
  if (!src) throw new ValidationError({ photo: 'Your Google account has no photo we can use. Sign out and in again if you just added one.' })
  const res = await fetcher(src, { redirect: 'error', signal: AbortSignal.timeout(10_000) })
  if (!res.ok) throw new ValidationError({ photo: 'Google didn’t send the photo. Try again later.' })
  await savePhoto(userId, new Uint8Array(await res.arrayBuffer()))
}

/** Removed people's photos are kept (restoring brings them back) but no longer served. */
export async function getPhoto(userId: number): Promise<{ bytes: Buffer; type: string; version: number } | null> {
  const [p] = await sql<{ photo: Buffer; photoType: string; photoVersion: number }[]>`
    SELECT photo, photo_type, photo_version FROM users WHERE id = ${userId} AND photo IS NOT NULL AND removed_at IS NULL`
  return p ? { bytes: p.photo, type: p.photoType, version: p.photoVersion } : null
}
