import { ValidationError } from './errors'
import { headers } from 'next/headers'
import { brandList, defaultBrand, isSetupDone, type Brand } from './brands-config'

// Brands served by this one app (from the database). The brand is picked from the request's host; unknown hosts get the default.

export type { Brand }
export type BrandKey = string

/** Every brand, archived ones included: their meetings still show, sync and send reminders. */
export const brandKeys = () => brandList().map((b) => b.key)
/** A brand by key; an unknown key falls back to the default brand. */
export const brand = (k: BrandKey): Brand => brandList().find((b) => b.key === k) ?? defaultBrand()
/** Refuses new meetings and booking pages on an archived brand. */
export function assertActive(k: BrandKey) {
  if (brand(k).archived) throw new ValidationError({ form: `${brand(k).name} is archived: new meetings and booking pages go on ${defaultBrand().name} (${defaultBrand().url}).` })
}
export const baseUrl = (b: BrandKey) => brand(b).url
export const assetUrl = (file: string) => `/brands/${file}`

export function brandForHost(host: string | null | undefined): BrandKey {
  // archived brands still own their host, so old links keep working
  return (brandList().find((b) => new URL(b.url).host === host?.toLowerCase()) ?? defaultBrand()).key
}

/** Brand of a request. Prefers x-forwarded-host: Caddy sets it, and Next keeps it when rendering a server action's redirect internally via localhost. */
export const brandOf = (h: Headers) => brandForHost(h.get('x-forwarded-host') ?? h.get('host'))

/** The origin a request was made on, as the browser sees it (Caddy sets the x-forwarded headers). For setup, before any brand exists. */
export function originOf(h: Headers, fallbackProto = 'http'): string {
  const proto = (h.get('x-forwarded-proto') ?? fallbackProto).split(',')[0].trim().replace(/:$/, '')
  return `${proto === 'https' ? 'https' : 'http'}://${h.get('x-forwarded-host') ?? h.get('host')}`
}

/** Where Google sends the browser back to: the brand's URL, or during setup (no brand yet) the address the wizard runs on. */
export const authOrigin = (h: Headers, fallbackProto = 'http') => (isSetupDone() ? baseUrl(brandOf(h)) : originOf(h, fallbackProto))

/** Brand of the current request (server components and actions). */
export async function requestBrand(): Promise<BrandKey> {
  return brandOf(await headers())
}

/** A brand with an owner is open to that account only; the others to everyone who can sign in. */
export const canUseBrand = (email: string, b: BrandKey) => {
  const owner = brand(b).owner
  return !owner || email.toLowerCase() === owner
}

/** Sender of automated mail: the site's no-reply alias under the site's name, else `fallback`. Gmail falls back to the primary address when the alias isn't set up. */
export function noReplyFor(b: BrandKey, fallback: { email: string; name: string }) {
  const a = brand(b).noReply
  return a ? { email: a, name: brand(b).name } : fallback
}

/** Invite sender: `<local part>@<brand sender domain>`; Gmail falls back to the primary address when that alias isn't set up. */
export function senderFor(b: BrandKey, primary: string) {
  const d = brand(b).senderDomain
  return d ? `${primary.split('@')[0]}@${d}` : primary
}
