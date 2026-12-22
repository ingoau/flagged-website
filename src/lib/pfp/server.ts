// Server side of the pfp generator.
//
// Slack: people connect once (user scopes users.profile:read + users.profile:write, no bot scopes).
// The user token is kept encrypted in PostgreSQL (AES-GCM, key from SLACK_TOKEN_KEY) and never sent to the
// browser, so Apply and Revert are one click afterwards. Disconnect revokes and deletes it; a token
// Slack rejects is dropped and they connect again.
//
// Photos: their current Slack photo comes from Slack itself when connected, otherwise from Cachet.
// When they apply, their current Slack photo is saved as `original` (unless they're already wearing
// our pfp), so Revert can put it back and new pfps are made from it instead of from the ASCII art.
import { env } from "node:process";
import { pool } from "../postgres";

const CACHET_URL = "https://cachet.hackclub.com";
const SLACK_ID = /^[UW][A-Z0-9]{6,}$/;
const PHOTO_HOSTS = /^(?:[a-z0-9-]+\.)*(?:slack-edge\.com|slack\.com|gravatar\.com)$/i;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
/** Limit saved originals to 1.5 MB. */
const MAX_ORIGINAL_BYTES = 1_500_000;
/** The finished pfp the browser sends (1024 PNG, about 1 MB). */
export const MAX_PNG_BYTES = 4 * 1024 * 1024;
const USER_SCOPES = "users.profile:read,users.profile:write";
// Slack answers these when the token can't be used any more: drop it and connect again.
const DEAD_TOKEN = new Set(["invalid_auth", "not_authed", "token_revoked", "token_expired", "account_inactive", "missing_scope"]);
export const SLACK_STATE_COOKIE = "flagged_slack_state";
/** What to do after connecting: the dashboard picks it up from ?then=. */
export const SLACK_THEN_COOKIE = "flagged_slack_then";

/** A message that's fine to show the person. `code` tells the page what to do next. */
export class PfpError extends Error {
  constructor(
    message: string,
    public code: "not_connected" | "no_original" | "unavailable" = "unavailable",
  ) {
    super(message);
  }
}

const bytesOf = (b: Buffer) => new Uint8Array(b).buffer;
const now = () => new Date().toISOString();

export const slackConfigured = () => Boolean(env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET && env.SLACK_TOKEN_KEY);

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
    if (!res.ok) throw new PfpError(`Couldn't load your Slack photo (${res.status}).`);
    if (Number(res.headers.get("content-length") ?? 0) > MAX_PHOTO_BYTES) throw new PfpError("Your Slack photo is too large.");
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength > MAX_PHOTO_BYTES) throw new PfpError("Your Slack photo is too large.");
    return { bytes, type: res.headers.get("content-type") ?? "image/jpeg" };
  }
  throw new PfpError("Too many redirects loading your Slack photo.");
}

// ---------------------------------------------------------------- token encryption

let keyPromise: Promise<CryptoKey> | null = null;
function tokenKey(): Promise<CryptoKey> {
  keyPromise ??= (async () => {
    const secret = env.SLACK_TOKEN_KEY;
    if (!secret || secret.length < 32) throw new Error("SLACK_TOKEN_KEY must be at least 32 characters");
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), "HKDF", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: new TextEncoder().encode("flagged slack token v1") },
      base,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
  })();
  return keyPromise;
}

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function encrypt(token: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await tokenKey(), new TextEncoder().encode(token)));
  return `v1.${b64(iv)}.${b64(ct)}`;
}

async function decrypt(blob: string): Promise<string | null> {
  const [v, iv, ct] = blob.split(".");
  if (v !== "v1" || !iv || !ct) return null;
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await tokenKey(), unb64(ct));
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- rows

type PfpRow = {
  token: string | null;
  original: Buffer | null;
  original_key: string | null;
  applied_key: string | null;
};

async function getRow(slackId: string): Promise<PfpRow | null> {
  const { rows } = await pool.query<PfpRow>("SELECT token, original, original_key, applied_key FROM pfps WHERE slack_id = $1", [slackId]);
  return rows[0] ?? null;
}

/** Insert the row if needed, then set the given columns. */
async function upsert(slackId: string, set: Record<string, string | ArrayBuffer | null>) {
  const cols = Object.keys(set);
  const values = Object.values(set).map(value => value instanceof ArrayBuffer ? Buffer.from(value) : value);
  const params = [slackId, ...values, now()];
  await pool.query(
    `INSERT INTO pfps (slack_id, ${cols.join(", ")}, updated_at) VALUES (${params.map((_, i) => "$" + (i + 1)).join(", ")})
     ON CONFLICT (slack_id) DO UPDATE SET ${cols.map((c) => `${c} = excluded.${c}`).join(", ")}, updated_at = excluded.updated_at`,
    params,
  );
}

/** Whether their current Slack photo is the pfp we set. */
function isWearing(row: PfpRow | null, currentKey: string | null): boolean {
  if (!row?.original || !row.applied_key || !currentKey) return false;
  // an apply Slack never confirmed: any photo other than the original may be the pfp we set
  if (row.applied_key === "unconfirmed") return currentKey !== row.original_key;
  return currentKey === row.applied_key;
}

// ---------------------------------------------------------------- Slack API

type SlackResponse = { ok: boolean; error?: string } & Record<string, unknown>;

async function slack(method: string, init: RequestInit & { token?: string }): Promise<SlackResponse> {
  const { token, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(`https://slack.com/api/${method}`, {
      ...rest,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(rest.headers ?? {}) },
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new PfpError("Slack isn't responding right now. Try again in a minute.");
  }
  return (await res.json().catch(() => ({ ok: false, error: `http_${res.status}` }))) as SlackResponse;
}

const revoke = (token: string) => slack("auth.revoke", { method: "POST", token }).catch(() => {});

/** Run Slack calls with their saved token. A token Slack rejects is dropped (they connect again). */
async function withToken<T>(slackId: string, row: PfpRow | null, fn: (call: (method: string, init?: RequestInit) => Promise<SlackResponse>) => Promise<T>): Promise<T> {
  const token = row?.token ? await decrypt(row.token) : null;
  if (!token) {
    if (row?.token) await upsert(slackId, { token: null, connected_at: null });
    throw new PfpError("Connect Slack first.", "not_connected");
  }
  return fn(async (method, init = {}) => {
    const body = await slack(method, { ...init, token });
    if (!body.ok && body.error && DEAD_TOKEN.has(body.error)) {
      await upsert(slackId, { token: null, connected_at: null });
      throw new PfpError("Your Slack connection expired. Connect again.", "not_connected");
    }
    if (!body.ok) {
      console.error(`slack ${method} failed`, body.error);
      throw new PfpError(`Slack returned an error (${body.error ?? "unknown"}). Try again in a minute.`);
    }
    return body;
  });
}

const photoUrl = (profile: unknown): string | null => {
  const p = (profile ?? {}) as Record<string, string | undefined>;
  return p.image_1024 ?? p.image_512 ?? p.image_original ?? null;
};

// ---------------------------------------------------------------- public

export async function isConnected(slackId: string): Promise<boolean> {
  const { rows: [row] } = await pool.query<{ token: string | null }>("SELECT token FROM pfps WHERE slack_id = $1", [slackId]);
  return !!row?.token;
}

/**
 * The photo to make a pfp from: their current Slack photo, or the saved original while they wear
 * our pfp. Read from Slack when connected (always current), otherwise through Cachet (may lag).
 */
export async function sourcePhoto(slackId: string): Promise<{ bytes: ArrayBuffer; type: string; wearing: boolean; connected: boolean }> {
  if (!SLACK_ID.test(slackId)) throw new PfpError("Your account has no Slack profile picture.");
  const row = await getRow(slackId);
  let url: string | null = null;
  let connected = !!row?.token;
  if (connected) {
    try {
      url = await withToken(slackId, row, async (call) => photoUrl((await call("users.profile.get", { method: "GET" })).profile));
    } catch (e) {
      if (!(e instanceof PfpError && e.code === "not_connected")) throw e;
      connected = false;
    }
  }
  if (!url) {
    try {
      const res = await fetch(`${CACHET_URL}/users/${encodeURIComponent(slackId)}/r`, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
      url = res.headers.get("location");
    } catch {
      // handled below
    }
  }
  if (!url) throw new PfpError("Couldn't find your Slack photo. Try again in a minute.");

  const wearing = isWearing(row, avatarKey(url));
  if (wearing) return { bytes: bytesOf(row!.original!), type: "image/jpeg", wearing, connected };
  return { ...(await fetchImage(url)), wearing, connected };
}

/** Set a finished pfp as their Slack photo, saving their current photo first so Revert can bring it back. */
export async function applyPfp(slackId: string, png: ArrayBuffer): Promise<void> {
  const row = await getRow(slackId);
  await withToken(slackId, row, async (call) => {
    const currentUrl = photoUrl((await call("users.profile.get", { method: "GET" })).profile);
    const currentKey = currentUrl ? avatarKey(currentUrl) : null;
    // Save the photo they have now, unless it's already our pfp (then the saved one is the real original).
    if (currentUrl && !isWearing(row, currentKey)) {
      const photo = await fetchImage(currentUrl);
      if (photo.bytes.byteLength <= MAX_ORIGINAL_BYTES) {
        await upsert(slackId, { original: photo.bytes, original_key: currentKey });
      } else {
        console.warn("pfp: original too large to keep", photo.bytes.byteLength);
      }
    }

    const form = new FormData();
    form.set("image", new Blob([png], { type: "image/png" }), "flagged.png");
    const set = await call("users.setPhoto", { method: "POST", body: form });
    let newUrl = photoUrl(set.profile);
    if (!newUrl) newUrl = photoUrl((await call("users.profile.get", { method: "GET" })).profile);
    const newKey = newUrl ? avatarKey(newUrl) : null;
    await upsert(slackId, {
      applied_key: newKey && newKey !== currentKey ? newKey : "unconfirmed",
      applied_at: now(),
    });
  });
}

/** Put the saved original back as their Slack photo. */
export async function revertPfp(slackId: string): Promise<void> {
  const row = await getRow(slackId);
  if (!row?.original) throw new PfpError("There's no earlier photo saved to switch back to.", "no_original");
  await withToken(slackId, row, async (call) => {
    // Only while they still wear our pfp: a photo they set themselves since is theirs to keep.
    const currentUrl = photoUrl((await call("users.profile.get", { method: "GET" })).profile);
    if (!isWearing(row, currentUrl ? avatarKey(currentUrl) : null)) {
      throw new PfpError("You've changed your Slack photo since, so there's nothing to switch back to.", "no_original");
    }
    const form = new FormData();
    form.set("image", new Blob([bytesOf(row.original!)], { type: "image/jpeg" }), "original.jpg");
    await call("users.setPhoto", { method: "POST", body: form });
  });
  // back to their own photo: nothing left to revert to
  await upsert(slackId, { original: null, original_key: null, applied_key: null, applied_at: null });
}

/** Revoke and forget their Slack token. The saved original stays so they can still revert later. */
export async function disconnect(slackId: string): Promise<void> {
  const row = await getRow(slackId);
  const token = row?.token ? await decrypt(row.token) : null;
  if (token) await revoke(token);
  if (row) await upsert(slackId, { token: null, connected_at: null });
}

// ---------------------------------------------------------------- connecting

export const slackRedirectUri = (origin: string) => `${origin}/slack/callback`;

export function slackAuthorizeUrl(origin: string, state: string): string {
  const u = new URL("https://slack.com/oauth/v2/authorize");
  u.searchParams.set("client_id", env.SLACK_CLIENT_ID!);
  // user scopes only: no bot scopes, so Slack asks for nothing else
  u.searchParams.set("user_scope", USER_SCOPES);
  u.searchParams.set("redirect_uri", slackRedirectUri(origin));
  u.searchParams.set("state", state);
  return u.toString();
}

export type ConnectResult = "connected" | "wrong_account" | "error";

/** Slack's sign-in came back: check it's the same person and keep their token. */
export async function finishConnect(slackId: string, origin: string, code: string): Promise<ConnectResult> {
  const auth = await slack("oauth.v2.access", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.SLACK_CLIENT_ID!,
      client_secret: env.SLACK_CLIENT_SECRET!,
      code,
      redirect_uri: slackRedirectUri(origin),
    }),
  });
  const user = auth.authed_user as { id?: string; access_token?: string } | undefined;
  if (!auth.ok || !user?.access_token) {
    console.error("slack oauth failed", auth.error);
    return "error";
  }
  if (user.id !== slackId) {
    await revoke(user.access_token);
    return "wrong_account";
  }
  // replacing an older token: revoke that one so only one is ever live
  const old = await getRow(slackId);
  const oldToken = old?.token ? await decrypt(old.token) : null;
  if (oldToken && oldToken !== user.access_token) await revoke(oldToken);
  await upsert(slackId, { token: await encrypt(user.access_token), connected_at: now() });
  return "connected";
}
