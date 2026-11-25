import { domainProof, verifiedHosts } from '@/lib/brands-db'

// Verified brand domains. With ?domain=: Caddy's on-demand TLS "may I get a certificate?" check, also the app's own
// HTTPS self-check (the proof shows the request reached this install). Without: the list, for the hosting sync.
export async function GET(req: Request) {
  const domain = new URL(req.url).searchParams.get('domain')?.toLowerCase()
  const hosts = await verifiedHosts()
  const text = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' } })
  if (domain === undefined) return text(hosts.map((h) => `${h}\n`).join(''))
  return hosts.includes(domain) ? text(domainProof(domain)) : text('unknown domain\n', 404)
}
