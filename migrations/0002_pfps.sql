-- Pfps set through "Apply in Slack". One row per person.
--
-- While someone wears the pfp we set, Cachet returns that pfp as their Slack photo, so "Use my Slack
-- photo" would turn the ASCII art into ASCII art again. `original` keeps the photo it was made from
-- (512×512 JPEG) and is used instead while their Slack photo is still the one we set.
--
-- `pending_*` holds the picture between clicking "Apply in Slack" and Slack's sign-in coming back.
-- The Slack token itself is never stored: it's used once and revoked in the callback.
CREATE TABLE pfps (
  slack_id TEXT PRIMARY KEY,
  original BLOB,
  -- Slack avatar key of the photo `original` came from (NULL for an upload)
  original_key TEXT,
  -- Slack avatar key of the pfp we set, or 'unconfirmed' when Slack didn't say
  applied_key TEXT,
  applied_at TEXT,
  pending_png BLOB,
  pending_original BLOB,
  pending_original_key TEXT,
  pending_at TEXT,
  updated_at TEXT NOT NULL
);
