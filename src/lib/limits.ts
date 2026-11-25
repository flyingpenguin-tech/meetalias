/**
 * Built-in limits. Each one can be changed with the environment variable of the same name, read at start; a value that
 * isn't a whole number in range stops the app (configProblems), so a typo never quietly loosens abuse protection.
 * [default, min, max]. Documented in docs/self-hosting/configuration.md#limits.
 */
const RANGES = {
  SESSION_DAYS: [7, 1, 365], // idle timeout, renewed while in use
  BOOKING_HOLD_MINUTES: [30, 5, 1440], // a requested time waits this long for the booker's email confirmation
  CONFIRMATION_LINKS_PER_EMAIL: [1, 1, 20], // waiting confirmation links per booker email
  BOOKINGS_PER_DAY: [8, 1, 1000], // online bookings per host in any 24 hours
  UPCOMING_PER_EMAIL: [2, 1, 1000], // upcoming online bookings with one host per booker email…
  UPCOMING_PER_DOMAIN: [4, 1, 1000], // …and per company email domain
  BOOKING_ATTEMPTS_PER_HOUR: [10, 1, 10000], // per visitor IP
  BOOKING_CHANGES_PER_HOUR: [10, 1, 10000], // reschedules, cancels and confirmations per visitor IP
  HOST_ACTIONS_PER_HOUR: [30, 1, 10000], // valid public requests per host: each sends mail from the host's mailbox
  MAX_RESCHEDULES: [3, 0, 100], // client reschedules of one booking
  LINK_OPENS_PER_MINUTE: [30, 1, 100000], // meeting link (/m/…) opens per visitor IP
  SLOT_LOOKUPS_PER_MINUTE: [120, 1, 100000], // free-time lookups per visitor IP
  SYNC_MINUTES: [10, 1, 1440], // calendar sync interval
  MAX_IMAGE_KB: [256, 16, 900], // profile photos and brand logos (uploads are capped at 1 MB)
} as const

export type LimitKey = keyof typeof RANGES
type Env = Record<string, string | undefined>

/** The limits from `env`, with the defaults where a variable is unset, and a message for every value out of range. */
export function readLimits(env: Env): { limits: Record<LimitKey, number>; problems: string[] } {
  const limits = {} as Record<LimitKey, number>
  const problems: string[] = []
  for (const [key, [def, min, max]] of Object.entries(RANGES) as [LimitKey, readonly [number, number, number]][]) {
    const raw = env[key]?.trim()
    const n = raw ? Number(raw) : def
    if (!Number.isInteger(n) || n < min || n > max) {
      problems.push(`${key} must be a whole number from ${min} to ${max} (default ${def}), not "${raw}".`)
      limits[key] = def
    } else limits[key] = n
  }
  return { limits, problems }
}

export const LIMITS = readLimits(process.env).limits
