import { NextResponse, type NextRequest } from 'next/server'
import { availableSlots } from '@/lib/booking'
import { brandOf } from '@/lib/brand'
import { allow, clientIp } from '@/lib/ratelimit'
import { NotFoundError, ValidationError } from '@/lib/errors'
import { LIMITS } from '@/lib/limits'

/** GET /api/slots?handle=&type=&from=ISO&to=ISO[&token=] → { slots: ISO[] } */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams
  // each lookup asks Google for free/busy; keep scrapers from burning the quota
  if (!allow(`slots:${clientIp(req.headers)}`, LIMITS.SLOT_LOOKUPS_PER_MINUTE, 60_000)) return NextResponse.json({ error: 'too many requests' }, { status: 429 })
  try {
    const slots = await availableSlots(brandOf(req.headers), p.get('handle') ?? '', p.get('type') ?? '', new Date(p.get('from') ?? ''), new Date(p.get('to') ?? ''), {
      token: p.get('token') ?? undefined,
    })
    return NextResponse.json({ slots: slots.map((s) => s.toISOString()) }, { headers: { 'cache-control': 'no-store' } })
  } catch (e) {
    if (e instanceof NotFoundError) return NextResponse.json({ error: 'not found' }, { status: 404 })
    if (e instanceof ValidationError) return NextResponse.json({ error: e.message }, { status: 400 })
    console.error('slots failed', e)
    return NextResponse.json({ error: 'unavailable' }, { status: 503 })
  }
}
