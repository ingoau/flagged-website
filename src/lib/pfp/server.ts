// Server side of the pfp generator: the user's current Slack photo (via Cachet, no Slack token),
// the saved original while they wear our pfp, and "Apply in Slack" (one-shot user token with only
// users.profile:write, revoked straight after use).
import { env } from "cloudflare:workers";

const CACHET_URL = "https://cachet.hackclub.com";
const SLACK_ID = /^[UW][A-Z0-9]{6,}$/;
const PHOTO_HOSTS = /^(?:[a-z0-9-]+\.)*(?:slack-edge\.com|slack\.com|gravatar\.com)$/i;
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
/** The finished pfp (1024 PNG) and the 512 JPEG original; D1 rows max out at 2 MB together. */
export const MAX_PNG_BYTES = 1_500_000;
export const MAX_ORIGINAL_BYTES = 300_000;
/** How long a picture waits for Slack's sign-in to come back. */
const PENDING_MINUTES = 15;
const USER_SCOPE = "users.profile:write";
export const SLACK_STATE_COOKIE = "flagged_slack_state";

export class PfpError extends Error {}

const db = () => env.DB;
/** D1 hands BLOB columns back as plain arrays of byte values. */
type Blobish = number[] | ArrayBuffer;
const bytesOf = (b: Blobish) => new Uint8Array(b).buffer;
const now = () => new Date().toISOString();

export const slackConfigured = () => Boolean(env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET);

/**
 * A Slack avatar URL's identity without its size: `…/2025-01-15/8301234567_ab12cd_512.jpg`
 * → `8301234567_ab12cd`. Every size of one photo shares it; a new photo gets a new one.
 */
export function avatarKey(url: string): string {
  try {
    const path = new URL(url).pathname;
    const m = path.match(/\/(\d+_[0-9a-f]+)(?:_(?:\d+|original))?\.[a-z]+$/i);
    return m ? m[1] : path;
  } catch {
    return url;
  }
}

/** Fetch a photo, following redirects by hand so every hop stays on a Slack/Gravatar host. */
async function fetchImage(url: string): Promise<{ bytes: ArrayBuffer; type: string }> {
  for (let hop = 0; hop < 4; hop++) {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new PfpError("Unexpected profile picture URL.");
    }
    if (u.protocol !== "https:" || !PHOTO_HOSTS.test(u.hostname)) throw new PfpError("Unexpected profile picture host.");
    const res = await fetch(u, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
    const next = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && next) {
      url = new URL(next, u).toString();
      continue;
    }
    if (!res.ok) throw new PfpError(`Could not load your Slack photo (${res.status}).`);
    if (Number(res.headers.get("content-length") ?? 0) > MAX_PHOTO_BYTES) throw new PfpError("Your Slack photo is too large.");
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength > MAX_PHOTO_BYTES) throw new PfpError("Your Slack photo is too large.");
    return { bytes, type: res.headers.get("content-type") ?? "image/jpeg" };
  }
  throw new PfpError("Too many redirects loading your Slack photo.");
}

type PfpRow = {
  original: Blobish | null;
  original_key: string | null;
  applied_key: string | null;
};

/** The photo to make a pfp from: their Slack photo, or the saved original while they wear our pfp. */
export async function sourcePhoto(
  slackId: string,
): Promise<{ bytes: ArrayBuffer; type: string; key: string | null; wearing: boolean }> {
  if (!SLACK_ID.test(slackId)) throw new PfpError("Your account has no Slack profile picture.");
  let location: string | null = null;
  try {
    const res = await fetch(`${CACHET_URL}/users/${encodeURIComponent(slackId)}/r`, {
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    location = res.headers.get("location");
  } catch {
    // handled below
  }
  if (!location) throw new PfpError("Couldn't find your Slack photo. Try again in a minute.");
  const key = avatarKey(location);

  const row = await db()
    .prepare("SELECT original, original_key, applied_key FROM pfps WHERE slack_id = ?")
    .bind(slackId)
    .first<PfpRow>();
  // An apply Slack never confirmed: any photo other than the original may be the pfp we set.
  const unconfirmed = row?.applied_key === "unconfirmed" && key !== row.original_key;
  const wearing = !!row?.original && (key === row.applied_key || unconfirmed);
  if (wearing) return { bytes: bytesOf(row!.original!), type: "image/jpeg", key: row!.original_key, wearing };
  const photo = await fetchImage(location);
  return { ...photo, key, wearing: false };
}

/** Park the picture until Slack's sign-in comes back. */
export async function savePending(slackId: string, png: ArrayBuffer, original: ArrayBuffer, originalKey: string | null) {
  const t = now();
  await db()
    .prepare(
      `INSERT INTO pfps (slack_id, pending_png, pending_original, pending_original_key, pending_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5)
       ON CONFLICT (slack_id) DO UPDATE SET pending_png = ?2, pending_original = ?3,
         pending_original_key = ?4, pending_at = ?5, updated_at = ?5`,
    )
    .bind(slackId, png, original, originalKey, t)
    .run();
}

async function takePending(slackId: string) {
  const row = await db()
    .prepare("SELECT pending_png, pending_original, pending_original_key, pending_at FROM pfps WHERE slack_id = ?")
    .bind(slackId)
    .first<{
      pending_png: Blobish | null;
      pending_original: Blobish | null;
      pending_original_key: string | null;
      pending_at: string | null;
    }>();
  if (!row?.pending_png || !row.pending_at) return null;
  if (Date.now() - Date.parse(row.pending_at) > PENDING_MINUTES * 60_000) return null;
  return row;
}

async function clearPending(slackId: string) {
  await db()
    .prepare(
      "UPDATE pfps SET pending_png = NULL, pending_original = NULL, pending_original_key = NULL, pending_at = NULL, updated_at = ? WHERE slack_id = ?",
    )
    .bind(now(), slackId)
    .run();
}

// ---------------------------------------------------------------- Slack

export const slackRedirectUri = (origin: string) => `${origin}/slack/callback`;

export function slackAuthorizeUrl(origin: string, state: string): string {
  const u = new URL("https://slack.com/oauth/v2/authorize");
  u.searchParams.set("client_id", env.SLACK_CLIENT_ID);
  // user scope only: no bot scopes, so Slack asks for nothing else
  u.searchParams.set("user_scope", USER_SCOPE);
  u.searchParams.set("redirect_uri", slackRedirectUri(origin));
  u.searchParams.set("state", state);
  return u.toString();
}

type SlackResponse = { ok: boolean; error?: string } & Record<string, unknown>;

async function slack(method: string, init: RequestInit & { token?: string }): Promise<SlackResponse> {
  const { token, ...rest } = init;
  const res = await fetch(`https://slack.com/api/${method}`, {
    ...rest,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(rest.headers ?? {}) },
    signal: AbortSignal.timeout(20_000),
  });
  return (await res.json().catch(() => ({ ok: false, error: `http_${res.status}` }))) as SlackResponse;
}

async function revoke(token: string) {
  await slack("auth.revoke", { method: "POST", token }).catch(() => {});
}

export type ApplyResult = "applied" | "wrong_account" | "expired" | "error";

/** Slack's sign-in came back: set the parked picture as their photo, then revoke the token. */
export async function finishApply(slackId: string, origin: string, code: string): Promise<ApplyResult> {
  const auth = await slack("oauth.v2.access", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.SLACK_CLIENT_ID,
      client_secret: env.SLACK_CLIENT_SECRET,
      code,
      redirect_uri: slackRedirectUri(origin),
    }),
  });
  const user = auth.authed_user as { id?: string; access_token?: string } | undefined;
  if (!auth.ok || !user?.access_token) {
    console.error("slack oauth failed", auth.error);
    return "error";
  }
  const token = user.access_token;
  try {
    if (user.id !== slackId) return "wrong_account";
    const pending = await takePending(slackId);
    if (!pending) return "expired";

    const form = new FormData();
    form.set("image", new Blob([bytesOf(pending.pending_png!)], { type: "image/png" }), "flagged.png");
    const set = await slack("users.setPhoto", { method: "POST", token, body: form });
    if (!set.ok) {
      console.error("slack setPhoto failed", set.error);
      return "error";
    }
    const p = (set.profile ?? {}) as Record<string, string | undefined>;
    const url = p.image_1024 ?? p.image_512 ?? p.image_original;
    const t = now();
    await db()
      .prepare(
        `UPDATE pfps SET original = pending_original, original_key = pending_original_key,
           applied_key = ?, applied_at = ?, updated_at = ? WHERE slack_id = ?`,
      )
      .bind(url ? avatarKey(url) : "unconfirmed", t, t, slackId)
      .run();
    await clearPending(slackId);
    return "applied";
  } finally {
    await revoke(token);
  }
}
