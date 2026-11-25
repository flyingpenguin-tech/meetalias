'use server'

import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { allow, clientIp } from '@/lib/ratelimit'
import { requestBrand } from '@/lib/brand'
import { cancelBooking, confirmBooking, holdByToken, requestBooking, rescheduleBooking, SlotTakenError, UNAVAILABLE } from '@/lib/booking'
import { NotFoundError, ValidationError } from '@/lib/errors'
import type { FormState } from './actions'
import { LIMITS } from '@/lib/limits'

// Public actions: no login. Only the signed token (or a free slot) gives access.

const field = (fd: FormData, k: string) => String(fd.get(k) ?? '').slice(0, 4000)
const TOO_MANY = 'Too many bookings from your network. Please try again in an hour or contact us by email.'
const TOO_MANY_CHANGES = 'Too many changes from your network. Please try again in an hour or contact the organizer.'

async function attempt<T>(values: Record<string, string>, fn: () => Promise<T>): Promise<{ ok: T } | FormState> {
  try {
    return { ok: await fn() }
  } catch (e) {
    if (e instanceof ValidationError) return { errors: e.fields, values }
    if (e instanceof SlotTakenError) return { errors: { form: e.message, slotTaken: '1' }, values }
    if (e instanceof NotFoundError) return { errors: { form: 'This booking link is not valid.' }, values }
    console.error('public booking action failed', e)
    return { errors: { form: UNAVAILABLE }, values }
  }
}

export async function bookAction(handle: string, typeSlug: string, _: FormState, fd: FormData): Promise<FormState> {
  const values = Object.fromEntries(['start', 'name', 'email', 'company', 'note', 'timezone'].map((k) => [k, field(fd, k)]))
  const { name, email, company, note, timezone } = values
  // honeypot: hidden from people, bots fill every field
  if (field(fd, 'website')) return { errors: { form: UNAVAILABLE }, values }
  if (!allow(`book:${clientIp(await headers())}`, LIMITS.BOOKING_ATTEMPTS_PER_HOUR, 3600_000)) return { errors: { form: TOO_MANY }, values }
  const brand = await requestBrand()
  const r = await attempt(values, () => requestBooking(brand, handle, typeSlug, { start: new Date(values.start), name, email, company, note, timezone }))
  if (!('ok' in r)) return r
  redirect(`/${handle}/${typeSlug}?sent=1`)
}

/** The booker clicked the emailed link and pressed Confirm (a button, so mail scanners opening the link don't book). */
export async function confirmAction(token: string, _: FormState): Promise<FormState> {
  const values = {}
  if (!allow(`change:${clientIp(await headers())}`, LIMITS.BOOKING_CHANGES_PER_HOUR, 3600_000)) return { errors: { form: TOO_MANY_CHANGES }, values }
  const hold = await holdByToken(token)
  if (!hold) return { errors: { form: 'This link has expired or was already used. If you confirmed, your invitation is in your inbox.' }, values }
  const r = await attempt(values, () => confirmBooking(hold.id))
  if (!('ok' in r)) return r
  redirect(`/b/${r.ok.token}?booked=1`)
}

export async function rescheduleAction(token: string, _: FormState, fd: FormData): Promise<FormState> {
  const values = { start: field(fd, 'start') }
  if (!allow(`change:${clientIp(await headers())}`, LIMITS.BOOKING_CHANGES_PER_HOUR, 3600_000)) return { errors: { form: TOO_MANY_CHANGES }, values }
  const r = await attempt(values, () => rescheduleBooking(token, new Date(values.start)))
  if (!('ok' in r)) return r
  redirect(`/b/${token}?rescheduled=1`)
}

export async function cancelBookingAction(token: string, _: FormState, fd: FormData): Promise<FormState> {
  const values = { reason: field(fd, 'reason') }
  if (!allow(`change:${clientIp(await headers())}`, LIMITS.BOOKING_CHANGES_PER_HOUR, 3600_000)) return { errors: { form: TOO_MANY_CHANGES }, values }
  const r = await attempt(values, () => cancelBooking(token, values.reason))
  if (!('ok' in r)) return r
  redirect(`/b/${token}?cancelled=1`)
}
