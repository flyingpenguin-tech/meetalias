'use server'

import { notFound } from 'next/navigation'
import { headers } from 'next/headers'
import { revalidatePath } from 'next/cache'
import { install } from '@/lib/install'
import { requireAdmin } from '@/lib/session'
import { ValidationError } from '@/lib/errors'
import { MAX_PHOTO_BYTES, TOO_LARGE } from '@/lib/photo'
import { addBrand, deleteBrand, removeLogo, setArchived, setLogo, updateBrand, verifyBrand } from '@/lib/brands-db'
import { sql } from '@/lib/db'
import { originOf } from '@/lib/brand'
import { startTestSignIn } from '../setup/test-sign-in'
import { attempt, field, type FormState } from '../form'

/** Any brand in the database, live or still waiting for DNS. */
async function brandKeyOf(raw: unknown): Promise<string> {
  const [b] = await sql<{ key: string }[]>`SELECT key FROM brands WHERE key = ${String(raw)}`
  return b ? b.key : notFound()
}

/** Name, colour and senders; the brand's key and domain are never read from the form. */
export async function saveBrandAction(rawKey: string, _: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin()
  const key = await brandKeyOf(rawKey)
  const values = { name: field(fd, 'name'), color: field(fd, 'color'), senderDomain: field(fd, 'senderDomain'), noReply: field(fd, 'noReply'), owner: field(fd, 'owner') }
  const r = await attempt(values, () => updateBrand(key, values))
  if (!('ok' in r)) return r
  revalidatePath('/', 'layout')
  return { errors: {}, values: { ...values, saved: String(Date.now()) } }
}

/** `intent`: upload (a `logo` file, `wordmark` when it shows the name) or remove. */
export async function brandLogoAction(rawKey: string, _: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin()
  const key = await brandKeyOf(rawKey)
  const file = fd.get('logo')
  const r = await attempt({}, async () => {
    if (field(fd, 'intent') === 'remove') return removeLogo(key)
    if (!(file instanceof File) || file.size > MAX_PHOTO_BYTES) throw new ValidationError({ logo: TOO_LARGE })
    return setLogo(key, new Uint8Array(await file.arrayBuffer()), fd.get('wordmark') === 'on')
  })
  if (!('ok' in r)) return r
  revalidatePath('/', 'layout')
  return { errors: {}, values: { saved: String(Date.now()) } }
}

/** New Google credentials: saved only after the admin's test sign-in with them passes. */
export async function rotateGoogleAction(_: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin()
  return startTestSignIn('rotate', (await install())?.provider ?? 'google', fd)
}

/** A new brand on its own domain; it waits for DNS before it goes live. */
export async function addBrandAction(_: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin()
  const values = { name: field(fd, 'name'), domain: field(fd, 'domain'), color: field(fd, 'color') }
  const r = await attempt(values, async () => addBrand(values, originOf(await headers())))
  if (!('ok' in r)) return r
  revalidatePath('/admin/brands')
  return { errors: {}, values: { name: '', domain: '', color: values.color, saved: String(Date.now()) } }
}

/** The Verify button: DNS, then HTTPS. Each step that passes is kept, so the page shows how far it got. */
export async function verifyBrandAction(rawKey: string, _: FormState): Promise<FormState> {
  await requireAdmin()
  const key = await brandKeyOf(rawKey)
  const h = await headers()
  const r = await attempt({}, () => verifyBrand(key, h.get('x-forwarded-host') ?? h.get('host') ?? ''))
  revalidatePath('/', 'layout')
  return 'ok' in r ? { errors: {}, values: { saved: String(Date.now()) } } : r
}

export async function deleteBrandAction(rawKey: string) {
  await requireAdmin()
  await deleteBrand(await brandKeyOf(rawKey))
  revalidatePath('/admin/brands')
}

export async function archiveBrandAction(rawKey: string, archived: boolean) {
  await requireAdmin()
  await setArchived(await brandKeyOf(rawKey), archived)
  revalidatePath('/', 'layout')
}
