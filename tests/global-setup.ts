import postgres from 'postgres'
import { migrate } from '../db/migrate.mjs'

/** Creates the test database if needed and applies the schema. Needs `docker compose -f docker-compose.dev.yml up -d`. */
export default async function setup() {
  const url = new URL(process.env.TEST_DATABASE_URL!)
  const name = url.pathname.slice(1)
  const admin = postgres({ ...pgOpts(url), database: 'postgres', onnotice: () => {} })
  const [exists] = await admin`SELECT 1 FROM pg_database WHERE datname = ${name}`
  if (!exists) await admin.unsafe(`CREATE DATABASE "${name}"`)
  await admin.end()
  const db = postgres(url.toString(), { onnotice: () => {} })
  await migrate(db)
  await db`DELETE FROM brands` // re-imported from tests/brands.json by tests/setup.ts
  // what importFromEnv would store for the env in vitest.config.ts; tests that need another state change it and put this back
  await db`INSERT INTO install_settings (allowed_domain) VALUES ('hooli.test') ON CONFLICT (id) DO UPDATE SET allowed_domain = EXCLUDED.allowed_domain, google_client_id = NULL, google_client_secret = NULL`
  await db.end()
}

const pgOpts = (u: URL) => ({ host: u.hostname, port: Number(u.port || 5432), username: u.username, password: u.password })
