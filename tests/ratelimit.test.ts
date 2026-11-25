import { expect, it } from 'vitest'
import { allow, clientIp } from '@/lib/ratelimit'

it('allows up to max per window per key, then again after the window', () => {
  const t = 1_000_000
  expect([1, 2, 3].map(() => allow('a', 2, 1000, t))).toEqual([true, true, false])
  expect(allow('b', 2, 1000, t)).toBe(true) // other keys unaffected
  expect(allow('a', 2, 1000, t + 1001)).toBe(true)
})

it('takes the client IP the proxy added, not one the visitor sent', () => {
  expect(clientIp(new Headers({ 'x-forwarded-for': '1.2.3.4, 198.51.100.7' }))).toBe('198.51.100.7')
  expect(clientIp(new Headers({ 'x-forwarded-for': '198.51.100.7' }))).toBe('198.51.100.7')
  expect(clientIp(new Headers())).toBe('unknown')
})
