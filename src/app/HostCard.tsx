import { provider } from '@/lib/provider'
/** Left panel of the public booking card: who you're meeting and what. */
export function HostCard({ name, headline, photo, title, durationMin, children }: {
  name: string; headline?: string; photo?: string | null; title?: string; durationMin?: number; children?: React.ReactNode
}) {
  const initials = name.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('')
  return (
    <aside className="bk-info">
      {photo ? <img className="bk-avatar" src={photo} alt="" width={68} height={68} /> : <div className="bk-avatar" aria-hidden="true">{initials}</div>}
      <p className="bk-host">{name}</p>
      {headline && <p className="bk-headline">{headline}</p>}
      {title && <h1>{title}</h1>}
      <ul className="bk-facts">
        {durationMin && <li><span aria-hidden="true">🕒</span> {durationMin} min</li>}
        <li><span aria-hidden="true">🎥</span> {provider.words.meeting}</li>
        <li><span aria-hidden="true">✉️</span> Invite with link by email</li>
      </ul>
      {children}
    </aside>
  )
}
