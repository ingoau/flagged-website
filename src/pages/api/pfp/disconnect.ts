// "Disconnect": revoke and forget their Slack token.
import type { APIRoute } from "astro";
import { errorResponse, json, rsvpUser } from "../../../lib/pfp/api";
import { disconnect } from "../../../lib/pfp/server";
import { capture } from "../../../lib/analytics/server";

export const prerender = false;

export const POST: APIRoute = async (ctx) => {
  const user = await rsvpUser(ctx);
  if (user instanceof Response) return user;
  try {
    await disconnect(user.slackId);
    capture(ctx.request, user.slackId, "slack_disconnected");
    return json(200, { ok: true });
  } catch (e) {
    return errorResponse(e, "slack disconnect");
  }
};
