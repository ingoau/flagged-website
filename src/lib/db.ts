import { pool } from "./postgres";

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

const now = () => new Date().toISOString();

// --- Public site -----------------------------------------------------------

export async function getActiveRsvp(slackId: string): Promise<Rsvp | null> {
  return (
    (
      await pool.query<Rsvp>(
        "SELECT * FROM rsvps WHERE slack_id = $1 AND deleted_at IS NULL",
        [slackId],
      )
    ).rows[0] ?? null
  );
}

/** Returns false when this person already has an active RSVP. */
export async function createRsvp(input: {
  slackId: string;
  name: string;
  hasDoneCtf: boolean;
  referrer: string | null;
}): Promise<boolean> {
  const ts = now();
  const result = await pool.query(
    `INSERT INTO rsvps (slack_id, name, has_done_ctf, referrer, source, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'website', $5, $6)
       ON CONFLICT (slack_id) WHERE deleted_at IS NULL DO NOTHING`,
    [
      input.slackId,
      input.name,
      input.hasDoneCtf ? 1 : 0,
      input.referrer,
      ts,
      ts,
    ],
  );
  return result.rowCount === 1;
}

export async function countReferrals(slackId: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM rsvps WHERE referrer = $1 AND deleted_at IS NULL",
    [slackId],
  );
  return rows[0].n;
}

// --- Admin -----------------------------------------------------------------

// Every row with its signup position, referrer's name and referral count.
// Positions only count people who haven't been removed.
const ROWS_SQL = `
  WITH active AS (
    SELECT id, slack_id, name,
           (ROW_NUMBER() OVER (ORDER BY created_at, id))::int AS position
    FROM rsvps WHERE deleted_at IS NULL
  ),
  referral_counts AS (
    SELECT referrer, count(*)::int AS n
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
  const params: string[] = [];
  if (!opts.includeRemoved) where.push("r.deleted_at IS NULL");
  const q = opts.query?.trim();
  if (q) {
    where.push(
      `(r.name ILIKE $1 OR r.slack_id ILIKE $1 OR r.slack_username ILIKE $1
        OR r.email ILIKE $1 OR r.referrer ILIKE $1)`,
    );
    params.push(`%${q}%`);
  }
  const sql = `${ROWS_SQL}
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY r.deleted_at IS NOT NULL, r.created_at, r.id`;
  return (await pool.query<RsvpRow>(sql, params)).rows;
}

export async function getRsvpRow(id: number): Promise<RsvpRow | null> {
  return (
    (await pool.query<RsvpRow>(`${ROWS_SQL} WHERE r.id = $1`, [id])).rows[0] ??
    null
  );
}

export async function listReferredBy(slackId: string): Promise<Rsvp[]> {
  return (
    await pool.query<Rsvp>(
      `SELECT * FROM rsvps WHERE referrer = $1 AND deleted_at IS NULL
       ORDER BY created_at, id`,
      [slackId],
    )
  ).rows;
}

export async function getStats() {
  const { rows } = await pool.query<{
    active: number;
    removed: number;
    done_ctf: number;
    referred: number;
  }>(`SELECT
         (count(*) FILTER (WHERE deleted_at IS NULL))::int AS active,
         (count(*) FILTER (WHERE deleted_at IS NOT NULL))::int AS removed,
         (count(*) FILTER (WHERE deleted_at IS NULL AND has_done_ctf = 1))::int AS done_ctf,
         (count(*) FILTER (WHERE deleted_at IS NULL AND referrer IS NOT NULL))::int AS referred
       FROM rsvps`);
  return rows[0];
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
    const result = await pool.query(
      `UPDATE rsvps
         SET slack_id = $1, name = $2, slack_username = $3, email = $4,
             has_done_ctf = $5, referrer = $6, updated_at = $7
         WHERE id = $8`,
      [
        fields.slackId,
        fields.name,
        fields.slackUsername,
        fields.email,
        fields.hasDoneCtf ? 1 : 0,
        fields.referrer,
        now(),
        id,
      ],
    );
    return result.rowCount === 1 ? "ok" : "missing";
  } catch (e) {
    // The partial unique index on slack_id: someone else already has it.
    if (e instanceof Error && "code" in e && e.code === "23505")
      return "duplicate";
    throw e;
  }
}

export async function removeRsvp(id: number): Promise<void> {
  const ts = now();
  await pool.query(
    "UPDATE rsvps SET deleted_at = $1, updated_at = $1 WHERE id = $2 AND deleted_at IS NULL",
    [ts, id],
  );
}

/** Returns "duplicate" if the person has RSVP'd again since being removed. */
export async function restoreRsvp(id: number): Promise<UpdateResult> {
  try {
    const result = await pool.query(
      "UPDATE rsvps SET deleted_at = NULL, updated_at = $1 WHERE id = $2 AND deleted_at IS NOT NULL",
      [now(), id],
    );
    return result.rowCount === 1 ? "ok" : "missing";
  } catch (e) {
    if (e instanceof Error && "code" in e && e.code === "23505")
      return "duplicate";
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
  const { rows } = await pool.query<ReferrerSummary>(
    `SELECT r.referrer AS referrer,
              ref.name AS referrer_name,
              ref.id AS referrer_id,
              count(*)::int AS count,
              json_agg(json_build_object('id', r.id, 'name', r.name, 'slack_id', r.slack_id) ORDER BY r.created_at, r.id)::text AS referred
       FROM rsvps r
       LEFT JOIN rsvps ref ON ref.slack_id = r.referrer AND ref.deleted_at IS NULL
       WHERE r.deleted_at IS NULL AND r.referrer IS NOT NULL
       GROUP BY r.referrer, ref.name, ref.id
       ORDER BY count DESC, min(r.created_at)`,
  );
  return rows;
}
