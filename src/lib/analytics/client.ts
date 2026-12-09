// Browser PostHog, loaded once per page from Layout.astro. Events go through our /flagpole proxy.
import posthog from "posthog-js";
// PostHog lazy-loads these from /static/<name>.js, and uBlock blocks those filenames on any
// domain. Bundling them registers them up front, so posthog-js never requests them.
// (Turning on session replay later would need "posthog-js/dist/posthog-recorder" here too.)
import "posthog-js/dist/web-vitals-with-attribution";
import "posthog-js/dist/dead-clicks-autocapture";
import { POSTHOG_KEY, POSTHOG_PROXY_PATH, POSTHOG_UI } from "./config";

let started = false;
export function startAnalytics() {
  if (started) return posthog;
  started = true;
  posthog.init(POSTHOG_KEY, {
    api_host: POSTHOG_PROXY_PATH,
    ui_host: POSTHOG_UI,
    defaults: "2025-11-30",
    person_profiles: "identified_only",
  });
  const { phId, phName, phReset } = document.body.dataset;
  if (phReset !== undefined) posthog.reset();
  else if (phId && posthog.get_distinct_id() !== phId) posthog.identify(phId, { name: phName, slack_id: phId });
  return posthog;
}

/** Send an event (no-op until startAnalytics ran, e.g. if the script failed to load). */
export function track(event: string, properties?: Record<string, unknown>) {
  if (started) posthog.capture(event, properties);
}
