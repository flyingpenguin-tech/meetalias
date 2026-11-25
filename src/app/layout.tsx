import type { Metadata, Viewport } from 'next'
import { Inter } from 'next/font/google'
import { NavLinks } from './NavLinks'
import { Avatar } from './Avatar'
import { currentUser } from '@/lib/session'
import { assetUrl, brand as brandOf, requestBrand } from '@/lib/brand'
import { isSetupDone } from '@/lib/brands-config'
import './globals.css'
import Link from 'next/link'

const inter = Inter({ subsets: ['latin', 'latin-ext'], variable: '--font-sans' })

// cover: lets the mobile tab bar sit above the iPhone home indicator (env(safe-area-inset-bottom))
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover' }

export async function generateMetadata(): Promise<Metadata> {
  if (!isSetupDone()) return { title: 'Set up Meetings' }
  const b = brandOf(await requestBrand())
  return { title: `${b.name} Meetings`, ...(b.icon && { icons: assetUrl(b.icon) }) }
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // no brand exists before setup: a bare page for the setup wizard
  if (!isSetupDone()) return <html lang="en"><body className={inter.variable}><main className="setup">{children}</main></body></html>
  const user = await currentUser()
  const brand = brandOf(await requestBrand())
  return (
    <html lang="en">
      <body className={inter.variable} style={{ '--accent': brand.color } as React.CSSProperties}>
        <header className="top">
          <strong className="brand">
            {brand.logo && <img src={assetUrl(brand.logo.file)} alt={brand.logo.wordmark ? brand.name : ''} height={28} />}
            <span className="brand-name">{brand.logo?.wordmark ? 'Meetings' : `${brand.name} Meetings`}</span>
          </strong>
          {user && (
            <>
              <nav aria-label="Main">
                <NavLinks isAdmin={user.isAdmin} />
              </nav>
              <div className="account">
                <Link href="/profile" className="me" title={`${user.email}${user.isAdmin ? ' (admin)' : ''}`} aria-label={`Your profile: ${user.email}`}>
                  <Avatar name={user.name || user.email} src={user.photo} size={32} />
                </Link>
                <form action="/api/auth/logout" method="post">
                  <button className="secondary" type="submit">Sign out</button>
                </form>
              </div>
            </>
          )}
        </header>
        {user?.syncError && (
          <p className="notice warn" role="alert" style={{ margin: 0, borderRadius: 0 }}>
            {user.syncError}{' '}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- full page load into the OAuth route; Link would prefetch it */}
            <a href="/api/auth/google?consent=1">Sign in again</a>
          </p>
        )}
        <main>{children}</main>
        {/* public pages only (booking, confirm, manage, sign-in): staff see their own brand, nothing else */}
        {/* HIDE_POWERED_BY=1: hosted Team and Company plans (fleet plan_limits), or any self-hosted install that wants it */}
        {!user && process.env.HIDE_POWERED_BY !== '1' && <footer className="powered">Scheduling by <a href="https://meetalias.com" target="_blank" rel="noopener">MeetAlias</a></footer>}
      </body>
    </html>
  )
}
