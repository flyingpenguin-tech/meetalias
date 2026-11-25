// Building a formatter costs ~13x more than using one, and slots and series convert thousands of times: one per zone.
const formatters = new Map<string, Intl.DateTimeFormat>()
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    })
    // zone names are case-insensitive, so visitors could send endless spellings: a cap keeps the map small (~600 real zones)
    if (formatters.size >= 1000) formatters.clear()
    formatters.set(tz, f)
  }
  return f
}

// Offset (ms) of `tz` from UTC at instant `at`.
export function offsetAt(at: number, tz: string): number {
  const p = Object.fromEntries(formatter(tz).formatToParts(new Date(at)).map((x) => [x.type, Number(x.value)]))
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1000) * 1000
}

/** "2026-11-17T10:00" wall-clock time in `tz` → UTC Date. Null if malformed or tz invalid. */
export function zonedToUtc(local: string, tz: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local)
  if (!m || !isValidTimeZone(tz)) return null
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])
  const first = wall - offsetAt(wall, tz)
  // second pass fixes instants that land on the other side of a DST switch
  return new Date(wall - offsetAt(first, tz))
}

/** UTC Date → "2026-11-17T10:00" in `tz` (for datetime-local inputs). */
export function utcToZonedInput(d: Date, tz: string): string {
  return new Date(d.getTime() + offsetAt(d.getTime(), tz)).toISOString().slice(0, 16)
}

export function formatRange(start: Date, end: Date, tz: string): string {
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' })
  return `${day.format(start)}, ${time.format(start)} – ${time.format(end)} (${tz})`
}

export function isValidTimeZone(tz: string): boolean {
  try {
    formatter(tz)
    return true
  } catch {
    return false
  }
}
