// Server-side PostHog events: things that only the server knows happened (an RSVP was saved, Slack
// accepted a photo). Sent after the response with waitUntil, so they never slow a request down.
import { waitUntil } from "cloudflare:workers";
import { POSTHOG_API, POSTHOG_KEY } from "./config";
import { resolvePref } from "./optout";

/**
 * `request` is the one that caused the event, if it came from the person themselves: its cookie
 * counts as turning analytics off. Either way, people who turned it off while signed in are skipped.
 */
export function capture(
  request: Request | null,
  slackId: string,
  event: string,
  properties: Record<string, unknown> = {},
  personProps?: Record<string, unknown>,
) {
  const body = {
    api_key: POSTHOG_KEY,
    event,
    distinct_id: slackId,
    timestamp: new Date().toISOString(),
    properties: { ...properties, $lib: "flagged-website-server", ...(personProps ? { $set: personProps } : {}) },
  };
  waitUntil(
    resolvePref(request, slackId)
      .then((pref) =>
        pref?.off
          ? null
          : fetch(`${POSTHOG_API}/i/v0/e/`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
              signal: AbortSignal.timeout(5_000),
            }),
      )
      .then((r) => {
        if (!r) return;
        if (!r.ok) console.warn("posthog capture failed", event, r.status);
      })
      .catch((e) => console.warn("posthog capture failed", event, String(e))),
  );
}
