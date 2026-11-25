import { zonedToUtc } from './time'

/** A bookable range on one weekday, in minutes from local midnight. ISO weekday: 1 = Monday. */
export type HoursRange = { weekday: number; startMin: number; endMin: number }
export type Interval = { start: Date; end: Date }

export type SlotParams = {
  hours: HoursRange[]
  /** Organizer's timezone; hours are wall-clock times in it. */
  timezone: string
  durationMin: number
  bufferMin: number
  minNoticeMin: number
  horizonDays: number
  busy: Interval[]
  now: Date
  /** Only slots starting in [from, to). */
  from: Date
  to: Date
}

const DAY = 24 * 3600_000
const pad = (n: number) => String(n).padStart(2, '0')

/** Slot spacing: the meeting length for short meetings, otherwise every 30 minutes. */
export const stepFor = (durationMin: number) => Math.min(durationMin, 30)

/** Start times (UTC) a client can book. Pure: everything it needs comes in through `p`. */
export function computeSlots(p: SlotParams): Date[] {
  const dur = p.durationMin * 60_000
  const buf = p.bufferMin * 60_000
  const earliest = Math.max(p.from.getTime(), p.now.getTime() + p.minNoticeMin * 60_000)
  const latest = Math.min(p.to.getTime(), p.now.getTime() + p.horizonDays * DAY)
  if (earliest >= latest) return []
  const step = stepFor(p.durationMin)
  const out = new Set<number>()

  // walk local calendar days, one extra on each side to cover timezone offsets
  for (let t = earliest - DAY; t < latest + DAY; t += DAY) {
    const day = new Date(t).toISOString().slice(0, 10) // a UTC date is close enough to pick candidate local days
    const weekday = ((new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7) + 1
    for (const h of p.hours.filter((x) => x.weekday === weekday)) {
      const rangeEnd = zonedToUtc(`${day}T${pad(Math.floor(h.endMin / 60) % 24)}:${pad(h.endMin % 60)}`, p.timezone)!
      const rangeEndMs = h.endMin === 1440 ? zonedToUtc(`${day}T00:00`, p.timezone)!.getTime() + DAY : rangeEnd.getTime()
      for (let m = h.startMin; m + p.durationMin <= h.endMin; m += step) {
        const s = zonedToUtc(`${day}T${pad(Math.floor(m / 60))}:${pad(m % 60)}`, p.timezone)!.getTime()
        if (s < earliest || s >= latest || s + dur > rangeEndMs) continue
        // buffers keep a gap on both sides of anything already in the calendar
        if (p.busy.some((b) => b.start.getTime() < s + dur + buf && b.end.getTime() > s - buf)) continue
        out.add(s)
      }
    }
  }
  return [...out].sort((a, b) => a - b).map((ms) => new Date(ms))
}

/** "09:00-12:00, 13:00-17:00" → minute ranges; throws on bad input. */
export function parseRanges(text: string): { startMin: number; endMin: number }[] {
  if (!text.trim()) return []
  return text.split(',').map((part) => {
    const m = /^\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*$/.exec(part)
    if (!m) throw new Error(`“${part.trim()}” is not like 09:00-17:00`)
    const startMin = +m[1] * 60 + +m[2]
    const endMin = +m[3] * 60 + +m[4]
    if (+m[2] > 59 || +m[4] > 59 || startMin >= endMin || endMin > 1440) throw new Error(`“${part.trim()}” is not a valid range`)
    return { startMin, endMin }
  })
}

export const formatRanges = (r: { startMin: number; endMin: number }[]) =>
  r.map((x) => `${pad(Math.floor(x.startMin / 60))}:${pad(x.startMin % 60)}-${pad(Math.floor(x.endMin / 60))}:${pad(x.endMin % 60)}`).join(', ')
