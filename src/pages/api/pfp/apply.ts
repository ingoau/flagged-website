// "Apply in Slack", step 1: park the finished picture and send the browser to Slack's sign-in.
// Step 2 is /slack/callback.
import type { APIRoute } from "astro";
import { getActiveRsvp } from "../../../lib/db";
import {
  MAX_ORIGINAL_BYTES,
  MAX_PNG_BYTES,
  SLACK_STATE_COOKIE,
  savePending,
  slackAuthorizeUrl,
  slackConfigured,
} from "../../../lib/pfp/server";
import { getUser } from "../../../lib/session";

export const prerender = false;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];
const starts = (b: ArrayBuffer, magic: number[]) => {
  const u = new Uint8Array(b, 0, Math.min(b.byteLength, magic.length));
  return magic.every((v, i) => u[i] === v);
};

export const POST: APIRoute = async (ctx) => {
  if (!slackConfigured()) return json(404, { error: "Applying in Slack isn't set up yet." });
  const user = await getUser(ctx);
  if (!user) return json(401, { error: "Sign in first." });
  if (!(await getActiveRsvp(user.slackId))) return json(403, { error: "RSVP first." });

  let form: FormData;
  try {
    form = await ctx.request.formData();
  } catch {
    return json(400, { error: "Bad upload." });
  }
  const png = form.get("png");
  const original = form.get("original");
  const originalKey = form.get("originalKey");
  if (!(png instanceof File) || !(original instanceof File)) return json(400, { error: "Bad upload." });
  if (png.size > MAX_PNG_BYTES || original.size > MAX_ORIGINAL_BYTES) return json(413, { error: "That picture is too large." });
  const [pngBytes, originalBytes] = await Promise.all([png.arrayBuffer(), original.arrayBuffer()]);
  if (!starts(pngBytes, PNG_MAGIC) || !starts(originalBytes, JPEG_MAGIC)) return json(400, { error: "Bad upload." });

  await savePending(
    user.slackId,
    pngBytes,
    originalBytes,
    typeof originalKey === "string" && originalKey ? originalKey.slice(0, 200) : null,
  );

  const state = crypto.randomUUID();
  ctx.cookies.set(SLACK_STATE_COOKIE, state, {
    path: "/slack",
    httpOnly: true,
    secure: ctx.url.protocol === "https:",
    sameSite: "lax",
    maxAge: 15 * 60,
  });
  return json(200, { url: slackAuthorizeUrl(ctx.url.origin, state) });
};
