import { randomBytes } from 'node:crypto'
import { promises as dns } from 'node:dns'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { sql } from './db'
import { brandsFile, readBrands, setBrandCache, type Brand } from './brands-config'
import { sign } from './crypto'
import { MAX_PHOTO_BYTES, sniffImage, TOO_LARGE } from './photo'
import { ValidationError } from './errors'
import { slugify } from './slugify'
import { count, planLimit } from './plan'

// Brands in the database: loading them into the cache, the one-time import of a brands file, and admin edits.

type Row = {
  key: string; name: string; url: string; color: string; logoType: string | null; logoWordmark: boolean; iconType: string | null
  imageVersion: number; senderDomain: string | null; noReply: string | null; owner: string | null; archived: boolean
  status: 'dns' | 'https' | 'active'; dnsToken: string | null
}
/** A brand added in the app that isn't live yet: shown on the Brands page only. */
export type PendingBrand = Brand & { status: 'dns' | 'https'; dnsToken: string; host: string }

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/x-icon': 'ico' }
const FILE_RE = /^([a-z0-9-]{1,40})-(logo|icon)-(\d+)\.(png|jpg|webp|svg|ico)$/

/** Reads every brand from the database into the cache the sync brand helpers use. */
const selectBrands = (live: boolean) => sql<Row[]>`
  SELECT key, name, url, color, logo_type, logo_wordmark, icon_type, image_version, sender_domain, no_reply, owner, archived, status, dns_token
  FROM brands WHERE ${live ? sql`status = 'active'` : sql`status <> 'active'`} ORDER BY sort_order, key`

/** Reads every live brand from the database into the cache the sync brand helpers use. Brands waiting for DNS stay out. */
export async function loadBrands(): Promise<Brand[]> {
  const list = (await selectBrands(true)).map(toBrand)
  setBrandCache(list)
  return list
}

export async function pendingBrands(): Promise<PendingBrand[]> {
  return (await selectBrands(false)).map((r) => ({ ...toBrand(r), status: r.status as 'dns' | 'https', dnsToken: r.dnsToken!, host: new URL(r.url).hostname }))
}

function toBrand(r: Row): Brand {
  return {
    key: r.key, name: r.name, url: r.url, color: r.color, senderDomain: r.senderDomain, noReply: r.noReply, owner: r.owner, archived: r.archived,
    // the version in the name busts browser caches when an image changes
    logo: r.logoType ? { file: `${r.key}-logo-${r.imageVersion}.${EXT[r.logoType]}`, wordmark: r.logoWordmark } : null,
    icon: r.iconType ? `${r.key}-icon-${r.imageVersion}.${EXT[r.iconType]}` : null,
  }
}

/** A logo or icon by its served file name; null for anything else, including old versions. */
export async function brandImage(file: string): Promise<{ bytes: Buffer; type: string } | null> {
  const m = FILE_RE.exec(file)
  if (!m) return null
  const [, key, kind, version] = m
  const [r] = await sql<{ bytes: Buffer | null; type: string | null }[]>`
    SELECT ${kind === 'logo' ? sql`logo` : sql`icon`} AS bytes, ${kind === 'logo' ? sql`logo_type` : sql`icon_type`} AS type
    FROM brands WHERE key = ${key} AND image_version = ${Number(version)}`
  return r?.bytes && r.type ? { bytes: r.bytes, type: r.type } : null
}

/** Existing installs: copies a brands file and its images into an empty brands table, once. Returns the keys imported. */
export async function importBrandsFromFile(env: Record<string, string | undefined>): Promise<string[]> {
  const file = brandsFile(env)
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM brands`
  if (n || !existsSync(file)) return []
  const entries = readBrands(file)
  // the operator put these files there, so svg/ico are accepted; the image route serves them with a script-free CSP
  const image = (name: string | null) => {
    if (!name) return { bytes: null, type: null }
    const ext = name.split('.').pop()!.toLowerCase()
    return { bytes: readFileSync(resolve(dirname(file), name)), type: ext === 'jpeg' ? 'image/jpeg' : Object.keys(EXT).find((t) => EXT[t] === ext)! }
  }
  await sql.begin(async (tx) => {
    for (const [i, b] of entries.entries()) {
      const logo = image(b.logo?.file ?? null)
      const icon = image(b.icon)
      await tx`
        INSERT INTO brands (key, name, url, color, logo, logo_type, logo_wordmark, icon, icon_type, image_version, sender_domain, no_reply, owner, sort_order)
        VALUES (${b.key}, ${b.name}, ${b.url}, ${b.color}, ${logo.bytes}, ${logo.type}, ${!!b.logo?.wordmark}, ${icon.bytes}, ${icon.type}, 1,
          ${b.senderDomain}, ${b.noReply}, ${b.owner}, ${i})
        ON CONFLICT (key) DO NOTHING`
    }
  })
  return entries.map((b) => b.key)
}

export type BrandEdit = { name: string; color: string; senderDomain: string; noReply: string; owner: string }

/** What an admin may change. The key and the domain are deliberately not part of it. */
export async function updateBrand(key: string, input: BrandEdit) {
  const errors: Record<string, string> = {}
  const name = input.name.trim()
  const color = input.color.trim().toLowerCase()
  const senderDomain = input.senderDomain.trim().toLowerCase().replace(/^@/, '') || null
  const noReply = input.noReply.trim().toLowerCase() || null
  const owner = input.owner.trim().toLowerCase() || null
  if (!name || name.length > 80) errors.name = 'Enter a name (80 characters at most).'
  if (!/^#[0-9a-f]{6}$/.test(color)) errors.color = 'Use a colour like #3776f5.'
  if (senderDomain && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(senderDomain)) errors.senderDomain = 'Use a domain like example.com.'
  for (const [k, v] of [['noReply', noReply], ['owner', owner]] as const) if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) errors[k] = 'Use an email address.'
  if (Object.keys(errors).length) throw new ValidationError(errors)
  const [r] = await sql`
    UPDATE brands SET name = ${name}, color = ${color}, sender_domain = ${senderDomain}, no_reply = ${noReply}, owner = ${owner}
    WHERE key = ${key} RETURNING key`
  if (!r) throw new ValidationError({ form: 'That brand no longer exists.' })
  await loadBrands()
}

/** Replaces a brand's logo; only PNG, JPEG or WebP, checked from the bytes. */
export async function setLogo(key: string, bytes: Uint8Array, wordmark: boolean) {
  if (!bytes.length) throw new ValidationError({ logo: 'Choose an image.' })
  if (bytes.length > MAX_PHOTO_BYTES) throw new ValidationError({ logo: TOO_LARGE })
  const type = sniffImage(bytes)
  if (!type) throw new ValidationError({ logo: 'Use a PNG, JPEG or WebP image.' })
  await sql`UPDATE brands SET logo = ${Buffer.from(bytes)}, logo_type = ${type}, logo_wordmark = ${wordmark}, image_version = image_version + 1 WHERE key = ${key}`
  await loadBrands()
}

export async function removeLogo(key: string) {
  await sql`UPDATE brands SET logo = NULL, logo_type = NULL, logo_wordmark = false, image_version = image_version + 1 WHERE key = ${key}`
  await loadBrands()
}

/** Archives or restores a brand. There is always at least one active brand. */
export async function setArchived(key: string, archived: boolean) {
  const [r] = archived
    ? await sql`UPDATE brands SET archived = true WHERE key = ${key}
        AND EXISTS (SELECT 1 FROM brands WHERE NOT archived AND status = 'active' AND key <> ${key}) RETURNING key`
    : await sql`UPDATE brands SET archived = false WHERE key = ${key} RETURNING key`
  if (!r) throw new ValidationError({ form: 'Keep at least one active brand: restore or add another one first.' })
  await loadBrands()
}

/** The first brand, made in the setup wizard on the address the wizard runs on. */
export async function createBrand(input: { name: string; color: string; senderDomain: string; url: string }) {
  const name = input.name.trim()
  const errors: Record<string, string> = {}
  if (!name || name.length > 80) errors.name = 'Enter a name (80 characters at most).'
  if (!/^#[0-9a-f]{6}$/i.test(input.color)) errors.color = 'Use a colour like #3776f5.'
  const sender = input.senderDomain.trim().toLowerCase().replace(/^@/, '')
  if (sender && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(sender)) errors.senderDomain = 'Use a domain like example.com.'
  if (Object.keys(errors).length) throw new ValidationError(errors)
  const key = slugify(name).slice(0, 40).replace(/-+$/, '') || 'site'
  await sql`INSERT INTO brands (key, name, url, color, sender_domain, sort_order)
    VALUES (${key}, ${name}, ${new URL(input.url).origin}, ${input.color.toLowerCase()}, ${sender || null}, (SELECT coalesce(max(sort_order), -1) + 1 FROM brands))`
  await loadBrands()
}

const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

/** An admin adds a brand on its own domain. It waits for DNS (see verifyBrand) before it goes live. `origin`: the site the admin is on, for the scheme. */
export async function addBrand(input: { name: string; domain: string; color: string }, origin: string): Promise<string> {
  const name = input.name.trim()
  const host = input.domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, '')
  const errors: Record<string, string> = {}
  if (!name || name.length > 80) errors.name = 'Enter a name (80 characters at most).'
  if (!HOST_RE.test(host)) errors.domain = 'Use a domain like meet.example.com.'
  if (!/^#[0-9a-f]{6}$/i.test(input.color)) errors.color = 'Use a colour like #3776f5.'
  if (Object.keys(errors).length) throw new ValidationError(errors)
  const urls = await sql<{ url: string }[]>`SELECT url FROM brands`
  const max = planLimit('MAX_BRANDS') // archived brands count: their links still work
  if (max && urls.length >= max) throw new ValidationError({ form: `Your plan includes ${count(max, 'brand')}. Contact us to add more.` })
  if (urls.some((u) => new URL(u.url).hostname === host)) throw new ValidationError({ domain: 'Another brand already uses this domain.' })

  const base = slugify(name).slice(0, 36).replace(/-+$/, '') || 'site'
  const keys = new Set((await sql<{ key: string }[]>`SELECT key FROM brands`).map((r) => r.key))
  let key = base
  for (let i = 2; keys.has(key); i++) key = `${base}-${i}`
  await sql`INSERT INTO brands (key, name, url, color, status, dns_token, sort_order)
    VALUES (${key}, ${name}, ${`${new URL(origin).protocol}//${host}`}, ${input.color.toLowerCase()}, 'dns', ${randomBytes(16).toString('hex')},
      (SELECT coalesce(max(sort_order), -1) + 1 FROM brands))`
  return key
}

/** Only a brand that never went live can be deleted; live ones are archived. */
export async function deleteBrand(key: string) {
  await sql`DELETE FROM brands WHERE key = ${key} AND status <> 'active'`
}

/** What /api/domains answers for a verified domain; only an app with this install's secret key can make it. */
export const domainProof = (host: string) => sign({ domain: host }, 'domain')

/** Domains Caddy may get certificates for: DNS verified, live or about to be. */
export async function verifiedHosts(): Promise<string[]> {
  return (await sql<{ url: string }[]>`SELECT url FROM brands WHERE status IN ('https', 'active') ORDER BY sort_order, key`).map((r) => new URL(r.url).hostname)
}

type Net = {
  resolveTxt: (name: string) => Promise<string[][]>
  lookup: (host: string) => Promise<string[]>
  fetch: typeof fetch
}
const realNet: Net = {
  resolveTxt: (n) => dns.resolveTxt(n),
  lookup: async (h) => (await dns.lookup(h, { all: true })).map((a) => a.address),
  fetch,
}

/**
 * The Verify button. Waiting for DNS: the TXT token must be there and the domain must point where `selfHost` (the site
 * the admin is on) points. Then HTTPS: the domain must reach this very install. Each passed step is saved.
 */
export async function verifyBrand(key: string, selfHost: string, net: Net = realNet): Promise<'active'> {
  const [b] = await sql<{ url: string; status: string; dnsToken: string }[]>`SELECT url, status, dns_token FROM brands WHERE key = ${key}`
  if (!b) throw new ValidationError({ form: 'That brand no longer exists.' })
  if (b.status === 'active') return 'active'
  const host = new URL(b.url).hostname
  if (b.status === 'dns') {
    const txt = (await net.resolveTxt(`_meetings.${host}`).catch(() => [])).map((parts) => parts.join(''))
    if (!txt.includes(b.dnsToken)) throw new ValidationError({ form: `The TXT record _meetings.${host} isn't there yet, or holds a different value. DNS changes can take a few minutes to show up.` })
    const theirs = await net.lookup(host).catch(() => [] as string[])
    const ours = await net.lookup(selfHost.replace(/:\d+$/, '')).catch(() => [] as string[])
    if (!theirs.length) throw new ValidationError({ form: `${host} doesn't resolve yet. Add the CNAME (or A) record, then try again.` })
    if (!theirs.some((a) => ours.includes(a))) throw new ValidationError({ form: `${host} points to ${theirs.join(', ')}, but this server is at ${ours.join(', ') || 'an unknown address'}. Check the CNAME (or A) record.` })
    await sql`UPDATE brands SET status = 'https' WHERE key = ${key} AND status = 'dns'`
  }
  const res = await net.fetch(`${b.url}/api/domains?domain=${encodeURIComponent(host)}`, { redirect: 'error', signal: AbortSignal.timeout(10_000) }).catch(() => null)
  if (!res?.ok || (await res.text()).trim() !== domainProof(host)) {
    throw new ValidationError({ form: `DNS is fine. Now ${b.url} needs its HTTPS certificate: that takes up to 5 minutes. Press Verify again in a bit.` })
  }
  await sql`UPDATE brands SET status = 'active' WHERE key = ${key}`
  await loadBrands()
  return 'active'
}
