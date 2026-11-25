// Creates the e2e database if needed, applies the schema and wipes data, so each run starts clean.
import postgres from 'postgres'
import { migrate } from '../db/migrate.mjs'

const url = new URL(process.env.DATABASE_URL)
const admin = postgres({ host: url.hostname, port: Number(url.port || 5432), username: url.username, password: url.password, database: 'postgres', onnotice: () => {} })
const name = url.pathname.slice(1)
if (!(await admin`SELECT 1 FROM pg_database WHERE datname = ${name}`).length) await admin.unsafe(`CREATE DATABASE "${name}"`)
await admin.end()
const db = postgres(url.toString(), { onnotice: () => {} })
await migrate(db)
await db`TRUNCATE meeting_attendees, meetings, meeting_types, availability, contacts, clients, users RESTART IDENTITY CASCADE`
// the server imports these again from its env and e2e/brands/brands.json on start
await db`DELETE FROM brands`
await db`DELETE FROM install_settings`
await db.end()
