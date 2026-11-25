'use server'

import { revalidatePath } from 'next/cache'
import { notFound } from 'next/navigation'
import { removeUser, requireAdmin, requireUser, restoreUser, setAdmin, signOutEverywhere } from '@/lib/session'
import { saveDetails, saveProfile } from '@/lib/settings'
import { ValidationError } from '@/lib/errors'
import { MAX_PHOTO_BYTES, photoFromGoogle, removePhoto, savePhoto, TOO_LARGE } from '@/lib/photo'
import { attempt, field, idOf, type FormState } from '../form'

export async function saveProfileAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser()
  const values = { timezone: field(fd, 'timezone'), digest: field(fd, 'digest'), digestAt: field(fd, 'digestAt') }
  const r = await attempt(values, () => saveProfile(user.id, { timezone: values.timezone, digest: values.digest === 'on', digestAt: values.digestAt }))
  if (!('ok' in r)) return r
  revalidatePath('/', 'layout') // times on every page follow the timezone
  return { errors: {}, values: { ...values, saved: String(Date.now()) } }
}

export async function saveDetailsAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser()
  const values = { name: field(fd, 'name'), headline: field(fd, 'headline') }
  const r = await attempt(values, () => saveDetails(user.id, values))
  if (!('ok' in r)) return r
  revalidatePath('/', 'layout')
  return { errors: {}, values: { ...values, saved: String(Date.now()) } }
}

// --- profile photo ---

/** `intent`: upload (with a `photo` file, already cropped and resized in the browser), google or remove. */
export async function photoAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser()
  const intent = field(fd, 'intent')
  const file = fd.get('photo')
  const r = await attempt({}, async () => {
    if (intent === 'remove') return removePhoto(user.id)
    if (intent === 'google') return photoFromGoogle(user.id)
    if (!(file instanceof File) || file.size > MAX_PHOTO_BYTES) throw new ValidationError({ photo: TOO_LARGE })
    return savePhoto(user.id, new Uint8Array(await file.arrayBuffer()))
  })
  if (!('ok' in r)) return r
  revalidatePath('/', 'layout') // the photo shows in the header on every page
  return { errors: {}, values: { saved: String(Date.now()) } }
}

// --- people (admins) ---

export async function signOutUserAction(rawId: number) {
  await requireAdmin()
  await signOutEverywhere(idOf(rawId))
  revalidatePath('/settings')
}

export async function removeUserAction(rawId: number) {
  const user = await requireAdmin()
  const id = idOf(rawId)
  if (id === user.id) notFound() // can't lock yourself out
  await removeUser(id)
  revalidatePath('/', 'layout')
}

export async function setAdminAction(rawId: number, on: boolean) {
  await requireAdmin()
  await setAdmin(idOf(rawId), on)
  revalidatePath('/', 'layout')
}

export async function restoreUserAction(rawId: number) {
  await requireAdmin()
  await restoreUser(idOf(rawId))
  revalidatePath('/', 'layout')
}
