// "Apply in Slack": set the finished pfp (a PNG made in the browser) with their saved Slack token.
import type { APIRoute } from "astro";
import { errorResponse, json, rsvpUser } from "../../../lib/pfp/api";
import { MAX_PNG_BYTES, applyPfp, slackConfigured } from "../../../lib/pfp/server";
import { capture } from "../../../lib/analytics/server";

export const prerender = false;

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export const POST: APIRoute = async (ctx) => {
  if (!slackConfigured()) return json(404, { error: "Applying in Slack isn't set up yet." });
  const user = await rsvpUser(ctx);
  if (user instanceof Response) return user;

  const form = await ctx.request.formData().catch(() => null);
  const png = form?.get("png");
  if (!(png instanceof File)) return json(400, { error: "Bad upload." });
  if (png.size > MAX_PNG_BYTES) return json(413, { error: "That picture is too large." });
  const bytes = await png.arrayBuffer();
  const head = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, PNG_MAGIC.length));
  if (!PNG_MAGIC.every((v, i) => head[i] === v)) return json(400, { error: "Bad upload." });

  try {
    await applyPfp(user.slackId, bytes);
    capture(ctx.request, user.slackId, "pfp_applied_in_slack", { source: form?.get("source") === "upload" ? "upload" : "slack" }, { flagged_pfp: true });
    return json(200, { ok: true });
  } catch (e) {
    return errorResponse(e, "pfp apply");
  }
};
