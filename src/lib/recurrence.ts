import { utcToZonedInput, zonedToUtc } from './time'

/** Repeat every `every` days or weeks; `count` occurrences in total, or open-ended when null. */
export type Repeat = { freq: 'daily' | 'weekly'; every: 1 | 2; count: number | null }

const DAY = 24 * 3600_000
const period = (r: Repeat) => r.every * (r.freq === 'daily' ? DAY : 7 * DAY)

export function toRrule(r: Repeat | null): string | null {
  if (!r) return null
  return `RRULE:FREQ=${r.freq.toUpperCase()}${r.every === 2 ? ';INTERVAL=2' : ''}${r.count ? `;COUNT=${r.count}` : ''}`
}

/** Only understands rules made by toRrule. */
export function parseRrule(rule: string | null): Repeat | null {
  if (!rule) return null
  const every = /INTERVAL=2/.test(rule) ? 2 : 1
  const count = /COUNT=(\d+)/.exec(rule)?.[1]
  return { freq: /FREQ=DAILY/.test(rule) ? 'daily' : 'weekly', every, count: count ? Number(count) : null }
}

export function describeRepeat(r: Repeat | null): string {
  if (!r) return ''
  const label = r.freq === 'daily' ? (r.every === 2 ? 'Every 2 days' : 'Daily') : r.every === 2 ? 'Every 2 weeks' : 'Weekly'
  return `${label}${r.count ? `, ${r.count} times` : ''}`
}

/** Start of occurrence `k` (0-based). Keeps the wall-clock time in `tz`, like Google does across DST. */
export function occurrenceStart(first: Date, tz: string, r: Repeat, k: number): Date {
  const local = utcToZonedInput(first, tz)
  const shifted = new Date(Date.parse(local + ':00Z') + k * period(r)).toISOString().slice(0, 16)
  return zonedToUtc(shifted, tz)!
}

/** End of the last occurrence, or null for an open-ended series. */
export function seriesEnd(start: Date, end: Date, tz: string, r: Repeat): Date | null {
  if (!r.count) return null
  const last = occurrenceStart(start, tz, r, r.count - 1)
  return new Date(last.getTime() + (end.getTime() - start.getTime()))
}

/** The current or next occurrence that hasn't ended by `now`; null when the series is over. */
export function nextOccurrence(start: Date, end: Date, tz: string, r: Repeat, now: Date): { start: Date; end: Date } | null {
  const dur = end.getTime() - start.getTime()
  // jump close to `now`, then step (DST can shift an occurrence by an hour)
  let k = Math.max(0, Math.floor((now.getTime() - end.getTime()) / period(r)) - 1)
  for (;; k++) {
    if (r.count && k >= r.count) return null
    const s = occurrenceStart(start, tz, r, k)
    if (s.getTime() + dur >= now.getTime()) return { start: s, end: new Date(s.getTime() + dur) }
  }
}

/** Occurrences of a series overlapping [from, to), at most `max`. */
export function occurrencesBetween(start: Date, end: Date, tz: string, r: Repeat, from: Date, to: Date, max = 400): { start: Date; end: Date }[] {
  const dur = end.getTime() - start.getTime()
  const out: { start: Date; end: Date }[] = []
  // jump close to `from`, then step (DST can shift an occurrence by an hour)
  for (let k = Math.max(0, Math.floor((from.getTime() - end.getTime()) / period(r)) - 1); out.length < max; k++) {
    if (r.count && k >= r.count) break
    const s = occurrenceStart(start, tz, r, k)
    if (s >= to) break
    if (s.getTime() + dur > from.getTime()) out.push({ start: s, end: new Date(s.getTime() + dur) })
  }
  return out
}
