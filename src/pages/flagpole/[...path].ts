// Same-origin proxy for PostHog, so ad blockers that block *.posthog.com don't drop events.
// /flagpole/static/* → PostHog's asset CDN, everything else → the US ingestion API.
//
// uBlock's lists (EasyPrivacy) also block PostHog's *paths* on any domain, e.g. `/i/v0/e/*`, so
// we never let the browser see that one: the remote config is rewritten to send events to
// EVENTS_PATH instead, and this proxy maps it back upstream. (The lazy-loaded extension scripts
// with blocked filenames are bundled in client.ts instead.)
import type { APIRoute } from "astro";
import { POSTHOG_API, POSTHOG_ASSETS, POSTHOG_PROXY_PATH } from "../../lib/analytics/config";

export const prerender = false;

const DROP = ["host", "cookie", "connection", "content-length", "accept-encoding", "x-forwarded-for"];
const UPSTREAM_EVENTS_PATH = "/i/v0/e/";
const EVENTS_PATH = "/hoist/";

export const ALL: APIRoute = async ({ request, url }) => {
  let path = url.pathname.slice(POSTHOG_PROXY_PATH.length) || "/";
  if (path.startsWith(EVENTS_PATH)) path = UPSTREAM_EVENTS_PATH + path.slice(EVENTS_PATH.length);
  const upstream = new URL(path.startsWith("/static/") ? POSTHOG_ASSETS : POSTHOG_API);
  upstream.pathname = path;
  upstream.search = url.search;
  const headers = new Headers(request.headers);
  for (const h of DROP) headers.delete(h);
  // keep the visitor's IP for PostHog's geo lookup
  const ip = request.headers.get("x-real-ip");
  if (ip) headers.set("x-forwarded-for", ip);
  const res = await fetch(upstream, {
    method: request.method,
    headers,
    body: request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer(),
    redirect: "manual",
  });
  const out = new Headers(res.headers);
  out.delete("set-cookie");
  // Node fetch already decoded the upstream response.
  out.delete("content-encoding");
  out.delete("content-length");
  out.delete("transfer-encoding");

  // Remote config (JSON from /array/<key>/config, JS from …/config.js, or inside /flags).
  if (res.ok && (path.startsWith("/array/") || path.startsWith("/flags"))) {
    const body = (await res.text()).replaceAll(`"${UPSTREAM_EVENTS_PATH}"`, `"${EVENTS_PATH}"`);
    out.delete("etag");
    return new Response(body, { status: res.status, headers: out });
  }
  return new Response(res.body, { status: res.status, headers: out });
};
