// POST {pref: "off.<ms>" | "on.<ms>"}: the "Turn off"/"Turn on" switch. The browser sets the cookie itself; this saves
// the choice against the signed-in person (signed-out visitors just get a 204).
import type { APIRoute } from "astro";
import { getUser } from "../../lib/session";
import { parsePref, savePref } from "../../lib/analytics/optout";

export const prerender = false;

export const POST: APIRoute = async ({ request, url }) => {
  if (request.headers.get("origin") !== url.origin) return new Response("Forbidden", { status: 403 });
  const body = (await request.json().catch(() => null)) as { pref?: unknown } | null;
  const pref = typeof body?.pref === "string" ? parsePref(body.pref) : null;
  if (!pref) return new Response("Bad request", { status: 400 });
  const user = await getUser({ request });
  if (user) await savePref(user.slackId, pref);
  return new Response(null, { status: 204 });
};
