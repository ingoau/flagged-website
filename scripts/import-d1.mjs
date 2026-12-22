// Run once in the Orchard app shell, with the old Worker quiesced. Never run on startup.
import { Client } from "pg";

const { DATABASE_URL, D1_READ_TOKEN, D1_ACCOUNT_ID, D1_DATABASE_ID } =
  process.env;
if (!DATABASE_URL || !D1_READ_TOKEN || !D1_ACCOUNT_ID || !D1_DATABASE_ID) {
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

async function load() {
  const rsvps = await read("SELECT * FROM rsvps ORDER BY id");
  const analytics_prefs = await read("SELECT * FROM analytics_prefs");
  // Fetch one image at a time to bound response sizes. Hex avoids JSON byte arrays.
  const pfps =
    await read(`SELECT slack_id, token, connected_at, original_key, applied_key, applied_at,
    updated_at, length(original) AS bytes FROM pfps`);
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
