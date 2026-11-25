export class ValidationError extends Error {
  constructor(public fields: Record<string, string>) {
    super(Object.values(fields).join(' '))
  }
}
export class NotFoundError extends Error {}

export const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/

/** A database id from a URL or form: a positive int4, else null (so bad input is "not found", never a SQL error). */
export function toId(v: unknown): number | null {
  const s = String(v ?? '')
  if (!/^[1-9]\d{0,9}$/.test(s)) return null
  const n = Number(s)
  return n <= 2147483647 ? n : null
}
