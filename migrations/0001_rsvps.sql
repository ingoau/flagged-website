-- One row per RSVP. Removing someone sets deleted_at instead of deleting the
-- row, so their history and everyone else's signup order stay intact.
CREATE TABLE rsvps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slack_id TEXT NOT NULL,
  name TEXT NOT NULL,
  slack_username TEXT,
  email TEXT,
  has_done_ctf INTEGER NOT NULL DEFAULT 0 CHECK (has_done_ctf IN (0, 1)),
  -- Slack ID of whoever referred them (from ?ref=)
  referrer TEXT,
  -- website: RSVP'd on this site after the move to D1
  -- airtable: RSVP'd on the old website (imported from Airtable)
  -- zite: RSVP'd on the Fillout/Zite form (imported from Zite)
  source TEXT NOT NULL CHECK (source IN ('website', 'airtable', 'zite')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  -- Original record IDs, kept for tracing imported rows back to their source
  airtable_id TEXT,
  zite_ids TEXT
);

-- Only one active RSVP per person. A removed person can RSVP again.
CREATE UNIQUE INDEX rsvps_active_slack_id ON rsvps (slack_id) WHERE deleted_at IS NULL;
CREATE INDEX rsvps_referrer ON rsvps (referrer);
CREATE INDEX rsvps_created_at ON rsvps (created_at, id);
