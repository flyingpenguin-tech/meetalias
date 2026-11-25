import { NextResponse, type NextRequest } from 'next/server'
import { isFake } from '@/lib/provider'
import { isAllowedEmail, isRemoved, startSession, upsertUser } from '@/lib/session'
import { baseUrl, brandOf, canUseBrand } from '@/lib/brand'

// Test-only login, behind three guards: GOOGLE_FAKE=1 here, a startup check that refuses fake mode with https URLs,
// and Caddy answering this path with 404 in production.
export async function GET(req: NextRequest) {
  const email = req.nextUrl.searchParams.get('email') ?? ''
  const brand = brandOf(req.headers)
  if (!isFake || baseUrl(brand).startsWith('https://')) return new NextResponse('Not found', { status: 404 })
  if (!(await isAllowedEmail(email)) || !canUseBrand(email, brand) || (await isRemoved(email))) return new NextResponse('Forbidden', { status: 403 })
  const user = await upsertUser(email, email.split('@')[0], 'fake')
  await startSession(user.id)
  return NextResponse.redirect(`${baseUrl(brand)}/`)
}
