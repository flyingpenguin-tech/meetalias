-- Baseline: the schema as it was before numbered migrations. Idempotent, so installs that already had it just record it as applied.
CREATE TABLE IF NOT EXISTS users (
  id            serial PRIMARY KEY,
  email         text NOT NULL UNIQUE,
  name          text NOT NULL DEFAULT '',
  timezone      text NOT NULL DEFAULT 'UTC',
  refresh_token text,             -- AES-256-GCM encrypted
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS meetings (
  id              serial PRIMARY KEY,
  brand           text NOT NULL,
  organizer_id    int NOT NULL REFERENCES users(id),
  title           text NOT NULL,
  description     text NOT NULL DEFAULT '',
  starts_at       timestamptz NOT NULL,
  ends_at         timestamptz NOT NULL,
  timezone        text NOT NULL,
  google_event_id text NOT NULL,
  ical_uid        text NOT NULL,
  meet_url        text NOT NULL,
  slug            text NOT NULL UNIQUE,
  status          text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','rescheduled','cancelled')),
  source          text NOT NULL DEFAULT 'staff' CHECK (source IN ('staff','booking')),
  sequence        int NOT NULL DEFAULT 0,   -- iCalendar SEQUENCE, bumped on every change
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS meetings_organizer_start ON meetings (organizer_id, starts_at);

CREATE TABLE IF NOT EXISTS meeting_attendees (
  meeting_id int NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  email      text NOT NULL,
  name       text NOT NULL DEFAULT '',
  PRIMARY KEY (meeting_id, email)
);

-- clients, recurring meetings, sync status
CREATE TABLE IF NOT EXISTS clients (
  id         serial PRIMARY KEY,
  brand      text NOT NULL,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS clients_brand_name ON clients (brand, lower(name));

CREATE TABLE IF NOT EXISTS contacts (
  id        serial PRIMARY KEY,
  brand     text NOT NULL,  -- copy of the client's brand, so emails are unique per brand
  client_id int NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  name      text NOT NULL DEFAULT '',
  email     text NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS contacts_brand_email ON contacts (brand, email);

ALTER TABLE meetings ADD COLUMN IF NOT EXISTS client_id int REFERENCES clients(id) ON DELETE SET NULL;
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS recurrence text;            -- e.g. RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=10
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS series_ends_at timestamptz; -- end of last occurrence; NULL = open-ended series
CREATE INDEX IF NOT EXISTS meetings_client ON meetings (client_id);

ALTER TABLE users ADD COLUMN IF NOT EXISTS sync_error text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS sync_error_at timestamptz;

-- public booking
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE users ADD COLUMN IF NOT EXISTS handle text;
CREATE UNIQUE INDEX IF NOT EXISTS users_handle ON users (handle);

CREATE TABLE IF NOT EXISTS availability (
  id        serial PRIMARY KEY,
  user_id   int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  brand     text NOT NULL,
  weekday   int NOT NULL CHECK (weekday BETWEEN 1 AND 7),   -- ISO: 1 = Monday
  start_min int NOT NULL CHECK (start_min BETWEEN 0 AND 1440),
  end_min   int NOT NULL CHECK (end_min BETWEEN 0 AND 1440),
  CHECK (end_min > start_min)
);
CREATE INDEX IF NOT EXISTS availability_user ON availability (user_id, brand);

CREATE TABLE IF NOT EXISTS meeting_types (
  id             serial PRIMARY KEY,
  user_id        int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  brand          text NOT NULL,
  name           text NOT NULL,
  slug           text NOT NULL,
  duration_min   int NOT NULL CHECK (duration_min BETWEEN 5 AND 600),
  buffer_min     int NOT NULL DEFAULT 0 CHECK (buffer_min BETWEEN 0 AND 240),
  min_notice_min int NOT NULL DEFAULT 240 CHECK (min_notice_min >= 0),
  horizon_days   int NOT NULL DEFAULT 60 CHECK (horizon_days BETWEEN 1 AND 365),
  active         boolean NOT NULL DEFAULT true,
  UNIQUE (user_id, brand, slug)
);

ALTER TABLE meetings ADD COLUMN IF NOT EXISTS meeting_type_id int REFERENCES meeting_types(id) ON DELETE SET NULL;
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS booker_name text;
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS booker_email text;
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS booker_timezone text;
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS booker_note text;
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS cancel_reason text;

-- double-booking guard: two active public bookings of one organizer can't overlap
DO $$ BEGIN
  ALTER TABLE meetings ADD CONSTRAINT meetings_no_double_booking
    EXCLUDE USING gist (organizer_id WITH =, tstzrange(starts_at, ends_at) WITH &&)
    WHERE (source = 'booking' AND status <> 'cancelled');
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL;
END $$;

-- security hardening
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS client_reschedules int NOT NULL DEFAULT 0; -- capped, so a manage link can't spam
ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version int NOT NULL DEFAULT 0;        -- bump = sign out everywhere

-- Booking pages: several /<handle> links per brand, each listing the meeting types attached to it.
-- A page lives while a meeting type uses it (settings deletes empty ones).
CREATE TABLE IF NOT EXISTS booking_pages (
  id      serial PRIMARY KEY,
  user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  brand   text NOT NULL,
  handle  text NOT NULL,
  UNIQUE (brand, handle)
);
ALTER TABLE meeting_types ADD COLUMN IF NOT EXISTS page_id int REFERENCES booking_pages(id);
-- one-time move of the old per-user handle onto a page per brand; users.handle is emptied so re-runs do nothing
INSERT INTO booking_pages (user_id, brand, handle)
  SELECT DISTINCT t.user_id, t.brand, u.handle FROM meeting_types t JOIN users u ON u.id = t.user_id WHERE u.handle IS NOT NULL
  ON CONFLICT DO NOTHING;
UPDATE meeting_types t SET page_id = p.id FROM booking_pages p, users u
  WHERE t.page_id IS NULL AND u.id = t.user_id AND p.user_id = t.user_id AND p.brand = t.brand AND p.handle = u.handle;
UPDATE users SET handle = NULL WHERE handle IS NOT NULL;
ALTER TABLE meeting_types DROP CONSTRAINT IF EXISTS meeting_types_user_id_brand_slug_key; -- /now/intro and /ana/intro can coexist
CREATE UNIQUE INDEX IF NOT EXISTS meeting_types_page_slug ON meeting_types (page_id, slug);
ALTER TABLE booking_pages ADD COLUMN IF NOT EXISTS title text NOT NULL DEFAULT '';  -- shown on the page instead of "Book a meeting"
ALTER TABLE booking_pages ADD COLUMN IF NOT EXISTS intro text NOT NULL DEFAULT '';

-- notifications
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS reminded_for timestamptz;          -- start time the booker reminder went out for; a reschedule re-arms it
ALTER TABLE users ADD COLUMN IF NOT EXISTS digest boolean NOT NULL DEFAULT false; -- morning email with the day's meetings
ALTER TABLE users ADD COLUMN IF NOT EXISTS digest_sent_on date;
ALTER TABLE users ADD COLUMN IF NOT EXISTS digest_at text NOT NULL DEFAULT '07:30' CHECK (digest_at ~ '^([01]\d|2[0-3]):[0-5]\d$'); -- local time

-- meeting templates: shared by the team on a site
CREATE TABLE IF NOT EXISTS meeting_templates (
  id serial PRIMARY KEY,
  brand text NOT NULL,
  name text NOT NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  duration_min int NOT NULL,
  client_id int REFERENCES clients(id) ON DELETE SET NULL,
  attendees text[] NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX IF NOT EXISTS meeting_templates_brand_name ON meeting_templates (brand, lower(name));

-- brands come from config/brands.json; the app always sets the brand, so no install-specific default
ALTER TABLE meetings ALTER COLUMN brand DROP DEFAULT;
ALTER TABLE clients ALTER COLUMN brand DROP DEFAULT;
ALTER TABLE contacts ALTER COLUMN brand DROP DEFAULT;
ALTER TABLE availability ALTER COLUMN brand DROP DEFAULT;
ALTER TABLE meeting_types ALTER COLUMN brand DROP DEFAULT;

-- profile photo: uploaded, or copied once from the Google account; served at /api/photo/<user id>?v=<photo_version>
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_picture text;  -- URL from the sign-in id_token (profile scope)
ALTER TABLE users ADD COLUMN IF NOT EXISTS photo bytea;          -- JPEG/PNG/WebP, at most 256 KB
ALTER TABLE users ADD COLUMN IF NOT EXISTS photo_type text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS photo_version int NOT NULL DEFAULT 0;  -- bumped on change, busts caches

-- profile: a name the user chose (Google sign-in no longer overwrites it) and a line under it on booking pages
ALTER TABLE users ADD COLUMN IF NOT EXISTS name_custom boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS headline text NOT NULL DEFAULT '';

-- online bookings wait here until the booker clicks the emailed link; meetings only ever hold confirmed bookings.
-- An expired hold stays (a late click still books if the time is free) until a new hold needs its time, or a day passes.
CREATE TABLE IF NOT EXISTS booking_holds (
  id              serial PRIMARY KEY,
  brand           text NOT NULL,
  organizer_id    int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  meeting_type_id int NOT NULL REFERENCES meeting_types(id) ON DELETE CASCADE,
  starts_at       timestamptz NOT NULL,
  ends_at         timestamptz NOT NULL,
  booker_name     text NOT NULL,
  booker_email    text NOT NULL,
  booker_timezone text NOT NULL,
  booker_company  text NOT NULL DEFAULT '',
  booker_note     text NOT NULL DEFAULT '',
  expires_at      timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS booking_holds_email ON booking_holds (booker_email);
DO $$ BEGIN
  ALTER TABLE booking_holds ADD CONSTRAINT booking_holds_no_overlap
    EXCLUDE USING gist (organizer_id WITH =, tstzrange(starts_at, ends_at) WITH &&);
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL;
END $$;
ALTER TABLE users ADD COLUMN IF NOT EXISTS removed_at timestamptz;  -- removed by an admin: can't sign in, no seat, booking pages closed

-- install-wide settings, one row; imported once from .env on existing installs (only SECRET_KEY and DATABASE_URL stay in env)
CREATE TABLE IF NOT EXISTS install_settings (
  id                   int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  provider             text NOT NULL DEFAULT 'google',
  google_client_id     text,
  google_client_secret text,          -- AES-256-GCM encrypted
  allowed_domain       text NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin boolean NOT NULL DEFAULT false;  -- ADMIN_EMAILS in env also grants admin (break-glass)

-- brands (sites) served by this install; an existing config/brands.json is imported once into an empty table
CREATE TABLE IF NOT EXISTS brands (
  key            text PRIMARY KEY CHECK (key ~ '^[a-z0-9-]{1,40}$'),
  name           text NOT NULL,
  url            text NOT NULL UNIQUE,         -- origin, set by the operator only
  color          text NOT NULL CHECK (color ~ '^#[0-9a-fA-F]{6}$'),
  logo           bytea,
  logo_type      text,
  logo_wordmark  boolean NOT NULL DEFAULT false,
  icon           bytea,
  icon_type      text,
  image_version  int NOT NULL DEFAULT 0,       -- in the served file name; bumped on change, busts caches
  sender_domain  text,
  no_reply       text,
  owner          text,
  archived       boolean NOT NULL DEFAULT false,
  sort_order     int NOT NULL DEFAULT 0
);

-- brands added in the app wait for DNS (TXT token + pointing), then HTTPS, before going live
ALTER TABLE brands ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active' CHECK (status IN ('dns', 'https', 'active'));
ALTER TABLE brands ADD COLUMN IF NOT EXISTS dns_token text;

-- the one-time setup link of a fresh install: only its hash is stored
CREATE TABLE IF NOT EXISTS setup_token (
  id         int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  token_hash text NOT NULL,
  expires_at timestamptz NOT NULL
);
ALTER TABLE install_settings ADD COLUMN IF NOT EXISTS google_tested_at timestamptz;  -- last successful test sign-in with these credentials
-- Microsoft installs (provider = 'microsoft'): the Entra tenant staff sign in through; google_client_id/secret then hold the Entra app's credentials
ALTER TABLE install_settings ADD COLUMN IF NOT EXISTS tenant_id text;
-- Microsoft installs: brand alias domains Exchange refused to send from; mail went from the person's own address instead. Admins see a warning until an alias send works.
CREATE TABLE IF NOT EXISTS alias_warnings (
  domain  text PRIMARY KEY,
  address text NOT NULL,
  at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE install_settings ADD COLUMN IF NOT EXISTS secret_expires_on date;  -- Microsoft: when the Entra client secret expires; admins are warned 30 and 7 days before

-- each person's own calendar events that weren't made in the app, kept from 30 days back to 90 ahead by the
-- calendar sync; only their owner ever sees them. All-day events start at midnight in the owner's timezone.
CREATE TABLE IF NOT EXISTS calendar_events (
  user_id     int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  calendar_id text NOT NULL,
  event_id    text NOT NULL,
  ical_uid    text NOT NULL DEFAULT '',
  title       text NOT NULL DEFAULT '',
  starts_at   timestamptz NOT NULL,
  ends_at     timestamptz NOT NULL,
  all_day     boolean NOT NULL DEFAULT false,
  location    text NOT NULL DEFAULT '',
  video_url   text NOT NULL DEFAULT '',
  open_url    text NOT NULL DEFAULT '',
  PRIMARY KEY (user_id, calendar_id, event_id)
);
CREATE INDEX IF NOT EXISTS calendar_events_user_time ON calendar_events (user_id, starts_at);
