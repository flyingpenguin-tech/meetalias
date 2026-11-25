import { readdirSync, readFileSync } from 'node:fs'

const DIR = new URL('./migrations/', import.meta.url)
const LOCK = 7_340_211 // any constant; serialises parallel migrate runs

/** Applies each db/migrations/NNN-*.sql not yet recorded in schema_migrations, in name order, each in its own transaction. */
export async function migrate(sql) {
  await sql`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`
  const applied = []
  for (const name of readdirSync(DIR).filter((f) => /^\d+-.+\.sql$/.test(f)).sort()) {
    await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(${LOCK})`
      if ((await tx`SELECT 1 FROM schema_migrations WHERE name = ${name}`).length) return // re-checked under the lock
      await tx.unsafe(readFileSync(new URL(name, DIR), 'utf8'))
      await tx`INSERT INTO schema_migrations (name) VALUES (${name})`
      applied.push(name)
    })
  }
  return applied
}
