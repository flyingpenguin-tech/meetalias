import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { sql } from '@/lib/db'
import { addBrand, brandImage, deleteBrand, domainProof, importBrandsFromFile, loadBrands, pendingBrands, setArchived, setLogo, removeLogo, updateBrand, verifyBrand } from '@/lib/brands-db'
import { brandList } from '@/lib/brands-config'
import { GET as domainsGET } from '@/app/api/domains/route'
import { brand, brandForHost } from '@/lib/brand'
import { createMeeting, resolveSlug } from '@/lib/meetings'
import { bookableBrand, findHost } from '@/lib/booking'
import { saveMeetingType } from '@/lib/settings'
import { setAdmin } from '@/lib/session'
import { sessionToken } from '@/lib/session-token'
import { makeUser, reset } from './helpers'

// actions read the session cookie through next/headers
const req = { cookie: '' }
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: 'meet.example.test' }),
  cookies: async () => ({ get: () => (req.cookie ? { value: req.cookie } : undefined), set: () => {} }),
}))

const PNG = new Uint8Array(readFileSync('e2e/brands/logo.png'))
const edit = { name: 'Northwind', color: '#0e7490', senderDomain: 'northwind.test', noReply: 'no-reply@northwind.test', owner: '' }
const reimport = async () => {
  await sql`DELETE FROM brands`
  await importBrandsFromFile({ BRANDS_FILE: 'tests/brands.json' })
  await loadBrands()
}

beforeEach(async () => {
  await reset()
  await reimport()
})
afterAll(reimport)

describe('brands file import', () => {
  it('imports the file and its images once; editing the file later has no effect', async () => {
    await sql`DELETE FROM brands`
    expect(await importBrandsFromFile({ BRANDS_FILE: 'e2e/brands/brands.json' })).toEqual(['hooli', 'northwind', 'personal'])
    const [fp, ops] = await loadBrands()
    expect(fp.url).toBe('http://localhost:3100')
    expect(ops.logo).toEqual({ file: 'northwind-logo-1.png', wordmark: true })
    expect(await brandImage('northwind-logo-1.png')).toMatchObject({ type: 'image/png', bytes: Buffer.from(PNG) })
    expect(await importBrandsFromFile({ BRANDS_FILE: 'tests/brands.json' })).toEqual([]) // the table isn't empty any more
    expect(brand('hooli').url).toBe('http://localhost:3100')
  })

  it('serves only current images of existing brands', async () => {
    await setLogo('northwind', PNG, false)
    const file = brand('northwind').logo!.file
    expect(await brandImage(file)).not.toBeNull()
    await setLogo('northwind', PNG, false)
    expect(await brandImage(file)).toBeNull() // old version: new name, so browsers fetch the new one
    for (const f of ['../.env', 'brands.json', 'nope-logo-1.png', 'northwind-logo-x.png']) expect(await brandImage(f)).toBeNull()
  })
})

describe('admin edits', () => {
  it('name, colour and senders change at once, without a restart', async () => {
    await updateBrand('northwind', { ...edit, name: ' Ops Fabric ', color: '#123ABC' })
    expect(brand('northwind')).toMatchObject({ name: 'Ops Fabric', color: '#123abc', url: 'https://meet.northwind.test' })
  })

  it('says what is wrong with each field', async () => {
    await expect(updateBrand('northwind', { name: '', color: 'blue', senderDomain: 'not a domain', noReply: 'x', owner: 'y@' })).rejects.toMatchObject({
      fields: { name: expect.any(String), color: expect.any(String), senderDomain: expect.any(String), noReply: expect.any(String), owner: expect.any(String) },
    })
  })

  it('takes PNG/JPEG/WebP logos only, checked from the bytes, 256 KB at most', async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
    await expect(setLogo('northwind', svg, true)).rejects.toMatchObject({ fields: { logo: expect.stringContaining('PNG') } })
    await expect(setLogo('northwind', new Uint8Array(300 * 1024), true)).rejects.toMatchObject({ fields: { logo: expect.stringContaining('large') } })
    await expect(setLogo('northwind', new Uint8Array(0), true)).rejects.toMatchObject({ fields: { logo: expect.any(String) } })
    await setLogo('northwind', PNG, true)
    expect(brand('northwind').logo).toMatchObject({ wordmark: true, file: expect.stringMatching(/^northwind-logo-\d+\.png$/) })
    await removeLogo('northwind')
    expect(brand('northwind').logo).toBeNull()
  })

  it('admins only: others get a 404, and the domain is never taken from the form', async () => {
    const { saveBrandAction } = await import('@/app/admin/actions')
    const staff = await makeUser('staff@hooli.test')
    const fd = new FormData()
    for (const [k, v] of Object.entries({ ...edit, name: 'Hijacked', url: 'https://evil.example' })) fd.set(k, v)
    req.cookie = sessionToken(staff.id, 0)
    await expect(saveBrandAction('northwind', { errors: {}, values: {} }, fd)).rejects.toThrow(/NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/)
    expect(brand('northwind').name).toBe('Northwind')

    await setAdmin(staff.id, true)
    await expect(saveBrandAction('nope', { errors: {}, values: {} }, fd)).rejects.toThrow(/404|NOT_FOUND/) // unknown brand key
    const r = await saveBrandAction('northwind', { errors: {}, values: {} }, fd).catch((e) => e)
    // revalidatePath needs a Next request; reaching it means the save went through
    if (!(r instanceof Error)) expect(r.errors).toEqual({})
    expect(brand('northwind')).toMatchObject({ name: 'Hijacked', url: 'https://meet.northwind.test' })
    req.cookie = ''
  })
})

describe('archiving', () => {
  it('stops new meetings, booking pages and bookings; old links still work; restore brings it all back', async () => {
    const u = { ...(await makeUser('host@hooli.test')), brand: 'northwind' }
    const type = { name: 'Intro', slug: 'intro', durationMin: 30, bufferMin: 0, minNoticeMin: 0, horizonDays: 30, active: true, page: 'host', description: '' }
    await saveMeetingType(u.id, 'northwind', null, type as never)
    const m = await createMeeting(u, { title: 'Before', description: '', start: new Date('2030-01-01T10:00:00Z'), durationMin: 30, attendees: [], timezone: 'UTC', clientId: null, recurrence: null } as never)
    expect(await findHost('northwind', 'host')).not.toBeNull()

    await setArchived('northwind', true)
    expect(brand('northwind').archived).toBe(true)
    expect(brandForHost('meet.northwind.test')).toBe('northwind') // its domain still resolves, for old links
    await expect(createMeeting(u, { title: 'After', description: '', start: new Date('2030-01-02T10:00:00Z'), durationMin: 30, attendees: [], timezone: 'UTC', clientId: null, recurrence: null } as never))
      .rejects.toMatchObject({ fields: { form: expect.stringContaining('archived') } })
    await expect(saveMeetingType(u.id, 'northwind', null, { ...type, slug: 'other' } as never)).rejects.toMatchObject({ fields: { form: expect.stringContaining('archived') } })
    expect(await findHost('northwind', 'host')).toBeNull()
    expect(await bookableBrand('host')).toBeNull()
    expect((await resolveSlug(m.meeting.slug))?.meetUrl).toMatch(/^https:\/\/meet\.google\.com\//)

    await setArchived('northwind', false)
    expect(await findHost('northwind', 'host')).not.toBeNull()
  })

  it('always keeps one active brand', async () => {
    await setArchived('northwind', true)
    await setArchived('personal', true)
    await expect(setArchived('hooli', true)).rejects.toMatchObject({ fields: { form: expect.stringContaining('at least one') } })
    expect(brandForHost('unknown.example')).toBe('hooli')
  })

  it('unknown hosts get the first active brand', async () => {
    await setArchived('hooli', true)
    expect(brandForHost('unknown.example')).toBe('northwind')
  })
})

describe('adding a brand on a new domain', () => {
  const ORIGIN = 'https://meet.hooli.test'
  const dnsOk = (token: string, over: Record<string, unknown> = {}) => ({
    resolveTxt: async (n: string) => (n === '_meetings.meet.newco.test' ? [['other'], [token.slice(0, 10), token.slice(10)]] : []),
    lookup: async (h: string) => (h === 'meet.newco.test' || h === 'meet.hooli.test' ? ['203.0.113.7'] : ['198.51.100.1']),
    fetch: (async () => new Response('not yet', { status: 502 })) as typeof fetch,
    ...over,
  })
  const ask = async (q: string) => { const r = await domainsGET(new Request(`http://app:3000/api/domains${q}`)); return { status: r.status, body: await r.text() } }

  it('saves it waiting for DNS, invisible to the rest of the app', async () => {
    const key = await addBrand({ name: 'New Co', domain: ' HTTPS://Meet.NewCo.test/ ', color: '#123456' }, ORIGIN)
    expect(key).toBe('new-co')
    const [p] = await pendingBrands()
    expect(p).toMatchObject({ key, status: 'dns', host: 'meet.newco.test', url: 'https://meet.newco.test', dnsToken: expect.stringMatching(/^[0-9a-f]{32}$/) })
    expect(brandList().map((b) => b.key)).not.toContain(key)
    expect(brandForHost('meet.newco.test')).toBe('hooli') // falls back like any unknown host
    expect(await ask('?domain=meet.newco.test')).toMatchObject({ status: 404 }) // Caddy may not get a certificate yet
    expect((await ask('')).body).not.toContain('newco')
  })

  it('MAX_BRANDS (hosted plans): no more brands than the plan, archived and waiting ones included', async () => {
    const n = (await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM brands`)[0].n
    vi.stubEnv('MAX_BRANDS', String(n + 1))
    try {
      await addBrand({ name: 'New Co', domain: 'meet.newco.test', color: '#123456' }, ORIGIN)
      await expect(addBrand({ name: 'Two', domain: 'meet.two.test', color: '#123456' }, ORIGIN))
        .rejects.toMatchObject({ fields: { form: `Your plan includes ${n + 1} brands. Contact us to add more.` } })
      await deleteBrand('new-co') // a waiting one can be deleted, which frees its place
      await addBrand({ name: 'Two', domain: 'meet.two.test', color: '#123456' }, ORIGIN)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('refuses bad and taken domains', async () => {
    await expect(addBrand({ name: 'X', domain: 'not a domain', color: '#123456' }, ORIGIN)).rejects.toMatchObject({ fields: { domain: expect.any(String) } })
    await expect(addBrand({ name: 'X', domain: 'meet.northwind.test', color: '#123456' }, ORIGIN)).rejects.toMatchObject({ fields: { domain: expect.stringContaining('already') } })
    await addBrand({ name: 'Northwind', domain: 'two.example.com', color: '#123456' }, ORIGIN)
    expect((await pendingBrands())[0].key).toBe('northwind-2') // same name: a new key
  })

  it('verify: TXT token, then pointing, then HTTPS reaching this install', async () => {
    const key = await addBrand({ name: 'New Co', domain: 'meet.newco.test', color: '#123456' }, ORIGIN)
    const token = (await pendingBrands())[0].dnsToken
    await expect(verifyBrand(key, 'meet.hooli.test', dnsOk('wrong'))).rejects.toMatchObject({ fields: { form: expect.stringContaining('TXT') } })
    await expect(verifyBrand(key, 'elsewhere.test:443', dnsOk(token))).rejects.toMatchObject({ fields: { form: expect.stringContaining('points to 203.0.113.7') } })
    expect((await pendingBrands())[0].status).toBe('dns')

    await expect(verifyBrand(key, 'meet.hooli.test', dnsOk(token))).rejects.toMatchObject({ fields: { form: expect.stringContaining('HTTPS certificate') } })
    expect((await pendingBrands())[0].status).toBe('https') // DNS step kept
    expect(await ask('?domain=meet.newco.test')).toEqual({ status: 200, body: domainProof('meet.newco.test') }) // now Caddy may get one
    expect((await ask('')).body).toContain('meet.newco.test\n')

    // another install answering on that domain can't make our proof
    const other = dnsOk(token, { fetch: (async () => new Response('forged')) as typeof fetch })
    await expect(verifyBrand(key, 'x', other)).rejects.toMatchObject({ fields: { form: expect.stringContaining('HTTPS') } })

    const ours = dnsOk(token, { fetch: (async (url: string) => { expect(url).toBe('https://meet.newco.test/api/domains?domain=meet.newco.test'); return ask('?domain=meet.newco.test').then((r) => new Response(r.body)) }) as unknown as typeof fetch })
    expect(await verifyBrand(key, 'x', ours)).toBe('active')
    expect(brandForHost('meet.newco.test')).toBe(key) // live
    expect(await pendingBrands()).toEqual([])
  })

  it('deletes only brands that never went live', async () => {
    const key = await addBrand({ name: 'New Co', domain: 'meet.newco.test', color: '#123456' }, ORIGIN)
    await deleteBrand(key)
    await deleteBrand('northwind')
    expect(await pendingBrands()).toEqual([])
    expect(brand('northwind').key).toBe('northwind')
    expect((await sql`SELECT 1 FROM brands WHERE key = 'northwind'`).length).toBe(1)
  })

  it('a waiting brand does not count as the one active brand that must remain', async () => {
    await addBrand({ name: 'New Co', domain: 'meet.newco.test', color: '#123456' }, ORIGIN)
    await setArchived('northwind', true)
    await setArchived('personal', true)
    await expect(setArchived('hooli', true)).rejects.toMatchObject({ fields: { form: expect.stringContaining('at least one') } })
  })
})
