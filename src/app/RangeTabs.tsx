'use client'

import Link from 'next/link'
import { RANGE_COOKIE, RANGES, type Range } from '@/lib/period'

/** Day / Week / Month; the choice is remembered for the next visit. */
export function RangeTabs({ current, hrefs }: { current: Range; hrefs: Record<Range, string> }) {
  return (
    <nav className="tabs" aria-label="Period">
      {RANGES.map((r) => (
        <Link key={r} href={hrefs[r]} aria-current={r === current ? 'page' : undefined}
          onClick={() => { document.cookie = `${RANGE_COOKIE}=${r}; path=/; max-age=31536000; samesite=lax` }}>
          {r[0].toUpperCase() + r.slice(1)}
        </Link>
      ))}
    </nav>
  )
}
