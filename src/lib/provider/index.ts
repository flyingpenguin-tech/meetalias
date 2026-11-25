import { FakeProvider } from './fake'
import { realGoogle } from '../google/real'
import { realMicrosoft } from '../microsoft/real'
import { WORDS, type Provider } from './types'

export * from './types'

// on globalThis: Next loads this module once per bundle, all in one process
const g = globalThis as unknown as { __fakeProvider?: FakeProvider; __providerKind?: 'google' | 'microsoft' }
export const fakeProvider = (g.__fakeProvider ??= new FakeProvider())
export const isFake = process.env.GOOGLE_FAKE === '1'

/** Picks the real provider from the install settings; called at startup and after setup saves them. */
export function setProviderKind(kind: 'google' | 'microsoft') {
  g.__providerKind = kind
  // the fake plays whichever provider the install has, so test runs of a Microsoft install read like one
  fakeProvider.words = WORDS[kind]
  fakeProvider.sendsInvites = kind === 'microsoft'
}
const current = (): Provider => (isFake ? fakeProvider : g.__providerKind === 'microsoft' ? realMicrosoft : realGoogle)

/** The calendar and mail provider of this install. */
export const provider: Provider = {
  get sendsInvites() { return current().sendsInvites },
  get words() { return current().words },
  createEvent: (...a) => current().createEvent(...a),
  updateEvent: (...a) => current().updateEvent(...a),
  cancelEvent: (...a) => current().cancelEvent(...a),
  freeBusy: (...a) => current().freeBusy(...a),
  getEvent: (...a) => current().getEvent(...a),
  get listEvents() { return current().listEvents?.bind(current()) },
  sendEmail: (...a) => current().sendEmail(...a),
}
