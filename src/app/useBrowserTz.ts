import { useSyncExternalStore } from 'react'

const never = () => () => {}

/** The visitor's timezone; null on the server and while hydrating, so server and browser HTML match. */
export const useBrowserTz = () => useSyncExternalStore(never, () => Intl.DateTimeFormat().resolvedOptions().timeZone || null, () => null)
