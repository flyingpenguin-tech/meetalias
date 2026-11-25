import postgres from 'postgres'

const g = globalThis as unknown as { __sql?: postgres.Sql }
// one pool per process (Next dev reloads modules)
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set (see .env.example)')

export const sql = (g.__sql ??= postgres(process.env.DATABASE_URL, {
  transform: postgres.camel,
  onnotice: () => {},
}))
