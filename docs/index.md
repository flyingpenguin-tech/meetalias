---
hide: [navigation]
---

# {{ app }}

**Self-hosted Google Meet and Microsoft Teams scheduling for small teams.** Create meetings with branded links and branded invites, keep a record of every client meeting, and let clients book time with you on your own booking pages.

![The meetings list](assets/screens/meetings.png)

<div class="grid cards" markdown>

-   :material-calendar-plus: **Meetings in one step**

    ---

    One form creates the calendar event with its Meet or Teams link, then sends a branded invite from your own Gmail or Outlook.

    [:octicons-arrow-right-24: Meetings](guide/meetings.md)

-   :material-link-variant: **Links you'd want to share**

    ---

    Every meeting gets a readable link like `meet.example.com/m/acme-weekly` instead of a long Meet or Teams address. A weekly series keeps one link.

    [:octicons-arrow-right-24: Vanity links](guide/meetings.md#the-meeting-link)

-   :material-account-group: **Client records**

    ---

    Companies, their contacts and every past and upcoming meeting with them. Online bookings are matched to the right client automatically.

    [:octicons-arrow-right-24: Clients](guide/clients.md)

-   :material-calendar-clock: **Booking pages**

    ---

    Calendly-style pages with your photo, meeting types and weekly hours. Busy times from your calendar are always left out.

    [:octicons-arrow-right-24: Booking pages](guide/booking-pages.md)

-   :material-domain: **Several sites, one install**

    ---

    Serve several brands from one installation, each with its own domain, name, colour, logo, clients and booking pages.

    [:octicons-arrow-right-24: Sites and branding](self-hosting/brands.md)

-   :material-shield-lock: **Yours to host**

    ---

    Docker Compose with Postgres and Caddy (automatic HTTPS). Hardened containers, no third-party services besides Google or Microsoft.

    [:octicons-arrow-right-24: Self-hosting](self-hosting/index.md)

</div>

## Who these docs are for

| You are… | Start here |
|---|---|
| A **team member** using {{ app }} every day | [User guide](guide/index.md) |
| Someone **booking a meeting** through a booking page | [Booking a meeting](booking/index.md) |
| An **admin** installing and running {{ app }} | [Self-hosting](self-hosting/index.md) |
| A **developer** changing the code | [Development](development/index.md) |

## How it fits together

```mermaid
flowchart LR
  staff([Team member]) -- signs in with Google or Microsoft --> app[{{ app }}]
  client([Client]) -- books on a booking page --> app
  app -- creates events with Meet or Teams links --> cal[(Google Calendar or Outlook)]
  app -- sends branded invites --> gmail[(Gmail or Outlook)]
  app -- stores meetings, clients, settings --> db[(Postgres)]
  invitee([Attendees]) -- open meet.example.com/m/... --> app -- redirect --> meet[Google Meet or Teams]
```

{{ app }} works with **Google Workspace** or **Microsoft 365**, one per install: team members sign in with their company Google or Microsoft accounts, meetings live in their own calendars, and invites go out from their own mailboxes.

## License

{{ app }} is free software under the [GNU Affero General Public License v3.0 or later](https://www.gnu.org/licenses/agpl-3.0.html). If you run a modified version for others over a network, you must offer them its source code.
