// Operator command: adds a brand (site) once DNS and the web server are set up for its domain.
//   node scripts/add-brand.mjs <key> <https://meet.example.com> "<Name>" [#color]
// In Docker: docker compose exec app node scripts/add-brand.mjs ...  then restart the app to load it.
import postgres from 'postgres'

const [key, rawUrl, name, color = '#3776f5'] = process.argv.slice(2)
const fail = (m) => {
  console.error(`add-brand: ${m}`)
  process.exit(1)
}
if (!key || !rawUrl || !name) fail('usage: add-brand <key> <url> <name> [#color]')
if (!/^[a-z0-9-]{1,40}$/.test(key)) fail('key: lowercase letters, digits and dashes, at most 40')
let url
try {
  url = new URL(rawUrl)
} catch {}
if (!url || !/^https?:$/.test(url.protocol) || url.pathname !== '/' || url.search || url.hash) fail('url must be an origin like https://meet.example.com')
if (!name.trim() || name.length > 80) fail('name is required (80 characters at most)')
if (!/^#[0-9a-f]{6}$/i.test(color)) fail('color must be like #3776f5')

const sql = postgres(process.env.DATABASE_URL, { onnotice: () => {} })
try {
  // the setup wizard makes the first site for the domain it runs on; a brand added before that would let setup finish without it
  const [{ n }] = await sql`SELECT count(*)::int AS n FROM brands`
  if (!n) fail('the install has no site yet: finish setup in the browser first (the setup link), then add more domains')
  const [taken] = await sql`SELECT key FROM brands WHERE key = ${key} OR url = ${url.origin}`
  if (taken) fail(`${taken.key === key ? `key "${key}"` : url.origin} is already used by brand "${taken.key}"`)
  await sql`INSERT INTO brands (key, name, url, color, sort_order) VALUES (${key}, ${name.trim()}, ${url.origin}, ${color.toLowerCase()},
    (SELECT coalesce(max(sort_order), -1) + 1 FROM brands))`
  console.log(`Added brand "${key}" at ${url.origin}. Restart the app to serve it.`)
} finally {
  await sql.end()
}
