import { NextResponse, type NextRequest } from 'next/server'
import { allow, clientIp } from '@/lib/ratelimit'
import { cookieOptions, renewedToken, sessionCookie } from '@/lib/session-token'
import { isSetupDone } from '@/lib/brands-config'
import { LIMITS } from '@/lib/limits'

// until setup is done only these answer; everything else shows the setup page ("not set up yet" without the setup link)
const SETUP_PATHS = /^\/(setup(\/|$)|api\/auth\/(google|callback)$|api\/health$)/

/** Rate-limits Meet link lookups (no guessing) and renews active sessions (7 days idle limit). */
export function proxy(req: NextRequest) {
  if (!isSetupDone() && !SETUP_PATHS.test(req.nextUrl.pathname)) {
    // server actions of other pages must not run before setup either
    if (req.headers.has('next-action')) return new NextResponse('Not set up yet', { status: 503 })
    return NextResponse.rewrite(new URL('/setup', req.url))
  }
  if (req.nextUrl.pathname.startsWith('/m/') && !allow(`m:${clientIp(req.headers)}`, M_LIMIT, 60_000)) {
    return new NextResponse('Too many requests', { status: 429, headers: { 'retry-after': '60' } })
  }
  const res = NextResponse.next()
  const fresh = renewedToken(req.cookies.get(sessionCookie())?.value)
  if (fresh) res.cookies.set(sessionCookie(), fresh, cookieOptions())
  return res
}

const M_LIMIT = LIMITS.LINK_OPENS_PER_MINUTE // meeting link opens per IP per minute

export const config = {
  // pages and actions only; static files don't need either
  matcher: ['/((?!_next/|brands/|favicon).*)'],
}
