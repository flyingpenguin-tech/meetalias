'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

// lucide-style 24px stroke icons; shown only in the mobile tab bar
const ICONS = {
  calendar: <><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></>,
  users: <><circle cx="9" cy="7" r="4" /><path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M16 3.13a4 4 0 0 1 0 7.75M21 21v-2a4 4 0 0 0-3-3.85" /></>,
  tag: <><path d="M12 2H2v10l9.29 9.29a1 1 0 0 0 1.42 0l8.58-8.58a1 1 0 0 0 0-1.42z" /><circle cx="7" cy="7" r="1.5" /></>,
  settings: <><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" /></>,
}

const LINKS = [
  ['/', 'Meetings', 'Meetings', 'calendar'],
  ['/clients', 'Clients', 'Clients', 'users'],
  ['/settings', 'Booking settings', 'Settings', 'settings'],
] as const
// admins only
const ADMIN_LINKS = [['/admin/brands', 'Brands', 'Brands', 'tag']] as const

export function NavLinks({ isAdmin }: { isAdmin: boolean }) {
  const path = usePathname()
  const current = (href: string) => (href === '/' ? path === '/' || path.startsWith('/meetings') || path.startsWith('/new') : path.startsWith(href))
  return [...LINKS, ...(isAdmin ? ADMIN_LINKS : [])].map(([href, label, short, icon]) => (
    <Link key={href} href={href} aria-current={current(href) ? 'page' : undefined}>
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[icon]}</svg>
      <span className="full">{label}</span>
      <span className="short">{short}</span>
    </Link>
  ))
}
