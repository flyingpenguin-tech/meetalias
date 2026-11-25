'use server'

import { revalidatePath } from 'next/cache'
import { requireUser } from '@/lib/session'
import { deleteMeetingType, saveHours, saveMeetingType, savePage } from '@/lib/settings'
import { attempt, field, idOf, type FormState } from '../form'

// booking settings: hours, booking pages, meeting types

export async function saveHoursAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser()
  const values = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((d) => [`day${d}`, field(fd, `day${d}`)]))
  const r = await attempt(values, () => saveHours(user.id, user.brand, Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((d) => [d, values[`day${d}`]]))))
  if (!('ok' in r)) return r
  revalidatePath('/settings')
  return { errors: {}, values: { ...values, saved: String(Date.now()) } }
}

export async function savePageAction(rawId: number, _: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser()
  const values = { title: field(fd, 'title'), intro: field(fd, 'intro') }
  const r = await attempt(values, () => savePage(user.id, user.brand, idOf(rawId), values))
  if (!('ok' in r)) return r
  revalidatePath('/settings')
  return { errors: {}, values: { ...values, saved: String(Date.now()) } }
}

export async function saveTypeAction(rawId: number | null, _: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser()
  const id = rawId === null ? null : idOf(rawId)
  const values = Object.fromEntries(['page', 'name', 'slug', 'durationMin', 'bufferMin', 'minNoticeHours', 'horizonDays', 'active'].map((k) => [k, field(fd, k)]))
  const r = await attempt(values, () =>
    saveMeetingType(user.id, user.brand, id, {
      page: values.page,
      name: values.name,
      slug: values.slug,
      durationMin: Number(values.durationMin),
      bufferMin: Number(values.bufferMin),
      minNoticeMin: Math.round(Number(values.minNoticeHours) * 60),
      horizonDays: Number(values.horizonDays),
      active: values.active === 'on',
    }),
  )
  if (!('ok' in r)) return r
  revalidatePath('/settings')
  return id ? { errors: {}, values: { ...values, saved: String(Date.now()) } } : { errors: {}, values: { saved: String(Date.now()) } }
}

export async function deleteTypeAction(rawId: number) {
  const user = await requireUser()
  await deleteMeetingType(user.id, user.brand, idOf(rawId))
  revalidatePath('/settings')
}
