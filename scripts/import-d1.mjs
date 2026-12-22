// Run once in the Orchard app shell, with the old Worker quiesced. Never run on startup.
import { createHash, hkdfSync, webcrypto } from "node:crypto";
import { Client } from "pg";

const { DATABASE_URL, D1_READ_TOKEN, D1_ACCOUNT_ID, D1_DATABASE_ID } =
  process.env;
const checkOnly = process.argv.includes("--check-slack");
if (
  (!checkOnly && !DATABASE_URL) ||
  !D1_READ_TOKEN ||
  !D1_ACCOUNT_ID ||
  !D1_DATABASE_ID
) {
  throw new Error(
    "Set DATABASE_URL, D1_READ_TOKEN, D1_ACCOUNT_ID and D1_DATABASE_ID",
  );
}

async function read(sql, params = []) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${D1_ACCOUNT_ID}/d1/database/${D1_DATABASE_ID}/query`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${D1_READ_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ sql, params }),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok)
    throw new Error(`Cloudflare returned HTTP ${response.status}`);
  const { success, result } = await response.json();
  if (!success || !result[0]?.success || !Array.isArray(result[0].results)) {
    throw new Error("D1 query failed");
  }
  return result[0].results;
}

const tables = {
  rsvps: [
    "id",
    "slack_id",
    "name",
    "slack_username",
    "email",
    "has_done_ctf",
    "referrer",
    "source",
    "created_at",
    "updated_at",
    "deleted_at",
    "airtable_id",
    "zite_ids",
  ],
  pfps: [
    "slack_id",
    "token",
    "connected_at",
    "original",
    "original_key",
    "applied_key",
    "applied_at",
    "updated_at",
  ],
  analytics_prefs: ["slack_id", "off", "updated_at"],
};

// A temporary Worker staged these copies under the Orchard key without changing
// live tokens. A reconnect after staging must never silently restore an old grant.
async function profiles() {
  const rows =
    await read(`SELECT p.slack_id, p.token, p.connected_at, p.original_key, p.applied_key,
    p.applied_at, p.updated_at, length(p.original) AS bytes,
    s.source_hash, s.token AS staged_token
    FROM pfps p LEFT JOIN orchard_slack_tokens s ON s.slack_id = p.slack_id`);
  const connected = rows.filter((row) => row.token !== null);
  if (!connected.length) return rows;
  const secret = process.env.SLACK_TOKEN_KEY;
  if (!secret || secret.length < 32)
    throw new Error("Set the new SLACK_TOKEN_KEY first");
  const raw = hkdfSync("sha256", secret, "", "flagged slack token v1", 32);
  const key = await webcrypto.subtle.importKey("raw", raw, "AES-GCM", false, [
    "decrypt",
  ]);
  for (const row of connected) {
    if (
      !row.staged_token ||
      row.source_hash !== createHash("sha256").update(row.token).digest("hex")
    ) {
      throw new Error(
        "Slack connections changed. Refresh the staged tokens before importing.",
      );
    }
    const [version, iv, encrypted] = row.staged_token.split(".");
    try {
      if (version !== "v1") throw new Error();
      const plaintext = await webcrypto.subtle.decrypt(
        { name: "AES-GCM", iv: Buffer.from(iv, "base64") },
        key,
        Buffer.from(encrypted, "base64"),
      );
      new Uint8Array(plaintext).fill(0);
    } catch {
      throw new Error(
        "Check SLACK_TOKEN_KEY. A staged Slack token failed verification.",
      );
    }
    row.token = row.staged_token;
  }
  return rows;
}

async function load() {
  const pfps = await profiles();
  const rsvps = await read("SELECT * FROM rsvps ORDER BY id");
  const analytics_prefs = await read("SELECT * FROM analytics_prefs");
  // Fetch one image at a time to bound response sizes. Hex avoids JSON byte arrays.
  for (const row of pfps) {
    row.original = null;
    if (row.bytes === null) continue;
    // D1 limits individual result rows. Hex doubles the size of a photo.
    const chunks = [];
    for (let offset = 0; offset < row.bytes; offset += 512000) {
      const [part] = await read(
        "SELECT hex(substr(original, ?, 512000)) AS photo FROM pfps WHERE slack_id = ? AND updated_at = ?",
        [String(offset + 1), row.slack_id, row.updated_at],
      );
      if (!part) throw new Error("Photo changed during import");
      chunks.push(Buffer.from(part.photo, "hex"));
    }
    row.original = Buffer.concat(chunks);
    if (row.original.length !== row.bytes)
      throw new Error("Invalid photo data");
  }
  return { rsvps, pfps, analytics_prefs };
}

if (checkOnly) {
  const rows = await profiles();
  console.log(
    "Verified Slack connections:",
    rows.filter((row) => row.token !== null).length,
  );
  process.exit(0);
}

const db = new Client({ connectionString: DATABASE_URL });
await db.connect();
try {
  const source = await load();
  await db.query("BEGIN");
  await db.query("LOCK TABLE rsvps, pfps, analytics_prefs IN EXCLUSIVE MODE");
  for (const [table, columns] of Object.entries(tables)) {
    if ((await db.query(`SELECT 1 FROM ${table} LIMIT 1`)).rowCount) {
      throw new Error(`${table} is not empty. Import cancelled.`);
    }
    const names = columns.map((c) => `"${c}"`).join(", ");
    const placeholders = columns.map((_, i) => "$" + (i + 1)).join(", ");
    for (const row of source[table]) {
      if (columns.some((c) => row[c] === undefined))
        throw new Error(`Missing D1 column in ${table}`);
      await db.query(
        `INSERT INTO ${table} (${names}) VALUES (${placeholders})`,
        columns.map((c) => row[c]),
      );
    }
  }
  const nextId = Math.max(0, ...source.rsvps.map((row) => row.id)) + 1;
  if (!Number.isSafeInteger(nextId)) throw new Error("Invalid RSVP ID");
  await db.query(`ALTER TABLE rsvps ALTER COLUMN id RESTART WITH ${nextId}`);
  await db.query("COMMIT");
  for (const [table, rows] of Object.entries(source))
    console.log(`Imported ${rows.length} ${table}`);
} catch (error) {
  await db.query("ROLLBACK");
  // Postgres error details can contain private row values.
  console.error("Import failed:", error.code ?? error.message);
  process.exitCode = 1;
} finally {
  await db.end();
}
