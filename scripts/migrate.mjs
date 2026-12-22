import { readdir, readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "pg";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

// Orchard may still be starting the database on the first deployment.
async function connect() {
  for (let attempt = 1; ; attempt++) {
    const client = new Client({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 5000,
    });
    try {
      await client.connect();
      return client;
    } catch (error) {
      await client.end();
      if (attempt >= 15 || error.code === "28P01") throw error;
      console.warn("Waiting for PostgreSQL", error.code);
      await sleep(2000);
    }
  }
}

const client = await connect();
try {
  await client.query("BEGIN");
  // Two replicas can start at once.
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext('flagged-website/migrations'))",
  );
  await client.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)",
  );
  const dir = new URL("../migrations/", import.meta.url);
  for (const name of (await readdir(dir)).sort()) {
    if (!name.endsWith(".sql")) continue;
    const applied = await client.query(
      "SELECT 1 FROM schema_migrations WHERE name = $1",
      [name],
    );
    if (applied.rowCount) continue;
    await client.query(await readFile(new URL(name, dir), "utf8"));
    await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [
      name,
    ]);
    console.log("Applied", name);
  }
  await client.query("COMMIT");
} finally {
  await client.end();
}
