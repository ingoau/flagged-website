// Browser PostHog, loaded once per page from Layout.astro. Events go through our /flagpole proxy.
import posthog from "posthog-js";
// PostHog lazy-loads these from /static/<name>.js, and uBlock blocks those filenames on any
// domain. Bundling them registers them up front, so posthog-js never requests them.
// (Turning on session replay later would need "posthog-js/dist/posthog-recorder" here too.)
import "posthog-js/dist/web-vitals-with-attribution";
import "posthog-js/dist/dead-clicks-autocapture";
import { ANALYTICS_PREF_COOKIE, POSTHOG_KEY, POSTHOG_PROXY_PATH, POSTHOG_UI } from "./config";

// The "Turn off" switch: `off.<ms>` or `on.<ms>`, newest wins (see optout.ts for the server side).
const COOKIE_RE = new RegExp(`(?:^|;\\s*)${ANALYTICS_PREF_COOKIE}=([^;]*)`);
const cookiePref = () => COOKIE_RE.exec(document.cookie)?.[1] ?? "";

function writeCookie(pref: string) {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${ANALYTICS_PREF_COOKIE}=${pref}; Path=/; SameSite=Lax; Max-Age=${60 * 60 * 24 * 365}${secure}`;
}

/** Signed-in pages render their account's choice (already merged with the cookie); others use the cookie. */
function currentPref(): string {
  return document.body.dataset.phPref ?? cookiePref();
}

export function analyticsOff(): boolean {
  return currentPref().startsWith("off.");
}

let started = false;
export function startAnalytics() {
  // keep this browser's cookie in step with their account, for the static pages
  const account = document.body.dataset.phPref;
  if (account && account !== cookiePref()) writeCookie(account);
  if (started || analyticsOff()) return;
  started = true;
  posthog.init(POSTHOG_KEY, {
    api_host: POSTHOG_PROXY_PATH,
    ui_host: POSTHOG_UI,
    defaults: "2025-11-30",
    person_profiles: "identified_only",
  });
  // Our switch decides; undo PostHog's own remembered opt-out from an earlier "Turn off".
  if (posthog.has_opted_out_capturing()) posthog.opt_in_capturing();
  const { phId, phName, phReset } = document.body.dataset;
  if (phReset !== undefined) posthog.reset();
  else if (phId && posthog.get_distinct_id() !== phId) posthog.identify(phId, { name: phName, slack_id: phId });
}

/** "Turn off"/"Turn on": this browser's cookie, PostHog itself, and (when signed in) their account. */
export async function setAnalyticsOff(off: boolean) {
  const pref = `${off ? "off" : "on"}.${Date.now()}`;
  writeCookie(pref);
  if (document.body.dataset.phPref !== undefined) document.body.dataset.phPref = pref;
  if (off && started) posthog.opt_out_capturing();
  const res = await fetch("/api/analytics", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pref }),
  }).catch(() => null);
  if (!off) {
    if (started) posthog.opt_in_capturing();
    else startAnalytics();
  }
  return !!res?.ok;
}

/** Send an event (no-op until startAnalytics ran, or while analytics are off). */
export function track(event: string, properties?: Record<string, unknown>) {
  if (started && !analyticsOff()) posthog.capture(event, properties);
}
