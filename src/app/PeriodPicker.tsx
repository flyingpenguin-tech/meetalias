'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import type { Range } from '@/lib/period'

const DAY = 864e5
const ymd = (d: Date) => d.toISOString().slice(0, 10)
const utc = (date: string) => new Date(`${date}T00:00:00Z`)
const monthName = (y: number, m: number, style: 'long' | 'short' = 'long') => new Date(Date.UTC(y, m, 1)).toLocaleDateString('en-GB', { timeZone: 'UTC', month: style })

/**
 * The period label opens a small calendar: pick a day (Day), a week row (Week) or a month (Month).
 * `keep`: the list's other URL parameters (filters), carried along.
 */
export function PeriodPicker({ range, date, today, label, keep }: { range: Range; date: string; today: string; label: string; keep: Record<string, string> }) {
  const [open, setOpen] = useState(false)
  const sel = utc(date)
  // the month (Day, Week) or year (Month) on show; starts at the selected date
  const [view, setView] = useState({ y: sel.getUTCFullYear(), m: sel.getUTCMonth() })
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc) }
  }, [open])
  const href = (d: string) => `/?${new URLSearchParams({ range, ...(d !== today && { date: d }), ...keep })}`
  const go = () => setOpen(false)
  const step = (n: number) => setView(({ y, m }) => (range === 'month' ? { y: y + n, m } : { y: y + Math.floor((m + n) / 12), m: (((m + n) % 12) + 12) % 12 }))

  // Monday-first weeks covering the month on show
  const first = new Date(Date.UTC(view.y, view.m, 1))
  const start = new Date(first.getTime() - ((first.getUTCDay() + 6) % 7) * DAY)
  const weeks = Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, d) => new Date(start.getTime() + (w * 7 + d) * DAY)))
    .filter((week, i) => i < 4 || week[0].getUTCMonth() === view.m)
  const selWeek = ymd(new Date(sel.getTime() - ((sel.getUTCDay() + 6) % 7) * DAY))

  return (
    <div className="pp" ref={box}>
      <button type="button" className="period-label" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)}>
        {label} <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className={`pp-pop pp-${range}`} role="dialog" aria-label={`Choose a ${range}`}>
          <div className="pp-head">
            <button type="button" className="link" aria-label={range === 'month' ? 'Previous year' : 'Previous month'} onClick={() => step(-1)}>‹</button>
            <strong>{range === 'month' ? view.y : `${monthName(view.y, view.m)} ${view.y}`}</strong>
            <button type="button" className="link" aria-label={range === 'month' ? 'Next year' : 'Next month'} onClick={() => step(1)}>›</button>
          </div>
          {range === 'month' ? (
            <div className="pp-months">
              {Array.from({ length: 12 }, (_, m) => {
                const d = ymd(new Date(Date.UTC(view.y, m, 1)))
                const chosen = sel.getUTCFullYear() === view.y && sel.getUTCMonth() === m
                return <Link key={m} href={href(d)} onClick={go} aria-current={chosen ? 'date' : undefined}>{monthName(view.y, m, 'short')}</Link>
              })}
            </div>
          ) : (
            <table className="pp-grid">
              <thead><tr>{['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => <th key={d} scope="col">{d}</th>)}</tr></thead>
              <tbody>
                {weeks.map((week) => (
                  <tr key={ymd(week[0])} className={range === 'week' && ymd(week[0]) === selWeek ? 'chosen' : undefined}>
                    {week.map((d) => {
                      const k = ymd(d)
                      return (
                        <td key={k}>
                          <Link href={href(k)} onClick={go} className={[d.getUTCMonth() !== view.m && 'other', k === today && 'today'].filter(Boolean).join(' ') || undefined}
                            aria-current={range === 'day' && k === date ? 'date' : undefined}>{d.getUTCDate()}</Link>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="pp-foot"><Link href={href(today)} onClick={go}>Today</Link></div>
        </div>
      )}
    </div>
  )
}
