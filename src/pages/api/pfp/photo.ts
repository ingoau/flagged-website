// The signed-in person's Slack photo to make a pfp from (or the saved original while they wear ours).
// Served from our origin so the browser can read its pixels.
import type { APIRoute } from "astro";
import { getActiveRsvp } from "../../../lib/db";
import { PfpError, sourcePhoto } from "../../../lib/pfp/server";
import { getUser } from "../../../lib/session";

export const prerender = false;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export const GET: APIRoute = async (ctx) => {
  const user = await getUser(ctx);
  if (!user) return json(401, { error: "Sign in first." });
  if (!(await getActiveRsvp(user.slackId))) return json(403, { error: "RSVP first." });
  try {
    const photo = await sourcePhoto(user.slackId);
    return new Response(photo.bytes, {
      headers: {
        "content-type": photo.type,
        "cache-control": "private, no-store",
        "x-pfp-key": photo.key ?? "",
        "x-pfp-wearing": photo.wearing ? "1" : "0",
      },
    });
  } catch (e) {
    if (e instanceof PfpError) return json(502, { error: e.message });
    console.error("pfp photo failed", e);
    return json(502, { error: "Couldn't load your Slack photo. Try again in a minute." });
  }
};
