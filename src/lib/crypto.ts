import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

function key(purpose: string) {
  const secret = process.env.SECRET_KEY
  if (!secret || secret.length < 32) throw new Error('SECRET_KEY must be set (32+ chars)')
  return createHash('sha256').update(`${purpose}:${secret}`).digest()
}

export function encrypt(plain: string): string {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key('enc'), iv)
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()])
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64url')).join('.')
}

export function decrypt(token: string): string {
  const [iv, tag, data] = token.split('.').map((s) => Buffer.from(s, 'base64url'))
  if (iv?.length !== 12 || tag?.length !== 16 || !data) throw new Error('malformed encrypted value')
  const d = createDecipheriv('aes-256-gcm', key('enc'), iv, { authTagLength: 16 })
  d.setAuthTag(tag)
  return Buffer.concat([d.update(data), d.final()]).toString('utf8')
}

/** What a signed token is for; each gets its own key, so one kind can never pass as another. */
export type TokenPurpose = 'session' | 'booking' | 'hold' | 'setup' | 'domain'

export function sign(payload: object, purpose: TokenPurpose): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${body}.${createHmac('sha256', key(`sig:${purpose}`)).update(body).digest('base64url')}`
}

/** The payload, or null when the signature is wrong. Callers still check the payload's shape. */
export function verify<T>(token: string | undefined, purpose: TokenPurpose): Partial<T> | null {
  if (!token) return null
  const [body, sig, extra] = token.split('.')
  if (!body || !sig || extra !== undefined) return null
  // compare the exact text: base64 decoding ignores spare bits, so a changed last character could still decode equal
  const expected = Buffer.from(createHmac('sha256', key(`sig:${purpose}`)).update(body).digest('base64url'))
  const given = Buffer.from(sig)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  try {
    const v = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    return v && typeof v === 'object' ? (v as Partial<T>) : null
  } catch {
    return null
  }
}
