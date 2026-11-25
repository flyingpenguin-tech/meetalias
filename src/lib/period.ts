import { utcToZonedInput, zonedToUtc } from './time'

// The Day / Week / Month periods of the meeting list, in the person's timezone. Weeks start on Monday.
export const RANGES = ['day', 'week', 'month'] as const
export type Range = (typeof RANGES)[number]
export const isRange = (v: unknown): v is Range => RANGES.includes(v as Range)

const DAY = 864e5
const ymd = (d: Date) => d.toISOString().slice(0, 10)
const utcDay = (date: string) => new Date(`${date}T00:00:00Z`)

/** Today's date (YYYY-MM-DD) in `tz`. */
export const todayIn = (tz: string, now = new Date()) => utcToZonedInput(now, tz).slice(0, 10)

/** A YYYY-MM-DD that is a real date, else null. */
export const validDate = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && ymd(utcDay(v)) === v ? v : null)

/** The period of `range` containing local date `date`: its instants [from, to), and the dates to step to. */
export function periodOf(range: Range, date: string, tz: string) {
  const d = utcDay(date)
  let start: Date, end: Date, prev: Date
  if (range === 'day') [start, end, prev] = [d, new Date(d.getTime() + DAY), new Date(d.getTime() - DAY)]
  else if (range === 'week') {
    start = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY)
    ;[end, prev] = [new Date(start.getTime() + 7 * DAY), new Date(start.getTime() - 7 * DAY)]
  } else {
    start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1))
    ;[end, prev] = [new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)), new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1))]
  }
  const fmt = (x: Date, o: Intl.DateTimeFormatOptions) => x.toLocaleDateString('en-GB', { timeZone: 'UTC', ...o })
  const last = new Date(end.getTime() - DAY)
  const label =
    range === 'day' ? fmt(start, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    : range === 'month' ? fmt(start, { month: 'long', year: 'numeric' })
    : start.getUTCMonth() === last.getUTCMonth() ? `${fmt(start, { day: 'numeric' })} – ${fmt(last, { day: 'numeric', month: 'long', year: 'numeric' })}`
    : `${fmt(start, { day: 'numeric', month: 'short', ...(start.getUTCFullYear() !== last.getUTCFullYear() && { year: 'numeric' }) })} – ${fmt(last, { day: 'numeric', month: 'short', year: 'numeric' })}`
  return { from: zonedToUtc(`${ymd(start)}T00:00`, tz)!, to: zonedToUtc(`${ymd(end)}T00:00`, tz)!, prev: ymd(prev), next: ymd(end), label }
}

/** Remembers the last Day / Week / Month choice in this browser. */
export const RANGE_COOKIE = 'meetings_range'
