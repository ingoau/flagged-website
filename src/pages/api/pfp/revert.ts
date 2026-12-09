// "Switch back": put the photo they had before our pfp back in Slack.
import type { APIRoute } from "astro";
import { errorResponse, json, rsvpUser } from "../../../lib/pfp/api";
import { revertPfp, slackConfigured } from "../../../lib/pfp/server";
import { capture } from "../../../lib/analytics/server";

export const prerender = false;

export const POST: APIRoute = async (ctx) => {
  if (!slackConfigured()) return json(404, { error: "Slack isn't set up yet." });
  const user = await rsvpUser(ctx);
  if (user instanceof Response) return user;
  try {
    await revertPfp(user.slackId);
    capture(ctx.request, user.slackId, "pfp_reverted_in_slack", {}, { flagged_pfp: false });
    return json(200, { ok: true });
  } catch (e) {
    return errorResponse(e, "pfp revert");
  }
};
