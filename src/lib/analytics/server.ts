// Server-side PostHog events: things that only the server knows happened (an RSVP was saved, Slack
// accepted a photo). Sent after the response with waitUntil, so they never slow a request down.
import { waitUntil } from "cloudflare:workers";
import { POSTHOG_API, POSTHOG_KEY } from "./config";

export function capture(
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
    fetch(`${POSTHOG_API}/i/v0/e/`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5_000),
    })
      .then((r) => {
        if (!r.ok) console.warn("posthog capture failed", event, r.status);
      })
      .catch((e) => console.warn("posthog capture failed", event, String(e))),
  );
}
