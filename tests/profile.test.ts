import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { sql } from '@/lib/db'
import { getProfile, saveDetails } from '@/lib/settings'
import { upsertUser } from '@/lib/session'
import { reset } from './helpers'

beforeEach(reset)
afterAll(() => sql.end())

describe('profile details', () => {
  it('follows the Google name until the user sets one, then keeps theirs', async () => {
    const { id } = await upsertUser('ana@hooli.test', 'Ana G', 'x')
    await upsertUser('ana@hooli.test', 'Ana Google', null)
    expect((await getProfile(id)).name).toBe('Ana Google')
    await saveDetails(id, { name: '  Ana   Ana ', headline: ' CTO ' })
    await upsertUser('ana@hooli.test', 'Ana Google', null)
    expect(await getProfile(id)).toMatchObject({ name: 'Ana Ana', headline: 'CTO' })
  })

  it('needs a name; limits lengths', async () => {
    const { id } = await upsertUser('bo@hooli.test', 'Bo', 'x')
    await expect(saveDetails(id, { name: ' ', headline: '' })).rejects.toMatchObject({ fields: { name: expect.any(String) } })
    await expect(saveDetails(id, { name: 'Bo', headline: 'x'.repeat(121) })).rejects.toMatchObject({ fields: { headline: expect.any(String) } })
  })
})
