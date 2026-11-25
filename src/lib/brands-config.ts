import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

// The brands (sites) this install serves. They live in the database (brands-db.ts loads them into the cache below);
// a brands file (BRANDS_FILE, default config/brands.json) is only imported once into an empty table.
// Pure: no Next or database imports, so the proxy and the startup guard can use it too.

/** One entry of a brands file, as an operator writes it. */
export type BrandFileEntry = {
  key: string
  name: string
  /** Origin the brand is served on, e.g. https://meet.example.com; the request's host picks the brand. */
  url: string
  /** Accent colour, #rrggbb. */
  color: string
  /** Image file next to the brands file; `wordmark` when the logo already shows the name. */
  logo: { file: string; width: number; height: number; wordmark: boolean } | null
  icon: string | null
  /** Invites go from `<local part>@<senderDomain>` (a Gmail alias); null = the user's own address. */
  senderDomain: string | null
  /** Automated mail (booking confirmation links, reminders, notices to staff) goes from this Gmail alias; null = as invites. */
  noReply: string | null
  /** Only this account can use the brand (e.g. a personal site); null = everyone allowed to sign in. */
  owner: string | null
}

/** A brand as the app uses it. Images are served at /brands/<file>; the file name changes with every new image. */
export type Brand = Omit<BrandFileEntry, 'logo'> & {
  logo: { file: string; wordmark: boolean } | null
  /** Archived: no new meetings or booking pages; existing links and meetings keep working. */
  archived: boolean
}

const KEY_RE = /^[a-z0-9-]{1,40}$/
export const ASSET_RE = /^[\w-]+\.(png|jpe?g|webp|svg|ico)$/

export const brandsFile = (env: Record<string, string | undefined> = process.env) => resolve(/*turbopackIgnore: true*/ env.BRANDS_FILE || 'config/brands.json') // read at runtime; keep it out of build tracing

/** Reads and checks a brands file; throws an error that says what to fix. */
export function readBrands(file: string): BrandFileEntry[] {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    throw new Error(`Can't read the brands file ${file}: ${(e as Error).message}. See config/brands.example.json.`)
  }
  if (!Array.isArray(raw) || !raw.length) throw new Error(`${file} must be a JSON array with at least one brand.`)
  const keys = new Set<string>()
  const asset = (v: unknown, fail: (m: string) => never) => {
    if (v == null) return null
    if (typeof v !== 'string' || !ASSET_RE.test(v)) fail(`"${v}" must be a png/jpg/webp/svg/ico file name next to the brands file`)
    if (!existsSync(resolve(dirname(file), v))) fail(`file ${v} not found next to the brands file`)
    return v
  }
  return raw.map((b, i): BrandFileEntry => {
    const fail = (m: string): never => {
      throw new Error(`${file}, brand ${i + 1}: ${m}.`)
    }
    if (typeof b?.key !== 'string' || !KEY_RE.test(b.key) || keys.has(b.key)) fail('"key" must be unique: lowercase letters, digits, dashes')
    keys.add(b.key)
    if (typeof b.name !== 'string' || !b.name.trim()) fail('"name" is required')
    let url: URL | null = null
    try {
      url = new URL(b.url)
    } catch {}
    if (!url || !/^https?:$/.test(url.protocol) || url.pathname !== '/' || url.search) fail('"url" must be an origin like https://meet.example.com')
    if (typeof b.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(b.color)) fail('"color" must be like #3776f5')
    const l = b.logo
    if (l != null && !(Number(l.width) > 0 && Number(l.height) > 0)) fail('"logo" needs "file", "width" and "height"')
    for (const k of ['senderDomain', 'owner', 'noReply'] as const) if (b[k] != null && (typeof b[k] !== 'string' || !b[k].includes(k === 'senderDomain' ? '.' : '@'))) fail(`"${k}" is invalid`)
    return {
      key: b.key,
      name: b.name.trim(),
      url: url!.origin,
      color: b.color,
      logo: l == null ? null : { file: asset(l.file, fail)!, width: Number(l.width), height: Number(l.height), wordmark: !!l.wordmark },
      icon: asset(b.icon, fail),
      senderDomain: b.senderDomain ?? null,
      noReply: b.noReply?.toLowerCase() ?? null,
      owner: b.owner?.toLowerCase() ?? null,
    }
  })
}

// on globalThis: Next loads this module once per bundle (instrumentation, routes, proxy), all in one process
const g = globalThis as { __meetingsBrands?: Brand[]; __meetingsSetupDone?: boolean }

/** Set up = Google settings and at least one brand. Until then only the setup wizard answers. Unknown counts as not set up. */
export const isSetupDone = () => g.__meetingsSetupDone === true
export const setSetupDone = (done: boolean) => void (g.__meetingsSetupDone = done)
export const setBrandCache = (list: Brand[]) => void (g.__meetingsBrands = list)

/** All brands, archived ones included, in display order. Loaded from the database at startup and after every change. */
export function brandList(): Brand[] {
  if (!g.__meetingsBrands?.length) throw new Error('No brands loaded: the install has no brands yet.')
  return g.__meetingsBrands
}

/** The default brand for unknown hosts: the first one that isn't archived. */
export const defaultBrand = () => brandList().find((b) => !b.archived) ?? brandList()[0]

/** Cookies are Secure when the default brand is served over https; before there is one (setup), in production. */
export const secureCookies = () =>
  g.__meetingsBrands?.length ? defaultBrand().url.startsWith('https://') : process.env.NODE_ENV === 'production' && process.env.GOOGLE_FAKE !== '1'

/** WCAG contrast of a #rrggbb colour against white; 4.5 is the minimum for white button text and links on white. */
export function contrastOnWhite(hex: string): number {
  const lin = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const l = 0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5)
  return 1.05 / (l + 0.05)
}

/** Things worth fixing in the brands that don't stop the server, e.g. an accent too light to read. */
export function brandWarnings(brands: Pick<Brand, 'key' | 'color'>[]): string[] {
  return brands
    .filter((b) => contrastOnWhite(b.color) < 4.5)
    .map((b) => `Brand "${b.key}": color ${b.color} is hard to read on white (contrast ${contrastOnWhite(b.color).toFixed(1)}:1, needs 4.5). Pick a darker shade; \`npm run brand-color <logo>\` suggests one.`)
}
