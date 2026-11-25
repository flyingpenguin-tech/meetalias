import { redirect } from 'next/navigation'
import { resolveSlug, vanityUrl } from '@/lib/meetings'
import { requestBrand } from '@/lib/brand'

export default async function VanityLink({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const m = await resolveSlug(slug)
  if (m && m.brand !== (await requestBrand())) redirect(vanityUrl({ brand: m.brand, slug }))
  if (m) redirect(m.meetUrl)
  return (
    <div className="message">
      <div className="message-icon" aria-hidden="true">📭</div>
      <h1>Meeting not found</h1>
      <p className="muted">This meeting link doesn’t exist or the meeting was cancelled. Please check your latest invitation or contact the organizer.</p>
    </div>
  )
}
