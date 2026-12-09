// Shared bits for the /api/pfp routes: JSON replies and the signed-in, RSVP'd person.
import type { APIContext } from "astro";
import { getActiveRsvp } from "../db";
import { getUser, type SessionUser } from "../session";
import { PfpError } from "./server";

export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/** The signed-in person with an active RSVP, or the error response to send. */
export async function rsvpUser(ctx: APIContext): Promise<SessionUser | Response> {
  const user = await getUser(ctx);
  if (!user) return json(401, { error: "Sign in first." });
  if (!(await getActiveRsvp(user.slackId))) return json(403, { error: "RSVP first." });
  return user;
}

/** PfpErrors become their message (and code); anything else is logged and gets a generic message. */
export function errorResponse(e: unknown, what: string): Response {
  if (e instanceof PfpError) return json(e.code === "not_connected" ? 409 : 502, { error: e.message, code: e.code });
  console.error(`${what} failed`, e);
  return json(500, { error: "Something went wrong. Try again in a minute." });
}
