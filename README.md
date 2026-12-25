# Flagged website

The public site and RSVP dashboard run on Astro, Node 24 and PostgreSQL.
Use Bun for dependencies and project commands.

## Import from GitHub into Orchard

1. Connect GitHub to Orchard and grant the GitHub App access to
   [ingoau/flagged-website](https://github.com/ingoau/flagged-website).
   In the project, choose **New app → GitHub repo**, select that repository
   and use branch `main`.
2. Choose the root `Dockerfile`, final stage, port **4321**. Confirm that
   [score.yaml](score.yaml) shows a PostgreSQL resource called `flagged-rsvps`
   and connects it as `DATABASE_URL`. Orchard can reuse a resource of that name.
   Use an empty database for the move from Cloudflare. If the Score preview
   is missing, check GitHub access or create and bind PostgreSQL manually.
3. Set the runtime variables below. Use **Public link** for HTTPS. For a migration,
   keep the new site off the production domain and prevent signups until the import
   is complete. You can deploy privately first and then enable the link. Once you
   know the public hostname, set `BETTER_AUTH_URL` and restart the app.
4. The container applies pending SQL migrations before serving requests.
   Set an HTTP health check on `/health` to verify database access. The normal
   response is `200 ok`. A `421` on a dynamic page means the forwarded origin
   doesn't match `BETTER_AUTH_URL`. Serve the app behind Orchard's HTTPS proxy.

### Runtime variables

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string from the Score binding |
| `BETTER_AUTH_URL` | Exact public origin, including `https://`, without a path |
| `BETTER_AUTH_SECRET` | Existing session signing secret, or a new random secret of at least 32 characters for fresh sessions |
| `HCA_CLIENT_ID`, `HCA_CLIENT_SECRET` | Hack Club Auth application credentials |
| `ADMIN_SLACK_IDS` | Comma- or space-separated Slack IDs allowed to use `/admin` |
| `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` | Slack app credentials for the optional profile photo controls |
| `SLACK_TOKEN_KEY` | New Orchard encryption key used to stage the Slack tokens. For a fresh app use a random secret of at least 32 characters |

Register `<origin>/api/auth/oauth2/callback/hca` with Hack Club Auth and
`<origin>/slack/callback` with Slack. Slack needs the user scopes
`users.profile:read` and `users.profile:write`. Leave the Slack variables unset
to hide the controls on a fresh site. The migration checks the new key against
the staged connections before importing any data.

## Move existing Cloudflare data once

GitHub import transfers the code. The Worker secrets and the contents of D1
stay on Cloudflare. Keep the old Worker available for rollback and avoid writing
to both databases.

1. Verify the new app is healthy and the target tables are empty. Pause writes
   on the old site and keep the new one private. The importer makes multiple
   reads, so leave writes paused through verification.
2. Give the new app three temporary runtime variables. Set `D1_ACCOUNT_ID`
   and `D1_DATABASE_ID` from the old Worker's `flagged-rsvps` binding.
   Use a short-lived Cloudflare API token scoped to that account with
   [D1 Read](https://developers.cloudflare.com/api/d1/methods/query/) as
   `D1_READ_TOKEN`. Keep the token in Orchard's secret variables.
3. In the app's Orchard shell, run `node scripts/import-d1.mjs --check-slack`.
   This read-only check verifies the encrypted copies in D1's `orchard_slack_tokens`
   table using the new key. The original Worker keeps using the original key.
   If someone connected or reconnected after staging, refresh the staged copies
   while writes are paused. Disconnected accounts stay disconnected.
   After the check succeeds, run `node scripts/import-d1.mjs` once.
   This reads RSVPs (including removed rows and original IDs), encrypted
   Slack connections, saved photos and analytics choices. It refuses a
   populated destination and commits all three tables in one transaction.
   A failed import leaves the tables unchanged.
4. Compare the printed counts with D1. Check the following query in both
   database consoles, then remove the temporary variables and revoke the token.

```sql
SELECT count(*) AS rsvps, count(*) FILTER (WHERE deleted_at IS NULL) AS active,
       (SELECT count(token) FROM pfps) AS connections,
       (SELECT count(original) FROM pfps) AS originals,
       (SELECT count(*) FROM analytics_prefs) AS preferences
FROM rsvps;
```

5. Test sign-in, the dashboard, a referral link and admin access. When ready,
   configure the production domain in Orchard, update DNS, set the final origin
   and check both OAuth callbacks. Keep the old database intact. If new writes
   have reached PostgreSQL, reconcile them before switching back to D1.

## Local development

Use Node 24, Bun and a local PostgreSQL database. Copy `.env.example` to `.env`
and fill in the development values. Bun loads this file for the scripts.

```sh
bun install --frozen-lockfile
bun run db:migrate
bun run dev
```

Run `bun run astro check` for type checking and `bun run build` for a production
build. With `TEST_DATABASE_URL` pointing to a disposable PostgreSQL database,
`bun test tests/postgres.test.mjs` exercises the import and app queries using
synthetic data in a temporary schema.

## Features

`/dashboard` is the page people land on after they RSVP. It makes their Flagged
pfp in the browser (the platform's ASCII style, copied into `src/lib/pfp/`) from
their Slack photo or an uploaded picture, lets them download it or set it in
Slack, and shows their referral count and link. People connect Slack once; the
user token is kept encrypted in the `pfps` table, so Apply, "Switch back" (to the
Slack photo they had before, saved when they apply) and Disconnect are one click.
Uploads never leave the browser.

Analytics go to PostHog (US cloud, key in `src/lib/analytics/config.ts`) through
the same-origin proxy `/flagpole`, so ad blockers don't drop them. Signed-in people
are identified by their Slack ID. Browser events: `pfp_generated`, `pfp_downloaded`,
`pfp_apply_clicked`, `pfp_slack_photo_unavailable`, `referral_link_copied`, plus
pageviews and autocapture. Server events: `rsvp_created`, `referral_signed_up` (on
the referrer), `slack_connected`, `slack_connect_failed`, `pfp_applied_in_slack`,
`pfp_reverted_in_slack`, `slack_disconnected`.

`/admin` lists everyone who RSVP'd, with editing, soft delete (remove/restore)
and a referrals view. Anyone not in `ADMIN_SLACK_IDS` gets a 404.

`scripts/build-rsvp-import.ts` merged the old Airtable and Zite RSVPs into D1;
see the comment at the top for the merge rules.

## Prize image sources

The homepage serves optimized WebP photos and SVG logos from `public/prizes/`. The BLÅHAJ photo has a hand-traced transparency mask.

| Prize | Original |
| --- | --- |
| BLÅHAJ | [IKEA](https://www.ikea.com/gb/en/images/products/blahaj-soft-toy-shark__0710175_pe727378_s5.jpg?f=xl) |
| YubiKey | [Yubico](https://resources.yubico.com/53ZDUYE6/at/gkcgnvjfqrk832k4sgq3j5/yubikey5anfc-hero.png) |
| iFixit kit | [iFixit](https://cdn.shopify.com/s/files/1/0045/4092/4007/files/NhCBVLijW2sQ3c4K_365d9723-8222-46be-8160-31cec7c50244.jpg) |
| Pinecil | [PINE64](https://pine64.org/devices/images/pinecil.png) |
| Steam Deck OLED | [Valve press kit](https://cdn.akamai.steamstatic.com/steamdeck/images/press/renderings/press_oled_front_english.png) |
| Flipper Zero | [Flipper Devices](https://flipper.net/cdn/shop/files/product_flipper-zero_front.png) |
| LTT screwdriver | [LTT Store](https://www.lttstore.com/cdn/shop/files/lttstore_LTTScrewdriver_TransparencyFile.png?v=1741052373) |
| The Art of Deception | [Wiley](https://application.wiley-vch.de/books/tis/cover_big/0471237124.jpg) |
| TryHackMe | [Simple Icons](https://github.com/simple-icons/simple-icons/blob/develop/icons/tryhackme.svg) |
| Hack The Box | [Simple Icons](https://github.com/simple-icons/simple-icons/blob/develop/icons/hackthebox.svg) |
