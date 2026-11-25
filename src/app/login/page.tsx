import { redirect } from 'next/navigation'
import { currentUser } from '@/lib/session'
import { assetUrl, brand as brandOf, requestBrand } from '@/lib/brand'
import { install } from '@/lib/install'

export default async function Login({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (await currentUser()) redirect('/')
  const { error } = await searchParams
  const brand = brandOf(await requestBrand())
  const s = await install()
  const microsoft = s?.provider === 'microsoft'
  return (
    <div className="message login">
      {brand.logo && <img src={assetUrl(brand.logo.file)} alt="" height={brand.logo.wordmark ? 40 : 64} />}
      <h1>Sign in</h1>
      <p className="muted">to {brand.name} Meetings with your {microsoft ? 'Microsoft work account' : `@${s?.allowedDomain ?? ''} Google account`}.</p>
      {error && <p className="notice warn" role="alert">{error}</p>}
      {microsoft ? (
        // Microsoft's sign-in button: their four-square logo and wording, per learn.microsoft.com/entra/identity-platform/howto-add-branding-in-apps
        // eslint-disable-next-line @next/next/no-html-link-for-pages -- full page load into the OAuth route; Link would prefetch it
        <a className="google" href="/api/auth/google">
          <svg width="18" height="18" viewBox="0 0 21 21" aria-hidden="true"><path fill="#f25022" d="M0 0h10v10H0z"/><path fill="#7fba00" d="M11 0h10v10H11z"/><path fill="#00a4ef" d="M0 11h10v10H0z"/><path fill="#ffb900" d="M11 11h10v10H11z"/></svg>
          Sign in with Microsoft
        </a>
      ) : <>
      {/* Google's "Sign in with Google" button: their G logo, colours and wording, per developers.google.com/identity/branding-guidelines */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- full page load into the OAuth route; Link would prefetch it */}
      <a className="google" href="/api/auth/google">
        <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
        Sign in with Google
      </a>
      </>}
    </div>
  )
}
