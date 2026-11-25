import { randomUUID } from 'node:crypto'
import { ProviderAuthError, WORDS, type CalendarEvent, type EventInput, type Provider, type Interval, type Words } from './types'

/** In-memory provider for tests and GOOGLE_FAKE=1 runs. Inspect `events` and `sent`. */
export class FakeProvider implements Provider {
  events = new Map<string, EventInput & { userId: number; cancelled: boolean }>()
  sent: { userId: number; mime: string }[] = []
  failNext: string | null = null
  /** Tests flip this to act like Microsoft, whose Exchange sends the invites. */
  sendsInvites = false
  words: Words = WORDS.google
  /** Extra busy time per user, e.g. private appointments not created by the app. */
  busy = new Map<number, Interval[]>()
  /** Events in a user's calendars that weren't made in the app, by user and calendar id ('primary'). */
  calendars = new Map<number, Map<string, CalendarEvent[]>>()
  /** Users whose provider access is revoked: every call throws ProviderAuthError. */
  revoked = new Set<number>()

  private maybeFail(op: string, userId: number) {
    if (this.revoked.has(userId)) throw new ProviderAuthError(`fake: user ${userId} revoked`)
    if (this.failNext === op) {
      this.failNext = null
      throw new Error(`fake ${op} failure`)
    }
  }

  async createEvent(userId: number, ev: EventInput) {
    this.maybeFail('createEvent', userId)
    const eventId = randomUUID().replace(/-/g, '')
    this.events.set(eventId, { ...ev, userId, cancelled: false })
    return { eventId, icalUid: `${eventId}@google.com`, meetUrl: `https://meet.google.com/fake-${eventId.slice(0, 10)}` }
  }
  async updateEvent(userId: number, eventId: string, ev: EventInput) {
    this.maybeFail('updateEvent', userId)
    const e = this.events.get(eventId)
    if (!e || e.userId !== userId) throw new Error(`fake: no event ${eventId} for user ${userId}`)
    this.events.set(eventId, { ...e, ...ev })
  }
  async cancelEvent(userId: number, eventId: string) {
    this.maybeFail('cancelEvent', userId)
    const e = this.events.get(eventId)
    if (!e || e.userId !== userId) throw new Error(`fake: no event ${eventId} for user ${userId}`)
    e.cancelled = true
  }
  // shortcut: recurring events count only their first occurrence as busy; enough for tests.
  async freeBusy(userId: number, from: Date, to: Date) {
    this.maybeFail('freeBusy', userId)
    const own = [...this.events.values()].filter((e) => e.userId === userId && !e.cancelled).map((e) => ({ start: e.start, end: e.end }))
    // like Google: touching and overlapping blocks come back merged
    const merged: { start: Date; end: Date }[] = []
    for (const b of [...own, ...(this.busy.get(userId) ?? [])].sort((x, y) => x.start.getTime() - y.start.getTime())) {
      const last = merged.at(-1)
      if (last && b.start <= last.end) last.end = new Date(Math.max(last.end.getTime(), b.end.getTime()))
      else merged.push({ ...b })
    }
    return merged.filter((b) => b.start < to && b.end > from)
  }
  async getEvent(userId: number, eventId: string) {
    this.maybeFail('getEvent', userId)
    const e = this.events.get(eventId)
    if (!e) return null
    return { cancelled: e.cancelled, title: e.title, start: e.start, end: e.end }
  }
  /** Adds an event to a user's calendar, as if made outside the app. */
  addCalendarEvent(userId: number, ev: Partial<CalendarEvent> & { start: Date; end: Date }, calendarId = 'primary') {
    const id = ev.eventId ?? randomUUID().replace(/-/g, '')
    const full: CalendarEvent = { eventId: id, icalUid: `${id}@google.com`, title: 'Outside event', allDay: false, location: '', videoUrl: '', openUrl: `https://calendar.google.com/event?eid=${id}`, declined: false, cancelled: false, ...ev }
    const cals = this.calendars.get(userId) ?? new Map<string, CalendarEvent[]>()
    cals.set(calendarId, [...(cals.get(calendarId) ?? []), full])
    this.calendars.set(userId, cals)
    return full
  }
  // shortcut: app-made series show as their first occurrence only; enough for tests.
  async listEvents(userId: number, calendarId: string, from: Date, to: Date) {
    this.maybeFail('listEvents', userId)
    const own: CalendarEvent[] = calendarId !== 'primary' ? [] : [...this.events].filter(([, e]) => e.userId === userId).map(([id, e]) => ({
      eventId: id, icalUid: `${id}@google.com`, title: e.title, start: e.start, end: e.end, allDay: false, location: '', videoUrl: '', openUrl: '', declined: false, cancelled: e.cancelled,
    }))
    return [...own, ...(this.calendars.get(userId)?.get(calendarId) ?? [])].filter((e) => e.start < to && e.end > from)
  }
  async sendEmail(userId: number, mime: string) {
    this.maybeFail('sendEmail', userId)
    this.sent.push({ userId, mime })
  }
  reset() {
    this.events.clear()
    this.sent = []
    this.failNext = null
    this.sendsInvites = false
    this.words = WORDS.google
    this.revoked.clear()
    this.busy.clear()
    this.calendars.clear()
  }
}
