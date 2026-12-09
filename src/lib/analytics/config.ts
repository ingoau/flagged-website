// PostHog (US cloud). The project key is public by design: it can only send events.
// People are identified by their Slack ID, so the Flagged platform can identify them the same way later
// and both sites' events land on one person.
export const POSTHOG_KEY = "phc_nc5w8owWTF5YRiuD6MyyJ2nqWVPr2zHJXPNf3vJi3Nuv";
export const POSTHOG_API = "https://us.i.posthog.com";
export const POSTHOG_ASSETS = "https://us-assets.i.posthog.com";
export const POSTHOG_UI = "https://us.posthog.com";
/** Our same-origin proxy for POSTHOG_API (see src/pages/flagpole; named so ad-block lists don't match it), so ad blockers don't drop events. */
export const POSTHOG_PROXY_PATH = "/flagpole";
/** The visitor's analytics switch, `off.<ms>` or `on.<ms>`. Readable by JS so static pages can check it. */
export const ANALYTICS_PREF_COOKIE = "flagged_analytics";
