import { NextResponse, type NextRequest } from 'next/server'
import { originOf } from '@/lib/brand'
import { isSetupDone, secureCookies } from '@/lib/brands-config'
import { consumeSetupToken, WIZARD_COOKIE, WIZARD_HOURS, wizardToken } from '@/lib/setup'

/** The one-time setup link: works once, then the wizard runs on a short-lived cookie. */
export async function GET(req: NextRequest) {
  const origin = originOf(req.headers, req.nextUrl.protocol)
  if (isSetupDone()) return NextResponse.redirect(`${origin}/`)
  if (!(await consumeSetupToken(req.nextUrl.searchParams.get('token') ?? ''))) {
    return NextResponse.redirect(`${origin}/setup?expired=1`)
  }
  const res = NextResponse.redirect(`${origin}/setup`)
  res.cookies.set(WIZARD_COOKIE, wizardToken(), { httpOnly: true, sameSite: 'lax', path: '/', maxAge: WIZARD_HOURS * 3600, secure: secureCookies() })
  return res
}
