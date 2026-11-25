import { notFound } from 'next/navigation'
import { toId, ValidationError } from '@/lib/errors'
import { ProviderAuthError } from '@/lib/provider'
import { GOOGLE_LOST } from './notices'

// Helpers shared by the server actions. Not a 'use server' file: nothing here may be callable from the browser.

export type FormState = { errors: Record<string, string>; values: Record<string, string> }

/** Bound ids come back from the browser, so they are untrusted input like any form field. */
export function idOf(v: unknown): number {
  return toId(v) ?? notFound()
}

export const field = (fd: FormData, k: string) => String(fd.get(k) ?? '')

/** Runs a service call; validation and lost-Google errors become form errors. */
export async function attempt<T>(values: Record<string, string>, fn: () => Promise<T>): Promise<{ ok: T } | FormState> {
  try {
    return { ok: await fn() }
  } catch (e) {
    if (e instanceof ValidationError) return { errors: e.fields, values }
    if (e instanceof ProviderAuthError) return { errors: { form: GOOGLE_LOST }, values }
    throw e
  }
}
