-- The "Turn off" analytics switch for signed-in people, so it follows them to other browsers and the
-- server skips its own PostHog events for them. Signed-out visitors only have the cookie.
-- `updated_at` (ms) lets the newest choice win between this row and a browser's cookie.
CREATE TABLE analytics_prefs (
  slack_id TEXT PRIMARY KEY,
  "off" INTEGER NOT NULL,
  updated_at BIGINT NOT NULL
);
