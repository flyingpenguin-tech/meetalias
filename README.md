# MeetAlias

Simple, lightweight meeting scheduling for Google Meet and Microsoft Teams: readable meeting links, invitations in your own colours, booking pages, and a meeting history for every client. Open source, on your own server.

- **Readable links**: `meet.yourcompany.com/m/kickoff` instead of `meet.google.com/abc-defg-hij`.
- **One form for meetings**: the calendar event, its Meet or Teams link, and an invitation from your own Gmail or Outlook.
- **Booking pages** where clients pick a time, confirm by email, and reschedule or cancel themselves.
- **Clients**: every meeting filed under its client.
- **Brands**: one install can serve several brands, each on its own domain with its own name, colour and logo.

![The meetings list](docs/assets/screens/meetings.png)

| A client's booking page | The invitation they get |
|---|---|
| ![Booking a time](docs/assets/screens/booking-form.png) | ![An invitation email](docs/assets/screens/invite-email.png) |

It is small on purpose: no workflow builders, no CRM, no payments, no tracking. Your data stays in your own database; nothing reports back to anyone.

Website: <https://meetalias.com> · Docs: <https://meetalias.com/docs/>

## Documentation

The [`docs/`](docs/) folder, published at [meetalias.com/docs](https://meetalias.com/docs/):

- [User guide](docs/guide/index.md)
- [Self-hosting](docs/self-hosting/index.md): [install](docs/self-hosting/install.md), [Google Workspace setup](docs/self-hosting/google.md), [Microsoft 365 setup](docs/self-hosting/microsoft.md), [configuration](docs/self-hosting/configuration.md), [operations](docs/self-hosting/operations.md)
- [Development](docs/development/index.md)

## Quick start (self-hosting)

You need a server with Docker, a domain pointing at it, and admin access to your Google Workspace or Microsoft 365.

```sh
cp .env.example .env && chmod 600 .env        # fill it in; see docs/self-hosting/configuration.md
docker compose build app
docker compose up -d db && docker compose run --rm migrate
docker compose up -d
docker compose logs app | grep -A1 "setup link"  # open it: the wizard connects Google or Microsoft
```

The [install guide](docs/self-hosting/install.md) goes through it step by step.

## Quick start (development)

```sh
npm install
docker compose -f docker-compose.dev.yml up -d
npm run dev          # http://localhost:3000
npm test && npm run e2e
```

See [contributing](CONTRIBUTING.md) before opening a pull request, and [SECURITY.md](SECURITY.md) to report a vulnerability.

## Hosting

Don't want to run it yourself? [Flying Penguin](https://www.flyingpenguin.tech), who make MeetAlias, host it for you on your own domain: see [pricing](https://meetalias.com/#pricing).

## License

[GNU AGPL v3.0 or later](LICENSE). If you run a modified version for others over a network, you must offer them its source.

Google, Google Meet, Google Workspace and Gmail are trademarks of Google LLC. Microsoft 365, Outlook and Microsoft Teams are trademarks of Microsoft Corporation. MeetAlias is not affiliated with or endorsed by Google or Microsoft.
