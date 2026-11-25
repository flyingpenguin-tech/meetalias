import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { bookableBrand, findBookable } from '@/lib/booking'
import { baseUrl, brand as brandInfo, requestBrand } from '@/lib/brand'
import { bookAction } from '../../book-actions'
import { SlotPicker } from '../../SlotPicker'
import { HostCard } from '../../HostCard'
import { photoUrl } from '@/lib/photo'
import { HOLD_MINUTES } from '@/lib/booking'

export default async function BookPage({ params, searchParams }: { params: Promise<{ handle: string; type: string }>; searchParams: Promise<{ sent?: string }> }) {
  const { handle, type: slug } = await params
  const { sent } = await searchParams
  const brand = await requestBrand()
  if (brandInfo(brand).archived) {
    return (
      <div className="message">
        <h1>No longer available</h1>
        <p className="muted">{brandInfo(brand).name} doesn’t take bookings anymore.</p>
      </div>
    )
  }
  const found = await findBookable(brand, handle, slug)
  if (!found) {
    const other = await bookableBrand(handle, slug)
    if (other && other !== brand) redirect(`${baseUrl(other)}/${handle.toLowerCase()}/${slug}`)
    notFound()
  }
  const { host, type } = found
  return (
    <div className="bk">
      <HostCard name={host.name || host.email} headline={host.headline} photo={photoUrl(host.id, host.photoVersion)} title={type.name} durationMin={type.durationMin}>
        <Link className="bk-all" href={`/${host.handle}`}>← All meeting types</Link>
      </HostCard>
      <section className="bk-main">
        {sent ? (
          <div className="bk-done" role="status">
            <div className="bk-check" aria-hidden="true">✉</div>
            <h1>Check your email</h1>
            <p className="muted">We’ve sent you a link to confirm your booking. Your time is held for {HOLD_MINUTES} minutes.</p>
          </div>
        ) : <SlotPicker handle={host.handle} typeSlug={type.slug} durationMin={type.durationMin} mode="book" action={bookAction.bind(null, host.handle, type.slug)} />}
      </section>
    </div>
  )
}
