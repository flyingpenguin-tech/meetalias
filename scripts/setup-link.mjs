// Operator command: a new one-time setup link for a site that isn't set up yet (the old link stops working).
//   node scripts/setup-link.mjs [https://meet.example.com]
// In Docker: docker compose exec app node scripts/setup-link.mjs https://meet.example.com
import { createHash, randomBytes } from 'node:crypto'
import postgres from 'postgres'

const sql = postgres(process.env.DATABASE_URL, { onnotice: () => {} })
try {
  const [done] = await sql`SELECT 1 FROM install_settings WHERE EXISTS (SELECT 1 FROM brands)`
  if (done) {
    console.error('setup-link: this site is already set up.')
    process.exitCode = 1
  } else {
    // same as issueSetupToken() in src/lib/setup.ts
    const token = randomBytes(32).toString('base64url')
    await sql`INSERT INTO setup_token (token_hash, expires_at) VALUES (${createHash('sha256').update(token).digest('hex')}, now() + interval '24 hours')
      ON CONFLICT (id) DO UPDATE SET token_hash = EXCLUDED.token_hash, expires_at = EXCLUDED.expires_at`
    console.log(`Setup link (works once, for 24 hours):\n${process.argv[2] ?? '<this site>'}/setup/start?token=${token}`)
  }
} finally {
  await sql.end()
}
