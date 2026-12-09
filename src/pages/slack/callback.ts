// Slack's sign-in came back: keep their token and return to the dashboard, which finishes the
// action they clicked (?then=apply|revert).
import type { APIRoute } from "astro";
import { SLACK_STATE_COOKIE, SLACK_THEN_COOKIE, finishConnect, slackConfigured } from "../../lib/pfp/server";
import { getUser } from "../../lib/session";
import { capture } from "../../lib/analytics/server";

export const prerender = false;

export const GET: APIRoute = async (ctx) => {
  const expected = ctx.cookies.get(SLACK_STATE_COOKIE)?.value;
  const then = ctx.cookies.get(SLACK_THEN_COOKIE)?.value;
  ctx.cookies.delete(SLACK_STATE_COOKIE, { path: "/slack" });
  ctx.cookies.delete(SLACK_THEN_COOKIE, { path: "/slack" });
  const back = (result: string, next?: string) =>
    ctx.redirect(`/dashboard?slack=${result}${next ? `&then=${encodeURIComponent(next)}` : ""}`);

  if (!slackConfigured()) return back("error");
  const user = await getUser(ctx);
  if (!user) return ctx.redirect("/dashboard");

  const params = ctx.url.searchParams;
  if (params.get("error")) {
    capture(ctx.request, user.slackId, "slack_connect_failed", { reason: "cancelled" });
    return back("cancelled");
  }
  const state = params.get("state");
  const code = params.get("code");
  if (!expected || !state || state !== expected || !code) return back("expired");

  try {
    const result = await finishConnect(user.slackId, ctx.url.origin, code);
    if (result === "connected") capture(ctx.request, user.slackId, "slack_connected", { then: then ?? null });
    else capture(ctx.request, user.slackId, "slack_connect_failed", { reason: result });
    return back(result, result === "connected" ? then : undefined);
  } catch (e) {
    console.error("slack connect failed", e);
    return back("error");
  }
};
