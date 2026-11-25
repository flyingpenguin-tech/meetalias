export type EventInput = {
  title: string
  description: string
  start: Date
  end: Date
  timezone: string
  attendees: string[]
  /** One RRULE line, e.g. "RRULE:FREQ=WEEKLY;INTERVAL=2", or null for a one-off meeting. */
  recurrence: string | null
}

/** What sync needs to know about an event as the provider has it now. For a series this is the series itself, not single occurrences. */
export type EventState = { cancelled: boolean; title: string; start: Date; end: Date }

export type Interval = { start: Date; end: Date }

/** An event in one of the user's calendars, as the provider lists it; recurring events come as single occurrences. */
export type CalendarEvent = {
  eventId: string
  icalUid: string
  title: string
  /** For all-day events: midnight UTC of the first day, and of the day after the last (the provider's dates). */
  start: Date
  end: Date
  allDay: boolean
  location: string
  /** Meet or Teams link, '' when none. */
  videoUrl: string
  /** Opens the event in Google Calendar or Outlook. */
  openUrl: string
  /** The user said no to it. */
  declined: boolean
  cancelled: boolean
}

export type CreatedEvent = { eventId: string; icalUid: string; meetUrl: string }

/** The provider's own names for things, shown in the interface. */
export type Words = { name: string; meeting: string; calendar: string; mail: string; account: string }

export const WORDS = {
  google: { name: 'Google', meeting: 'Google Meet', calendar: 'Google Calendar', mail: 'Gmail', account: 'Google account' },
  microsoft: { name: 'Microsoft', meeting: 'Teams meeting', calendar: 'Outlook', mail: 'Outlook', account: 'Microsoft account' },
} satisfies Record<string, Words>

/** Everything the app does with the calendar and mail provider (Google, Microsoft), acting as user `userId`. */
export interface Provider {
  /**
   * True when the provider emails attendees its own invites, updates and cancellations (Exchange does).
   * Then the app's branded mail is only a note on create/booking, without .ics, and nothing on reschedule or cancel.
   * Google's own notification emails are always off, so the app sends the full branded invites.
   */
  readonly sendsInvites: boolean
  readonly words: Words
  createEvent(userId: number, ev: EventInput): Promise<CreatedEvent>
  updateEvent(userId: number, eventId: string, ev: EventInput): Promise<void>
  /** `reason` goes to attendees with the cancellation, where the provider sends it (Exchange does). */
  cancelEvent(userId: number, eventId: string, reason?: string): Promise<void>
  /** Busy intervals in the user's primary calendar between `from` and `to`. */
  freeBusy(userId: number, from: Date, to: Date): Promise<Interval[]>
  /** Null when the event no longer exists. */
  getEvent(userId: number, eventId: string): Promise<EventState | null>
  /** Events in calendar `calendarId` ('primary' = the user's own) overlapping [from, to). Optional until Microsoft has it. */
  listEvents?(userId: number, calendarId: string, from: Date, to: Date): Promise<CalendarEvent[]>
  /** Sends a raw RFC 822 message from the user's mailbox. */
  sendEmail(userId: number, mime: string): Promise<void>
}

/** The user's provider access is gone (revoked, expired, never granted). They must sign in again. */
export class ProviderAuthError extends Error {
  /** `shown`: what the broken-access banner says, when the fix is the admin's rather than a new sign-in. */
  constructor(message: string, readonly shown?: string) {
    super(message)
  }
}
