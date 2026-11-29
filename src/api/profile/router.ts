import { verifyAccessClaims } from "../admin/access.ts";
import { normalizeTicker } from "../../domains/financials/runtime/policy.ts";
import type { AnalysisEnv } from "../../operations.ts";

const root = "/api/profile/v1";
const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });
type Identity = { id: string; email: string };

async function readProfile(db: D1Database, identity: Identity) {
  const [profile, watchlist] = await db.batch<{ displayName?: string; ticker?: string }>([
    db.prepare("SELECT display_name AS displayName FROM app_profiles WHERE id = ?").bind(identity.id),
    db.prepare("SELECT ticker FROM app_profile_watchlist WHERE profile_id = ? ORDER BY added_at DESC, ticker").bind(identity.id),
  ]);
  const record = profile?.results[0];
  return json({
    email: identity.email,
    displayName: typeof record?.displayName === "string" ? record.displayName : "",
    watchlist: watchlist?.results.flatMap(row => row.ticker ? [row.ticker] : []) ?? [],
  });
}

export async function handleProfileRequest(request: Request, env: AnalysisEnv): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/" && request.method === "GET") {
    // Access can return to the application origin when it can no longer complete the OAuth request.
    // This fixed callback only ends the failed browser session. It carries no authorization code or state.
    return new Response(null, { status: 302, headers: {
      ...headers, location: "com.spontra.ios:/oauth/callback?error=login_interrupted",
    } });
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
  const now = new Date().toISOString();
  const ensureProfile = db.prepare(`INSERT INTO app_profiles (id, email, created_at) VALUES (?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET email = excluded.email WHERE app_profiles.email <> excluded.email`)
    .bind(identity.id, identity.email, now);

  if (item) {
    const ticker = normalizeTicker(item[1]);
    if (!ticker) return json({ error: "Invalid ticker" }, 400);
    const update = method === "PUT"
      ? db.prepare(`INSERT INTO app_profile_watchlist (profile_id, ticker, added_at)
          VALUES (?, ?, ?) ON CONFLICT (profile_id, ticker) DO NOTHING`).bind(identity.id, ticker, now)
      : db.prepare("DELETE FROM app_profile_watchlist WHERE profile_id = ? AND ticker = ?").bind(identity.id, ticker);
    await db.batch([ensureProfile, update]);
  } else if (method === "PATCH") {
    if (Number(request.headers.get("content-length") ?? 0) > 1024) return json({ error: "Invalid display name" }, 400);
    const raw = await request.text();
    if (raw.length > 1024) return json({ error: "Invalid display name" }, 400);
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return json({ error: "Invalid display name" }, 400); }
    const value = body && typeof body === "object" && "displayName" in body ? body.displayName : null;
    if (typeof value !== "string" || value.trim().length > 48) return json({ error: "Invalid display name" }, 400);
    await db.batch([
      ensureProfile,
      db.prepare("UPDATE app_profiles SET display_name = ? WHERE id = ?").bind(value.trim(), identity.id),
    ]);
  } else {
    // A successful login can read an empty profile before making its first write.
    return readProfile(db, identity);
  }
  return readProfile(db, identity);
}
