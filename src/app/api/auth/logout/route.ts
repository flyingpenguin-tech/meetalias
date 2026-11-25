import { NextResponse, type NextRequest } from 'next/server'
import { baseUrl, brandOf } from '@/lib/brand'
import { sessionCookie, signOutEverywhere, userForSession } from '@/lib/session'

/** Signs out on every device. Only from the app's own pages, so other sites can't log people out. */
export async function POST(req: NextRequest) {
  const base = baseUrl(brandOf(req.headers))
  if (req.headers.get('origin') !== new URL(base).origin) return new NextResponse('Forbidden', { status: 403 })
  const user = await userForSession(req.cookies.get(sessionCookie())?.value)
  if (user) await signOutEverywhere(user.id)
  const res = NextResponse.redirect(`${base}/login`, 303)
  res.cookies.delete(sessionCookie())
  return res
}
