import { verifyAccessClaims } from "../../foundation/auth/cloudflare-access.ts";
import { readUserProfile, updateUserDisplayName, updateUserWatchlist } from "../services/user/profile.ts";
import type { InterfaceReadEnv } from "../types.ts";

const root = "/api/profile/v1";
const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });

export async function handleProfileRequest(request: Request, env: InterfaceReadEnv): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/" && request.method === "GET") {
    return new Response(null, {
      status: 302,
      headers: { ...headers, location: "com.spontra.ios:/oauth/callback?error=login_interrupted" },
    });
  }
  const item = /^\/api\/profile\/v1\/watchlist\/([A-Z0-9.-]{1,12})$/.exec(pathname);
  if (pathname !== root && !item) return json({ error: "Not found" }, 404);
  const method = request.method;
  if (item ? method !== "PUT" && method !== "DELETE" : method !== "GET" && method !== "PATCH") {
    return json({ error: "Method not allowed" }, 405);
  }

  const teamDomain = env.ACCESS_TEAM_DOMAIN?.trim();
  const aud = env.PROFILE_ACCESS_AUD?.trim();
  const db = env.DB;
  if (!teamDomain || !aud || !db) return json({ error: "Profile unavailable" }, 503);
  const assertion = await verifyAccessClaims(request, { teamDomain, aud }, fetch);
  if (assertion.status === "unavailable") return json({ error: "Profile unavailable" }, 503);
  if (assertion.status !== "ok") return json({ error: "Sign in required" }, 401);
  const { sub, email } = assertion.claims;
  if (typeof sub !== "string" || !sub || typeof email !== "string" || !email) {
    return json({ error: "An invited email account is required" }, 401);
  }

  const identity = { id: sub, email };

  if (item) {
    const result = await updateUserWatchlist(db, identity, item[1]!, method === "PUT" ? "add" : "remove");
    return result === "invalid_ticker" ? json({ error: "Invalid ticker" }, 400) : json(result);
  }

  if (method === "PATCH") {
    if (Number(request.headers.get("content-length") ?? 0) > 1024) return json({ error: "Invalid display name" }, 400);
    const raw = await request.text();
    if (raw.length > 1024) return json({ error: "Invalid display name" }, 400);
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return json({ error: "Invalid display name" }, 400); }
    const value = body && typeof body === "object" && "displayName" in body ? body.displayName : null;
    if (typeof value !== "string" || value.trim().length > 48) return json({ error: "Invalid display name" }, 400);
    return json(await updateUserDisplayName(db, identity, value));
  }

  return json(await readUserProfile(db, identity));
}
