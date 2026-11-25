-- when the host was last told their booking page is full for the day; claimed in the database so two app processes alert once
ALTER TABLE users ADD COLUMN booking_full_alert_at timestamptz;
