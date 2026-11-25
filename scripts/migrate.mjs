import postgres from 'postgres'
import { migrate } from '../db/migrate.mjs'

const sql = postgres(process.env.DATABASE_URL, { onnotice: () => {} })
const applied = await migrate(sql)
await sql.end()
console.log(applied.length ? `applied ${applied.join(', ')}` : 'schema up to date')
