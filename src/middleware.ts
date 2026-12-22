import { defineMiddleware } from "astro:middleware";
import { env } from "node:process";

// Trust only the configured public origin for cookies, form posts and OAuth redirects.
// Orchard's internal probe can use the pod address without forwarded headers.
export const onRequest = defineMiddleware(({ isPrerendered, url }, next) => {
  if (isPrerendered || url.pathname === "/health" || import.meta.env.DEV)
    return next();
  if (!env.BETTER_AUTH_URL)
    return new Response("Set BETTER_AUTH_URL", { status: 503 });
  if (url.origin !== new URL(env.BETTER_AUTH_URL).origin) {
    return new Response("Unexpected host or protocol", { status: 421 });
  }
  return next();
});
