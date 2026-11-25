import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { bookableBrand, findHost } from '@/lib/booking'
import { baseUrl, brand as brandInfo, requestBrand } from '@/lib/brand'
import { HostCard } from '../HostCard'
import { photoUrl } from '@/lib/photo'
import { provider } from '@/lib/provider'
import { isSetupDone } from '@/lib/brands-config'

export default async function HostPage({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params
  // the proxy skips /favicon.ico, so before setup (no brands yet) a browser's favicon request lands here
  if (!isSetupDone()) notFound()
  const brand = await requestBrand()
  if (brandInfo(brand).archived) {
    return (
      <div className="message">
        <h1>No longer available</h1>
        <p className="muted">{brandInfo(brand).name} doesn’t take bookings anymore.</p>
      </div>
    )
  }
  const found = await findHost(brand, handle)
  if (!found?.types.length) {
    // opened on the wrong domain: send to the brand where this person takes bookings
    const other = await bookableBrand(handle)
    if (other && other !== (await requestBrand())) redirect(`${baseUrl(other)}/${found?.host.handle ?? handle.toLowerCase()}`)
  }
  if (!found) notFound()
  const { host, types, page } = found
  return (
    <div className="bk bk-narrow">
      <HostCard name={host.name || host.email} headline={host.headline} photo={photoUrl(host.id, host.photoVersion)} title={page.title || 'Book a meeting'}>
        {page.intro && <p className="bk-intro">{page.intro}</p>}
      </HostCard>
      <section className="bk-main">
        <h2>Pick a meeting</h2>
        {types.length === 0 ? (
          <p className="muted">No meeting types are open for booking right now.</p>
        ) : (
          <ul className="bk-types">
            {types.map((t) => (
              <li key={t.id}>
                <Link href={`/${host.handle}/${t.slug}`}>
                  <span className="bk-dot" aria-hidden="true" />
                  <span><strong>{t.name}</strong><span className="muted">{t.durationMin} min · {provider.words.meeting}</span></span>
                  <span className="bk-arrow" aria-hidden="true">→</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
