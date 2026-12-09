import type { AstroGlobal } from "astro";
import { parseSetCookieHeader } from "better-auth/cookies";
import { env } from "cloudflare:workers";
import { getAuth } from "./auth";

export interface SessionUser {
  name: string;
  slackId: string;
}

/** Copies better-auth's Set-Cookie header onto the Astro response. */
export function applySetCookie(Astro: AstroGlobal, headers: Headers) {
  const setCookie = headers.get("set-cookie");
  if (!setCookie) return;
  for (const [name, attrs] of parseSetCookieHeader(setCookie)) {
    Astro.cookies.set(name, attrs.value, {
      domain: attrs.domain,
      expires: attrs.expires,
      httpOnly: attrs.httponly,
      maxAge: attrs["max-age"],
      path: attrs.path ?? "/",
      sameSite: attrs.samesite,
      secure: attrs.secure,
    });
  }
}

export async function getUser(
  Astro: Pick<AstroGlobal, "request">,
): Promise<SessionUser | null> {
  const session = await getAuth().api.getSession({
    headers: Astro.request.headers,
  });
  if (!session) return null;
  return { name: session.user.name, slackId: session.user.slack_id };
}

/** Starts the Hack Club sign-in and comes back to the current page. */
export async function signInRedirect(Astro: AstroGlobal): Promise<Response> {
  const { headers, response } = await getAuth().api.signInWithOAuth2({
    body: {
      providerId: "hca",
      callbackURL: Astro.request.url,
    },
    headers: Astro.request.headers,
    returnHeaders: true,
  });
  applySetCookie(Astro, headers);
  return Astro.redirect(response.url);
}

/** The signed-in user, or a redirect to sign in. */
export async function requireUser(
  Astro: AstroGlobal,
): Promise<SessionUser | Response> {
  return (await getUser(Astro)) ?? (await signInRedirect(Astro));
}

export function adminSlackIds(): Set<string> {
  return new Set(
    (env.ADMIN_SLACK_IDS ?? "")
      .split(/[\s,]+/)
      .map((id) => id.trim())
      .filter(Boolean),
  );
}

export function isAdmin(user: SessionUser | null): boolean {
  return !!user && adminSlackIds().has(user.slackId);
}

/**
 * The signed-in admin, a redirect to sign in, or a 404 for anyone who isn't
 * on the ADMIN_SLACK_IDS list (so the dashboard's existence isn't advertised).
 */
export async function requireAdmin(
  Astro: AstroGlobal,
): Promise<SessionUser | Response> {
  const user = await requireUser(Astro);
  if (user instanceof Response) return user;
  if (!isAdmin(user)) return new Response("Not found", { status: 404 });
  return user;
}
