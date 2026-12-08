/**
 * Merges the old RSVP stores (Airtable + the Zite/Fillout form) into one row
 * per person and prints SQL that inserts them into the D1 `rsvps` table.
 *
 *   bun scripts/build-rsvp-import.ts <airtable.json> <zite.tsv> > import.sql
 *
 * airtable.json: [[recordId, createdTime, name, slackId, hasDoneCtf, referrer|null], ...]
 * zite.tsv:      recordId \t slackId \t slackUsername \t "Yes!"|"No" \t createdAt \t email \t ref
 *
 * Merge rules:
 * - People are matched on Slack ID.
 * - created_at is their earliest submission anywhere (keeps signup order).
 * - The CTF answer comes from their newest submission.
 * - Name comes from Airtable (Hack Club sign-in), else the Zite username.
 * - Email is the newest non-empty Zite email.
 * - Referrer is the Airtable referrer. Zite only has UUID referral codes,
 *   which don't map to anyone, so those are dropped.
 * - Rows are inserted with ON CONFLICT DO NOTHING, so re-running this later
 *   only adds people who aren't in D1 yet.
 */
import { readFileSync } from "node:fs";

// Known typos in Slack IDs typed into the Zite form.
const SLACK_ID_FIXES: Record<string, string> = {
  // Letter O instead of zero; the same person RSVP'd on the website as U0B7CJSUEG7.
  UOB7CJSUEG7: "U0B7CJSUEG7",
};

const SLACK_ID = /^[UW][A-Z0-9]{6,15}$/;

interface Submission {
  source: "airtable" | "zite";
  id: string;
  slackId: string;
  createdAt: string;
  name: string;
  hasDoneCtf: boolean;
  email: string | null;
  referrer: string | null;
}

const [airtablePath, zitePath] = process.argv.slice(2);
if (!airtablePath || !zitePath) {
  console.error("usage: bun scripts/build-rsvp-import.ts <airtable.json> <zite.tsv>");
  process.exit(1);
}

const clean = (s: string | null | undefined) =>
  (s ?? "").replace(/\s+/g, " ").trim() || null;
const normaliseSlackId = (raw: string) => {
  const id = raw.trim().toUpperCase();
  return SLACK_ID_FIXES[id] ?? id;
};

const submissions: Submission[] = [];

const airtable = JSON.parse(readFileSync(airtablePath, "utf8")) as [
  string, string, string, string, boolean, string | null,
][];
for (const [id, createdAt, name, slackId, ctf, referrer] of airtable) {
  submissions.push({
    source: "airtable",
    id,
    slackId: normaliseSlackId(slackId),
    createdAt,
    name: clean(name) ?? "",
    hasDoneCtf: ctf,
    email: null,
    referrer: referrer && SLACK_ID.test(referrer) ? referrer : null,
  });
}

for (const line of readFileSync(zitePath, "utf8").split("\n")) {
  if (!line.trim()) continue;
  const [id, slackId, username, ctf, createdAt, email, ref] = line.split("\t");
  submissions.push({
    source: "zite",
    id,
    slackId: normaliseSlackId(slackId),
    createdAt,
    name: clean(username) ?? "",
    hasDoneCtf: ctf === "Yes!",
    email: clean(email),
    referrer: ref && SLACK_ID.test(ref) ? ref : null,
  });
}

const bad = submissions.filter((s) => !SLACK_ID.test(s.slackId));
if (bad.length) {
  console.error("Submissions with invalid Slack IDs:", bad);
  process.exit(1);
}

const byPerson = new Map<string, Submission[]>();
for (const s of submissions) {
  byPerson.set(s.slackId, [...(byPerson.get(s.slackId) ?? []), s]);
}

const q = (v: string | null) => (v === null ? "NULL" : `'${v.replaceAll("'", "''")}'`);
const now = new Date().toISOString();
const rows: string[] = [];

for (const [slackId, subs] of byPerson) {
  subs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const earliest = subs[0];
  const newest = subs[subs.length - 1];
  const airtableSub = subs.find((s) => s.source === "airtable");
  const ziteSubs = subs.filter((s) => s.source === "zite");
  const newestZite = ziteSubs[ziteSubs.length - 1];
  const email = [...ziteSubs].reverse().find((s) => s.email)?.email ?? null;
  const referrer = airtableSub?.referrer ?? ziteSubs.find((s) => s.referrer)?.referrer ?? null;

  rows.push(
    `INSERT INTO rsvps (slack_id, name, slack_username, email, has_done_ctf, referrer, source, created_at, updated_at, airtable_id, zite_ids) VALUES (${[
      q(slackId),
      q(airtableSub?.name || newestZite?.name || slackId),
      q(newestZite?.name ?? null),
      q(email),
      newest.hasDoneCtf ? "1" : "0",
      q(referrer),
      q(earliest.source),
      q(earliest.createdAt),
      q(now),
      q(airtableSub?.id ?? null),
      q(ziteSubs.length ? ziteSubs.map((s) => s.id).join(",") : null),
    ].join(", ")}) ON CONFLICT (slack_id) WHERE deleted_at IS NULL DO NOTHING;`,
  );
}

console.error(
  `${submissions.length} submissions (${airtable.length} Airtable) -> ${rows.length} people`,
);
console.log(rows.join("\n"));
