// "Apply in Slack", step 2: Slack's sign-in came back. Set the parked picture, revoke the token,
// and go back to the dashboard with the outcome.
import type { APIRoute } from "astro";
import { SLACK_STATE_COOKIE, finishApply, slackConfigured } from "../../lib/pfp/server";
import { getUser } from "../../lib/session";

export const prerender = false;

export const GET: APIRoute = async (ctx) => {
  const back = (result: string) => ctx.redirect(`/dashboard?slack=${result}`);
  if (!slackConfigured()) return back("error");
  const user = await getUser(ctx);
  if (!user) return ctx.redirect("/dashboard");

  const expected = ctx.cookies.get(SLACK_STATE_COOKIE)?.value;
  ctx.cookies.delete(SLACK_STATE_COOKIE, { path: "/slack" });
  const params = ctx.url.searchParams;
  if (params.get("error")) return back("cancelled");
  const state = params.get("state");
  const code = params.get("code");
  if (!expected || !state || state !== expected || !code) return back("expired");

  try {
    return back(await finishApply(user.slackId, ctx.url.origin, code));
  } catch (e) {
    console.error("slack apply failed", e);
    return back("error");
  }
};
