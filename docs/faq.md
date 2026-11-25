# FAQ

## Using it

**Can clients join without a Google or Microsoft account?**
:   Yes. The meeting link opens Google Meet or Microsoft Teams, which both work in the browser. On Google Meet, guests on the invitation list are let in directly; on Teams, your organization's lobby settings decide.

**Why does the invite come from my own address?**
:   So replies reach you, and so it looks like it came from you, because it did. {{ app }} sends through your Gmail or Outlook and never reads it.

**Can I use {{ app }} with Zoom?**
:   No. It works with Google Workspace (Google Calendar and Meet) or Microsoft 365 (Outlook and Teams).

**Does it import meetings I made in my calendar?**
:   No. {{ app }} only tracks meetings created in {{ app }}. Your other events still count as busy time on booking pages.

**I moved a meeting in Google Calendar or Outlook. Did the attendees get an update?**
:   Google's or Outlook's notification settings decide that, not {{ app }}. {{ app }} picks up the new time within about 10 minutes but doesn't send its own update. Move meetings in {{ app }} to send a branded update.

**Why can't a client choose a time 10 minutes from now?**
:   The meeting type's *minimum notice* (4 hours by default). Change it under *More options*.

**Can two people share one booking page?**
:   Not yet. Each booking page belongs to one person.

## Running it

**Does it work with personal Gmail or Outlook.com accounts?**
:   No. It needs Google Workspace or Microsoft 365. On Google it's an *Internal* OAuth app, which keeps Calendar and Gmail access free of Google's app verification; on Microsoft only member accounts of your own tenant can sign in.

**How much does it cost to run?**
:   A small VPS. There are no paid services besides your existing Google Workspace or Microsoft 365.

**Can I run it without Docker?**
:   Yes, if you provide Node.js 22+, Postgres and an HTTPS reverse proxy that sets `X-Forwarded-Host` and `X-Forwarded-For`. The Docker setup is the supported path, though.

**Where's the data?**
:   In your Postgres database, plus the events in each person's Google or Outlook calendar. Nothing goes to any other service.

**Can I change the limits on bookings?**
:   Yes. Each one has an environment variable, listed with its default in [limits](self-hosting/configuration.md#limits). Set it in `.env` and restart.
