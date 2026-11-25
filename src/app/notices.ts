// Fixed texts for /meetings/[id]?notice=&warn= codes, so a crafted link can't show its own words.
export const NOTICES: Record<string, string> = {
  created: 'Meeting created and invites sent.',
  updated: 'Meeting updated.',
  cancelled: 'Meeting cancelled and attendees notified.',
  booked: 'Booking confirmed and the invite sent.',
  instant: 'Instant meeting: your calendar is blocked for the next 30 minutes. Share the link, and use “End now” when you’re done.',
  ended: 'Meeting ended: your calendar is free from now.',
  deleted: 'Meeting deleted.',
  cleared: 'Cancelled meetings deleted.',
}

export const GOOGLE_LOST = 'Your Google or Microsoft access has expired or was revoked. Use “Sign in again” at the top of the page, then retry.'

export const WARNINGS: Record<string, string> = {
  email: 'The meeting was saved, but some emails could not be sent. Please let the guests know yourself.',
  google: GOOGLE_LOST,
}
