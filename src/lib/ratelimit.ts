// shortcut: in-memory, per process; fine for one container, move to Postgres/Redis if the app ever runs as several instances.
const hits = new Map<string, number[]>()

/** True if `key` may do one more action: at most `max` per `windowMs`. Records the attempt when allowed. */
export function allow(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  const recent = (hits.get(key) ?? []).filter((t) => t > now - windowMs)
  if (recent.length >= max) {
    hits.set(key, recent)
    return false
  }
  recent.push(now)
  hits.set(key, recent)
  if (hits.size > 10_000) for (const [k, v] of hits) if (v.every((t) => t <= now - windowMs)) hits.delete(k)
  return true
}

/** Client IP: the last x-forwarded-for entry, the one our own proxy added. Earlier entries come from the visitor (nginx
 *  appends to what they sent), so trusting the first would let a bot pick a new IP, and a fresh limit, per request. */
export const clientIp = (h: Headers) => ipKey(h.get('x-forwarded-for')?.split(',').at(-1)?.trim() || 'unknown')

/**
 * Rate-limit key for an address. IPv6: the /64 network, because one home or server gets a whole /64 and could
 * otherwise use a new address for every request. IPv4-mapped IPv6 becomes plain IPv4.
 */
export function ipKey(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)
  if (mapped) return mapped[1]
  if (!ip.includes(':')) return ip
  const [head, tail = ''] = ip.toLowerCase().split('%')[0].split('::')
  const h = head ? head.split(':') : []
  const t = ip.includes('::') && tail ? tail.split(':') : []
  const groups = ip.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64'
}

/** Tests: forget every count. */
export const clearLimits = () => hits.clear()
