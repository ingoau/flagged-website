// Same-origin proxy for PostHog, so ad blockers that block *.posthog.com don't drop events.
// /flagpole/static/* → PostHog's asset CDN, everything else → the US ingestion API.
import type { APIRoute } from "astro";
import { POSTHOG_API, POSTHOG_ASSETS, POSTHOG_PROXY_PATH } from "../../lib/analytics/config";

export const prerender = false;

const DROP = ["host", "cookie", "connection", "content-length", "accept-encoding"];

export const ALL: APIRoute = async ({ request, url }) => {
  const path = url.pathname.slice(POSTHOG_PROXY_PATH.length) || "/";
  const upstream = new URL(path + url.search, path.startsWith("/static/") ? POSTHOG_ASSETS : POSTHOG_API);
  const headers = new Headers(request.headers);
  for (const h of DROP) headers.delete(h);
  // keep the visitor's IP for PostHog's geo lookup
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) headers.set("x-forwarded-for", ip);
  const res = await fetch(upstream, {
    method: request.method,
    headers,
    body: request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer(),
    redirect: "manual",
  });
  const out = new Headers(res.headers);
  out.delete("set-cookie");
  return new Response(res.body, { status: res.status, headers: out });
};
