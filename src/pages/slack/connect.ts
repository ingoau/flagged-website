// Start connecting Slack. `?then=apply|revert` is carried through so the dashboard can finish the
// action the person clicked once they're back.
import type { APIRoute } from "astro";
import { SLACK_STATE_COOKIE, SLACK_THEN_COOKIE, slackAuthorizeUrl, slackConfigured } from "../../lib/pfp/server";
import { getUser } from "../../lib/session";

export const prerender = false;

const THEN = new Set(["apply", "revert"]);

export const GET: APIRoute = async (ctx) => {
  if (!slackConfigured()) return ctx.redirect("/dashboard");
  if (!(await getUser(ctx))) return ctx.redirect("/dashboard");
  const state = crypto.randomUUID();
  const opts = {
    path: "/slack",
    httpOnly: true,
    secure: ctx.url.protocol === "https:",
    sameSite: "lax" as const,
    maxAge: 15 * 60,
  };
  ctx.cookies.set(SLACK_STATE_COOKIE, state, opts);
  const then = ctx.url.searchParams.get("then") ?? "";
  if (THEN.has(then)) ctx.cookies.set(SLACK_THEN_COOKIE, then, opts);
  else ctx.cookies.delete(SLACK_THEN_COOKIE, { path: "/slack" });
  return ctx.redirect(slackAuthorizeUrl(ctx.url.origin, state));
};
