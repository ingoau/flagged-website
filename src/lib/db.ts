import { env } from "cloudflare:workers";

export interface Rsvp {
  id: number;
  slack_id: string;
  name: string;
  slack_username: string | null;
  email: string | null;
  has_done_ctf: 0 | 1;
  referrer: string | null;
  source: "website" | "airtable" | "zite";
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  airtable_id: string | null;
  zite_ids: string | null;
}

/** An RSVP plus the columns the admin pages show alongside it. */
export interface RsvpRow extends Rsvp {
  /** Signup order among people who haven't been removed (1 = first). */
  position: number | null;
  referrer_name: string | null;
  referral_count: number;
}

const db = () => env.DB;
const now = () => new Date().toISOString();

// --- Public site -----------------------------------------------------------

export async function getActiveRsvp(slackId: string): Promise<Rsvp | null> {
  return db()
    .prepare("SELECT * FROM rsvps WHERE slack_id = ? AND deleted_at IS NULL")
    .bind(slackId)
    .first<Rsvp>();
}

/** Returns false when this person already has an active RSVP. */
export async function createRsvp(input: {
  slackId: string;
  name: string;
  hasDoneCtf: boolean;
  referrer: string | null;
}): Promise<boolean> {
  const ts = now();
  const result = await db()
    .prepare(
      `INSERT INTO rsvps (slack_id, name, has_done_ctf, referrer, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'website', ?, ?)
       ON CONFLICT (slack_id) WHERE deleted_at IS NULL DO NOTHING`,
    )
    .bind(
      input.slackId,
      input.name,
      input.hasDoneCtf ? 1 : 0,
      input.referrer,
      ts,
      ts,
    )
    .run();
  return result.meta.changes > 0;
}

export async function countReferrals(slackId: string): Promise<number> {
  const row = await db()
    .prepare(
      "SELECT count(*) AS n FROM rsvps WHERE referrer = ? AND deleted_at IS NULL",
    )
    .bind(slackId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

// --- Admin -----------------------------------------------------------------

// Every row with its signup position, referrer's name and referral count.
// Positions only count people who haven't been removed.
const ROWS_SQL = `
  WITH active AS (
    SELECT id, slack_id, name,
           ROW_NUMBER() OVER (ORDER BY created_at, id) AS position
    FROM rsvps WHERE deleted_at IS NULL
  ),
  referral_counts AS (
    SELECT referrer, count(*) AS n
    FROM rsvps WHERE deleted_at IS NULL AND referrer IS NOT NULL
    GROUP BY referrer
  )
  SELECT r.*,
         a.position AS position,
         ref.name AS referrer_name,
         COALESCE(rc.n, 0) AS referral_count
  FROM rsvps r
  LEFT JOIN active a ON a.id = r.id
  LEFT JOIN active ref ON ref.slack_id = r.referrer
  LEFT JOIN referral_counts rc ON rc.referrer = r.slack_id AND r.deleted_at IS NULL
`;

export async function listRsvps(opts: {
  query?: string;
  includeRemoved?: boolean;
}): Promise<RsvpRow[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (!opts.includeRemoved) where.push("r.deleted_at IS NULL");
  const q = opts.query?.trim();
  if (q) {
    where.push(
      `(r.name LIKE ?1 OR r.slack_id LIKE ?1 OR r.slack_username LIKE ?1
        OR r.email LIKE ?1 OR r.referrer LIKE ?1)`,
    );
    params.push(`%${q}%`);
  }
  const sql = `${ROWS_SQL}
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY r.deleted_at IS NOT NULL, r.created_at, r.id`;
  const { results } = await db()
    .prepare(sql)
    .bind(...params)
    .all<RsvpRow>();
  return results;
}

export async function getRsvpRow(id: number): Promise<RsvpRow | null> {
  return db()
    .prepare(`${ROWS_SQL} WHERE r.id = ?`)
    .bind(id)
    .first<RsvpRow>();
}

export async function listReferredBy(slackId: string): Promise<Rsvp[]> {
  const { results } = await db()
    .prepare(
      `SELECT * FROM rsvps WHERE referrer = ? AND deleted_at IS NULL
       ORDER BY created_at, id`,
    )
    .bind(slackId)
    .all<Rsvp>();
  return results;
}

export async function getStats() {
  return db()
    .prepare(
      `SELECT
         count(*) FILTER (WHERE deleted_at IS NULL) AS active,
         count(*) FILTER (WHERE deleted_at IS NOT NULL) AS removed,
         count(*) FILTER (WHERE deleted_at IS NULL AND has_done_ctf = 1) AS done_ctf,
         count(*) FILTER (WHERE deleted_at IS NULL AND referrer IS NOT NULL) AS referred
       FROM rsvps`,
    )
    .first<{ active: number; removed: number; done_ctf: number; referred: number }>();
}

export type UpdateResult = "ok" | "duplicate" | "missing";

export async function updateRsvp(
  id: number,
  fields: {
    slackId: string;
    name: string;
    slackUsername: string | null;
    email: string | null;
    hasDoneCtf: boolean;
    referrer: string | null;
  },
): Promise<UpdateResult> {
  try {
    const result = await db()
      .prepare(
        `UPDATE rsvps
         SET slack_id = ?, name = ?, slack_username = ?, email = ?,
             has_done_ctf = ?, referrer = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        fields.slackId,
        fields.name,
        fields.slackUsername,
        fields.email,
        fields.hasDoneCtf ? 1 : 0,
        fields.referrer,
        now(),
        id,
      )
      .run();
    return result.meta.changes > 0 ? "ok" : "missing";
  } catch (e) {
    // The partial unique index on slack_id: someone else already has it.
    if (String(e).includes("UNIQUE")) return "duplicate";
    throw e;
  }
}

export async function removeRsvp(id: number): Promise<void> {
  const ts = now();
  await db()
    .prepare(
      "UPDATE rsvps SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
    )
    .bind(ts, ts, id)
    .run();
}

/** Returns "duplicate" if the person has RSVP'd again since being removed. */
export async function restoreRsvp(id: number): Promise<UpdateResult> {
  try {
    const result = await db()
      .prepare(
        "UPDATE rsvps SET deleted_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL",
      )
      .bind(now(), id)
      .run();
    return result.meta.changes > 0 ? "ok" : "missing";
  } catch (e) {
    if (String(e).includes("UNIQUE")) return "duplicate";
    throw e;
  }
}

export interface ReferrerSummary {
  referrer: string;
  referrer_name: string | null;
  referrer_id: number | null;
  count: number;
  referred: string;
}

/** Referrers by number of active people they referred, most first. */
export async function referralLeaderboard(): Promise<ReferrerSummary[]> {
  const { results } = await db()
    .prepare(
      `SELECT r.referrer AS referrer,
              ref.name AS referrer_name,
              ref.id AS referrer_id,
              count(*) AS count,
              json_group_array(json_object('id', r.id, 'name', r.name, 'slack_id', r.slack_id)) AS referred
       FROM rsvps r
       LEFT JOIN rsvps ref ON ref.slack_id = r.referrer AND ref.deleted_at IS NULL
       WHERE r.deleted_at IS NULL AND r.referrer IS NOT NULL
       GROUP BY r.referrer
       ORDER BY count DESC, min(r.created_at)`,
    )
    .all<ReferrerSummary>();
  return results;
}
