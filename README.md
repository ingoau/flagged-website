# Astro Starter Kit: Basics

```sh
bun create astro@latest -- --template basics
```

> 🧑‍🚀 **Seasoned astronaut?** Delete this file. Have fun!

## 🚀 Project Structure

Inside of your Astro project, you'll see the following folders and files:

```text
/
├── public/
│   └── favicon.svg
├── src
│   ├── assets
│   │   └── astro.svg
│   ├── components
│   │   └── Welcome.astro
│   ├── layouts
│   │   └── Layout.astro
│   └── pages
│       └── index.astro
└── package.json
```

To learn more about the folder structure of an Astro project, refer to [our guide on project structure](https://docs.astro.build/en/basics/project-structure/).

## 🧞 Commands

All commands are run from the root of the project, from a terminal:

| Command               | Action                                           |
| :-------------------- | :----------------------------------------------- |
| `bun install`         | Installs dependencies                            |
| `bun dev`             | Starts local dev server at `localhost:4321`      |
| `bun build`           | Build your production site to `./dist/`          |
| `bun preview`         | Preview your build locally, before deploying     |
| `bun astro ...`       | Run CLI commands like `astro add`, `astro check` |
| `bun astro -- --help` | Get help using the Astro CLI                     |

## 👀 Want to learn more?

Feel free to check [our documentation](https://docs.astro.build) or jump into our [Discord server](https://astro.build/chat).

## Cloudflare Workers + D1

The site runs on Cloudflare Workers (`@astrojs/cloudflare`) and keeps RSVPs in
the D1 database `flagged-rsvps` (binding `DB`).

| Command | Action |
| :--- | :--- |
| `bun run db:migrate:local` | Apply `migrations/` to the local D1 database |
| `bun run db:migrate:remote` | Apply `migrations/` to the real D1 database |
| `bun run deploy` | Build and deploy the Worker |
| `bun run types` | Regenerate `worker-configuration.d.ts` after changing `wrangler.jsonc` |

Secrets (copy `.dev.vars.example` to `.dev.vars` locally, `wrangler secret put` in production):

- `HCA_CLIENT_ID`, `HCA_CLIENT_SECRET`: Hack Club Auth app
- `BETTER_AUTH_SECRET`: random string for signing sessions
- `BETTER_AUTH_URL`: the site's public URL
- `ADMIN_SLACK_IDS`: Slack IDs allowed into `/admin`, separated by commas or spaces
- `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`: Slack app for "Apply in Slack" on the
  dashboard (user scopes `users.profile:read` and `users.profile:write` only, redirect URL
  `<site>/slack/callback`). Set either to an empty string to hide the Slack buttons.
- `SLACK_TOKEN_KEY`: random string (32+ characters) that encrypts the saved Slack tokens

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
