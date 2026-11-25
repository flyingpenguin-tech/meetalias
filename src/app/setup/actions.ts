'use server'

import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { originOf } from '@/lib/brand'
import { createBrand } from '@/lib/brands-db'
import { ValidationError } from '@/lib/errors'
import { install } from '@/lib/install'
import { sql } from '@/lib/db'
import { isWizard, refreshSetupDone, WIZARD_COOKIE } from '@/lib/setup'
import { startTestSignIn } from './test-sign-in'
import type { FormState } from '../actions'

const field = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim()

async function requireWizard() {
  if (!isWizard((await cookies()).get(WIZARD_COOKIE)?.value)) throw new ValidationError({ form: 'This setup session has expired. Ask for a new setup link.' })
}

export async function setupGoogleAction(_: FormState, fd: FormData): Promise<FormState> {
  try {
    await requireWizard()
    if (await install()) throw new ValidationError({ form: 'This site is already connected.' })
  } catch (e) {
    if (e instanceof ValidationError) return { errors: e.fields, values: {} }
    throw e
  }
  return startTestSignIn('setup', fd.get('provider') === 'microsoft' ? 'microsoft' : 'google', fd)
}

/** Last step: the first brand, on the address the wizard runs on. Then the site is set up. */
export async function setupBrandAction(_: FormState, fd: FormData): Promise<FormState> {
  const values = { name: field(fd, 'name'), color: field(fd, 'color'), senderDomain: field(fd, 'senderDomain') }
  try {
    await requireWizard()
    if (!(await install())) throw new ValidationError({ form: 'Connect Google or Microsoft first.' })
    const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM brands`
    if (n) throw new ValidationError({ form: 'The site already has a brand.' })
    const h = await headers()
    await createBrand({ ...values, url: originOf(h, h.get('x-forwarded-proto') ?? 'http') })
  } catch (e) {
    if (e instanceof ValidationError) return { errors: e.fields, values }
    throw e
  }
  await refreshSetupDone()
  await sql`DELETE FROM setup_token`
  ;(await cookies()).delete(WIZARD_COOKIE)
  redirect('/')
}
