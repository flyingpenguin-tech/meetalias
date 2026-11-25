import { expect, it } from 'vitest'
import { sql } from '@/lib/db'
import { migrate } from '../db/migrate.mjs'
import { exclusively } from '@/lib/sync'

it('records applied migrations and skips them on the next run', async () => {
  expect(await migrate(sql)).toEqual([]) // global setup already ran them
  const rows = await sql<{ name: string }[]>`SELECT name FROM schema_migrations`
  expect(rows.map((r) => r.name)).toContain('001-baseline.sql')
})

it('runs the sync work in one process at a time', async () => {
  let inner: boolean | undefined
  expect(await exclusively(async () => { inner = await exclusively(async () => {}) })).toBe(true)
  expect(inner).toBe(false) // a second holder (another connection) is refused while the first runs
  expect(await exclusively(async () => {})).toBe(true) // released afterwards
})
