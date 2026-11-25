'use server'

import { notFound, redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { requireUser } from '@/lib/session'
import { cancelMeeting, createInstantMeeting, createMeeting, deleteCancelledMeetings, deleteMeeting, endMeetingNow, parseAttendees, updateMeeting, ValidationError, type MeetingInput } from '@/lib/meetings'
import { toId } from '@/lib/errors'
import { ProviderAuthError } from '@/lib/provider'
import { zonedToUtc } from '@/lib/time'
import type { Repeat } from '@/lib/recurrence'
import { deleteTemplate, saveTemplate } from '@/lib/templates'
import { confirmBooking, discardHold, ownHold } from '@/lib/booking'
import { brandKeys, canUseBrand } from '@/lib/brand'
import { attempt, field, idOf, type FormState } from './form'

export type { FormState }

// Meetings, holds and templates. Other features keep their actions next to their pages (clients/, settings/, profile/, admin/).

/** Form value of the Repeats select → rule; '1'/'2' are the original weekly values. */
const REPEATS: Record<string, Omit<Repeat, 'count'>> = { daily: { freq: 'daily', every: 1 }, '1': { freq: 'weekly', every: 1 }, '2': { freq: 'weekly', every: 2 } }

function read(fd: FormData): { input: MeetingInput; values: Record<string, string> } {
  const values = Object.fromEntries(
    ['title', 'description', 'start', 'duration', 'attendees', 'slug', 'timezone', 'clientId', 'repeat', 'count'].map((k) => [k, String(fd.get(k) ?? '')]),
  )
  return {
    values,
    input: {
      title: values.title,
      description: values.description,
      start: zonedToUtc(values.start, values.timezone),
      durationMin: Number(values.duration),
      timezone: values.timezone,
      attendees: parseAttendees(values.attendees),
      clientId: toId(values.clientId),
      repeat: REPEATS[values.repeat] ? { ...REPEATS[values.repeat], count: values.count.trim() ? Number(values.count) : null } : null,
    },
  }
}

const done = (id: number, emailError: string | null, notice: 'created' | 'updated' | 'cancelled' | 'booked') => {
  if (emailError) console.error(`meeting ${id}: ${emailError}`)
  redirect(`/meetings/${id}?${new URLSearchParams(emailError ? { warn: 'email' } : { notice })}`)
}


export async function createAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser()
  const { input, values } = read(fd)
  const r = await attempt(values, () => createMeeting(user, { ...input, slug: values.slug }))
  if (!('ok' in r)) return r
  return done(r.ok.meeting.id, r.ok.emailError, 'created')
}

export async function updateAction(rawId: number, _: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser()
  const id = idOf(rawId)
  const { input, values } = read(fd)
  const r = await attempt(values, () => updateMeeting(user, id, input))
  if (!('ok' in r)) return r
  return done(r.ok.meeting.id, r.ok.emailError, 'updated')
}

export async function cancelAction(rawId: number) {
  const user = await requireUser()
  const id = idOf(rawId)
  let r
  try {
    r = await cancelMeeting(user, id)
  } catch (e) {
    if (e instanceof ProviderAuthError) redirect(`/meetings/${id}?warn=google`)
    throw e
  }
  done(r.meeting.id, r.emailError, 'cancelled')
}

export async function instantMeetingAction(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser()
  const values = { slug: field(fd, 'slug') }
  const r = await attempt(values, () => createInstantMeeting(user, undefined, undefined, values.slug))
  if (!('ok' in r)) return r
  redirect(`/meetings/${r.ok.meeting.id}?notice=instant`)
}

export async function endNowAction(rawId: number) {
  const user = await requireUser()
  const id = idOf(rawId)
  try {
    await endMeetingNow(user, id)
  } catch (e) {
    if (e instanceof ProviderAuthError) redirect(`/meetings/${id}?warn=google`)
    if (e instanceof ValidationError) redirect(`/meetings/${id}`) // it ended or moved meanwhile: the page shows how it is now
    throw e
  }
  redirect(`/meetings/${id}?notice=ended`)
}

export async function deleteAction(rawId: number) {
  const user = await requireUser()
  const id = idOf(rawId)
  let r
  try {
    r = await deleteMeeting(user, id)
  } catch (e) {
    if (e instanceof ProviderAuthError) redirect(`/meetings/${id}?warn=google`)
    throw e
  }
  if (r.emailError) console.error(`meeting ${id}: ${r.emailError}`)
  revalidatePath('/')
  redirect('/?notice=deleted')
}

/** `scope`: the list's site and employee filters, as the page had them; checked again here. */
export async function deleteCancelledAction(scope: { site?: string; organizer?: string }) {
  const user = await requireUser()
  const sites = brandKeys().filter((b) => canUseBrand(user.email, b))
  const site = sites.find((b) => b === scope?.site)
  await deleteCancelledMeetings(user, { brands: site ? [site] : sites, organizerId: toId(scope?.organizer) ?? undefined })
  revalidatePath('/')
  redirect('/?notice=cleared')
}

// --- bookings waiting for the booker's email confirmation ---

/** The organizer confirms for the booker (e.g. the email never arrived): invites go out as if they'd clicked. */
export async function confirmHoldAction(rawId: number, _: FormState): Promise<FormState> {
  const user = await requireUser()
  const id = idOf(rawId)
  if (!(await ownHold(user, id))) notFound()
  const r = await attempt({}, () => confirmBooking(id, undefined, undefined, { byHost: true }))
  if (!('ok' in r)) return r
  done(r.ok.meeting.id, r.ok.emailError, 'booked')
  return { errors: {}, values: {} }
}

export async function discardHoldAction(rawId: number) {
  await discardHold(await requireUser(), idOf(rawId))
  revalidatePath('/')
}

// --- templates ---

export async function saveTemplateAction(rawId: number, _: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser()
  const values = { name: field(fd, 'name') }
  const r = await attempt(values, () => saveTemplate(user, idOf(rawId), values.name))
  if (!('ok' in r)) return r
  revalidatePath('/new')
  return { errors: {}, values: { name: '', saved: r.ok.name } }
}

export async function deleteTemplateAction(rawId: number) {
  const { brand } = await requireUser()
  await deleteTemplate(brand, idOf(rawId))
  revalidatePath('/new')
}
