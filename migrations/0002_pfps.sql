-- Slack connection and saved photos for the dashboard's pfp. One row per person.
--
-- `token` is their Slack user token (users.profile:read + users.profile:write), AES-GCM encrypted
-- with SLACK_TOKEN_KEY. NULL when they never connected or disconnected.
--
-- `original` is the Slack photo they had before applying our pfp (as Slack served it), so Revert
-- can put it back. While they wear our pfp, Slack returns the ASCII art as their photo, so new pfps
-- are made from `original` instead.
CREATE TABLE pfps (
  slack_id TEXT PRIMARY KEY,
  token TEXT,
  connected_at TEXT,
  original BYTEA,
  -- Slack avatar key of `original`
  original_key TEXT,
  -- Slack avatar key of the pfp we set, or 'unconfirmed' when Slack didn't say
  applied_key TEXT,
  applied_at TEXT,
  updated_at TEXT NOT NULL
);
