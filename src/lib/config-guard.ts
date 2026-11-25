import { existsSync } from 'node:fs'
import { brandsFile, readBrands, type Brand } from './brands-config'
import { readLimits } from './limits'

// Pure startup checks; the server refuses to start when any problem is found.

type Env = Record<string, string | undefined>

/** Checks of the environment, and of a brands file when there is one (it's only imported once, but a broken one should say so; a missing one is fine). */
export function configProblems(env: Env): string[] {
  const problems: string[] = []
  if (!env.SECRET_KEY || env.SECRET_KEY.length < 32) problems.push('SECRET_KEY must be set and at least 32 characters.')
  problems.push(...readLimits(env).problems)
  const file = brandsFile(env)
  if (existsSync(file)) {
    try {
      readBrands(file)
    } catch (e) {
      problems.push((e as Error).message)
    }
  }
  return problems
}

/** Checks of the brands in the database, once they are loaded. */
export function brandProblems(brands: Pick<Brand, 'key' | 'url'>[], env: Env): string[] {
  const problems: string[] = []
  const fake = env.GOOGLE_FAKE === '1'
  const https = brands.filter((b) => b.url.startsWith('https://')).map((b) => b.key)
  // fake Google means anyone can log in via /api/auth/test-login: only ever on http (local/test) URLs
  if (fake && https.length) problems.push(`GOOGLE_FAKE=1 is not allowed with https brand URLs (${https.join(', ')}).`)
  if (env.NODE_ENV === 'production' && !fake) {
    const http = brands.filter((b) => !b.url.startsWith('https://')).map((b) => b.key)
    if (http.length) problems.push(`Brand URLs must be https in production (${http.join(', ')}).`)
  }
  return problems
}

/** Startup check failed: throwing in register() only logs and leaves the server hanging, so exit for Docker and the deploy to see it. */
export function refuse(problems: string[]): never {
  console.error(`Refusing to start:\n- ${problems.join('\n- ')}`)
  process.exit(1)
}
