import { sql } from '@/lib/db'

export const dynamic = 'force-dynamic'

/** Uptime check: "ok" when the app can reach the database. No details, ever. */
export async function GET() {
  try {
    await sql`SELECT 1`
    return new Response('ok', { headers: { 'cache-control': 'no-store' } })
  } catch {
    return new Response('error', { status: 503, headers: { 'cache-control': 'no-store' } })
  }
}
