// bun test tests/postgres.test.mjs with TEST_DATABASE_URL pointing to a disposable Postgres DB.
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { Client } from "pg";
import { createCipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";

test.skipIf(!process.env.TEST_DATABASE_URL)(
  "D1 import, RSVP lifecycle and analytics preferences",
  async () => {
    const url = new URL(process.env.TEST_DATABASE_URL);
    const schema = "test_" + crypto.randomUUID().replaceAll("-", "");
    const admin = new Client({ connectionString: url.href });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    url.searchParams.set("options", "-c search_path=" + schema);
    const oldEnv = { ...process.env };
    const originalFetch = globalThis.fetch;
    const d1 = new Database(":memory:");
    let pool;
    try {
      Object.assign(process.env, {
        DATABASE_URL: url.href,
        D1_READ_TOKEN: "test",
        D1_ACCOUNT_ID: "test",
        D1_DATABASE_ID: "test",
        SLACK_TOKEN_KEY: randomBytes(32).toString("hex"),
      });
      await import("../scripts/migrate.mjs");
      ({ pool } = await import("../src/lib/postgres.ts"));
      d1.exec(`
      CREATE TABLE rsvps AS SELECT 41 AS id, 'U1' AS slack_id, 'Ada' AS name,
        NULL AS slack_username, NULL AS email, 0 AS has_done_ctf, NULL AS referrer,
        'airtable' AS source, '2026-01-01' AS created_at, '2026-01-01' AS updated_at,
        NULL AS deleted_at, 'rec1' AS airtable_id, NULL AS zite_ids;
      INSERT INTO rsvps SELECT 42,'U2','Bo',NULL,NULL,1,'U1','zite','2026-01-02','2026-01-03','2026-01-03',NULL,'id';
      CREATE TABLE pfps AS SELECT 'U1' AS slack_id, 'v1.test.ciphertext' AS token,
        'yesterday' AS connected_at, randomblob(1137875) AS original, 'a' AS original_key,
        'b' AS applied_key, 'today' AS applied_at, 'today' AS updated_at;
      CREATE TABLE orchard_slack_tokens (slack_id TEXT PRIMARY KEY, source_hash TEXT, token TEXT);
      CREATE TABLE analytics_prefs AS SELECT 'U1' AS slack_id, 1 AS off, 1700000000000 AS updated_at;
    `);
      const raw = hkdfSync(
        "sha256",
        process.env.SLACK_TOKEN_KEY,
        "",
        "flagged slack token v1",
        32,
      );
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", raw, iv);
      const ciphertext = Buffer.concat([
        cipher.update("demo"),
        cipher.final(),
        cipher.getAuthTag(),
      ]);
      const staged =
        "v1." + iv.toString("base64") + "." + ciphertext.toString("base64");
      const hash = createHash("sha256")
        .update("v1.test.ciphertext")
        .digest("hex");
      d1.query("INSERT INTO orchard_slack_tokens VALUES ('U1', ?, ?)").run(
        hash,
        staged,
      );
      globalThis.fetch = async (_, { body }) => {
        const { sql, params } = JSON.parse(body);
        const results = d1.query(sql).all(...params);
        return Response.json({
          success: true,
          result: [{ success: true, results }],
        });
      };
      await import("../scripts/import-d1.mjs");
      globalThis.fetch = originalFetch;
      const photo = (await pool.query("SELECT token, original FROM pfps"))
        .rows[0];
      expect(photo.token).toBe(staged);
      expect(
        photo.original.equals(
          d1.query("SELECT original FROM pfps").get().original,
        ),
      ).toBe(true);
      const db = await import("../src/lib/db.ts");
      expect(await db.getStats()).toEqual({
        active: 1,
        removed: 1,
        done_ctf: 0,
        referred: 0,
      });
      expect(await db.getActiveRsvp("U2")).toBeNull();
      const input = {
        slackId: "U2",
        name: "Bob",
        hasDoneCtf: true,
        referrer: "U1",
      };
      expect(await db.createRsvp(input)).toBe(true);
      expect(await db.createRsvp(input)).toBe(false);
      expect((await db.getActiveRsvp("U2")).id).toBe(43);
      expect((await db.listRsvps({ query: "ada" }))[0].referral_count).toBe(1);
      expect((await db.getRsvpRow(43)).position).toBe(2);
      expect((await db.listReferredBy("U1"))[0].id).toBe(43);
      expect(await db.countReferrals("U1")).toBe(1);
      expect(
        JSON.parse((await db.referralLeaderboard())[0].referred)[0].name,
      ).toBe("Bob");
      expect(
        await db.updateRsvp(43, {
          ...input,
          slackId: "U1",
          slackUsername: null,
          email: null,
        }),
      ).toBe("duplicate");
      expect(await db.restoreRsvp(42)).toBe("duplicate");
      await db.removeRsvp(43);
      expect(await db.restoreRsvp(42)).toBe("ok");
      const { resolvePref, savePref } =
        await import("../src/lib/analytics/optout.ts");
      await savePref("U1", { off: false, at: 1000 });
      expect(await resolvePref(null, "U1")).toEqual({
        off: true,
        at: 1700000000000,
      });
      await savePref("U1", { off: false, at: 1700000000001 });
      expect((await resolvePref(null, "U1")).off).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
      for (const key of [
        "DATABASE_URL",
        "D1_READ_TOKEN",
        "D1_ACCOUNT_ID",
        "D1_DATABASE_ID",
        "SLACK_TOKEN_KEY",
      ]) {
        if (key in oldEnv) process.env[key] = oldEnv[key];
        else delete process.env[key];
      }
      d1.close();
      await pool?.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  },
  20000,
);
