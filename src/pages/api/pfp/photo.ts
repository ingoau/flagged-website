// The photo to make the person's pfp from (their Slack photo, or the saved original while they wear
// ours). Served from our origin so the browser can read its pixels.
import type { APIRoute } from "astro";
import { errorResponse, rsvpUser } from "../../../lib/pfp/api";
import { sourcePhoto } from "../../../lib/pfp/server";

export const prerender = false;

export const GET: APIRoute = async (ctx) => {
  const user = await rsvpUser(ctx);
  if (user instanceof Response) return user;
  try {
    const photo = await sourcePhoto(user.slackId);
    return new Response(photo.bytes, {
      headers: {
        "content-type": photo.type,
        "cache-control": "private, no-store",
        "x-pfp-wearing": photo.wearing ? "1" : "0",
        "x-pfp-connected": photo.connected ? "1" : "0",
      },
    });
  } catch (e) {
    return errorResponse(e, "pfp photo");
  }
};
