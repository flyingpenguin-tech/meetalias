import Link from 'next/link'

/** "Clients › Acme": a quiet breadcrumb above a page's title. */
export function Crumb({ href, parent, current }: { href: string; parent: string; current: string }) {
  return (
    <nav aria-label="Breadcrumb" className="crumb">
      <Link href={href}>{parent}</Link>
      <span aria-hidden="true">›</span>
      <span aria-current="page">{current}</span>
    </nav>
  )
}
