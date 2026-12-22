// The "Turn off" switch, server side. A choice is `off.<ms>` or `on.<ms>`: it lives in a cookie, and
// for signed-in people also in PostgreSQL, so it covers their other browsers and server events. Newest wins.
import { pool } from "../postgres";
import { ANALYTICS_PREF_COOKIE } from "./config";

export interface Pref {
  off: boolean;
  at: number;
}

const COOKIE_RE = new RegExp(`(?:^|;\\s*)${ANALYTICS_PREF_COOKIE}=([^;]*)`);

export function parsePref(value: string | null | undefined): Pref | null {
  const m = /^(on|off)\.(\d{1,15})$/.exec(value ?? "");
  return m ? { off: m[1] === "off", at: Number(m[2]) } : null;
}

export const formatPref = (p: Pref) => `${p.off ? "off" : "on"}.${p.at}`;

function cookiePref(request: Request): Pref | null {
  return parsePref(COOKIE_RE.exec(request.headers.get("cookie") ?? "")?.[1]);
}

async function accountPref(slackId: string): Promise<Pref | null> {
  const {
    rows: [row],
  } = await pool.query<{ off: number; updated_at: string }>(
    'SELECT "off", updated_at FROM analytics_prefs WHERE slack_id = $1',
    [slackId],
  );
  return row ? { off: !!row.off, at: Number(row.updated_at) } : null;
}

/** Saves a choice to their account, unless the account already has a newer one. */
export async function savePref(slackId: string, pref: Pref): Promise<void> {
  await pool.query(
    `INSERT INTO analytics_prefs (slack_id, "off", updated_at) VALUES ($1, $2, $3)
     ON CONFLICT (slack_id) DO UPDATE SET "off" = excluded."off", updated_at = excluded.updated_at
     WHERE excluded.updated_at > analytics_prefs.updated_at`,
    [slackId, pref.off ? 1 : 0, pref.at],
  );
}

/**
 * Their newest choice: the browser's cookie (if `request` is theirs) or their account's. A newer
 * cookie, e.g. from turning it off before signing in, is saved to the account. Null = never chose (on).
 */
export async function resolvePref(
  request: Request | null,
  slackId: string,
): Promise<Pref | null> {
  const cookie = request ? cookiePref(request) : null;
  const account = await accountPref(slackId);
  if (cookie && (!account || cookie.at > account.at)) {
    await savePref(slackId, cookie);
    return cookie;
  }
  return account ?? cookie;
}
