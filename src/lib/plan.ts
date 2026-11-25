/**
 * Hosted plan limits, from the environment: MAX_USERS (people), MAX_BRANDS, MAX_PAGES (booking pages per person).
 * Unset or not a positive number = no limit, as on every self-hosted install.
 */
export const planLimit = (key: 'MAX_USERS' | 'MAX_BRANDS' | 'MAX_PAGES', env: Record<string, string | undefined> = process.env) =>
  Number(env[key]) > 0 ? Math.floor(Number(env[key])) : null

/** "1 brand", "3 booking pages" */
export const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
