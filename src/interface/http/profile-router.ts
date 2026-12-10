import {
  assertPortfolioOwnerAccess,
  diagnoseLivePortfolio,
  readPortfolioDashboard,
} from "../../agents/user/portfolio-risk/index.ts";
import { verifyAccessClaims } from "../../foundation/auth/cloudflare-access.ts";
import { readUserProfile, updateUserDisplayName, updateUserWatchlist } from "../services/user/profile.ts";
import type { InterfaceReadEnv, SiteContext } from "../types.ts";

const root = "/api/profile/v1";
const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });

function matchesEtag(header: string | null, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  const normalizedTarget = etag.replace(/^W\//, "");
  return header
    .split(",")
    .map((candidate) => candidate.trim())
    .some((candidate) => candidate === etag || candidate.replace(/^W\//, "") === normalizedTarget);
}

export async function handleProfileRequest(
  request: Request,
  env: InterfaceReadEnv,
  ctx?: SiteContext,
): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  if (pathname === "/" && request.method === "GET") {
    return new Response(null, {
      status: 302,
      headers: { ...headers, location: "com.spontra.ios:/oauth/callback?error=login_interrupted" },
    });
  }
  const item = /^\/api\/profile\/v1\/watchlist\/([A-Z0-9.-]{1,12})$/.exec(pathname);
  const isPortfolioGet = pathname === `${root}/portfolio`;
  const isPortfolioDiagnose = pathname === `${root}/portfolio/diagnose`;
  if (pathname !== root && !item && !isPortfolioGet && !isPortfolioDiagnose) return json({ error: "Not found" }, 404);
  const method = request.method;
  if (isPortfolioGet) {
    if (method !== "GET") return json({ error: "Method not allowed" }, 405);
  } else if (isPortfolioDiagnose) {
    if (method !== "POST") return json({ error: "Method not allowed" }, 405);
  } else if (item ? method !== "PUT" && method !== "DELETE" : method !== "GET" && method !== "PATCH") {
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

  if (isPortfolioGet || isPortfolioDiagnose) {
    const access = assertPortfolioOwnerAccess(env, email);
    if (!access.allowed) return json({ error: access.reason }, 403);
    try {
      const forceRefresh = url.searchParams.get("refresh") === "1" || url.searchParams.get("refresh") === "true";
      if (isPortfolioGet) {
        const diagnosisId = url.searchParams.get("diagnosisId")?.trim() || undefined;
        const { dashboard, etag } = await readPortfolioDashboard(env, {
          diagnosisId,
          forceRefresh,
          waitUntil: ctx ? (promise) => ctx.waitUntil(promise) : undefined,
        });
        const portfolioHeaders: Record<string, string> = {
          ...headers,
          vary: "Authorization",
          etag,
          "x-portfolio-cache-source": dashboard.cache?.source ?? "live",
          "x-portfolio-refreshing": dashboard.cache?.refreshing ? "1" : "0",
          ...(dashboard.cache?.syncedAt ? { "x-portfolio-synced-at": dashboard.cache.syncedAt } : {}),
        };
        if (!forceRefresh && matchesEtag(request.headers.get("if-none-match"), etag)) {
          return new Response(null, { status: 304, headers: portfolioHeaders });
        }
        return Response.json(dashboard, { status: 200, headers: portfolioHeaders });
      }
      return json(await diagnoseLivePortfolio(env, { forceRefresh }));
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  }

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
