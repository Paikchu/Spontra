import { sha256 } from "../../lib/sha256.ts";
import {
  isEmailAllowedForAdmin,
  isEmailAllowedForUser,
  normalizeEmail,
  type AuthEnv,
} from "./config.ts";
import type { GoogleVerifiedClaims } from "./google.ts";
import { randomToken, verifyAccessToken } from "./jwt.ts";

export const SESSION_COOKIE_NAME = "spontra_session";
export const OAUTH_BIND_COOKIE_NAME = "spontra_oauth_bind";
export const SESSION_TTL_SECONDS = 30 * 24 * 3600;
export const OAUTH_BIND_TTL_SECONDS = 10 * 60;

export type AuthenticatedUser = {
  id: string;
  email: string;
  sessionId: string;
  via: "bearer" | "cookie";
};

export type IdentityCheckResult =
  | { status: "ok"; user: AuthenticatedUser }
  | { status: "unauthorized" | "unconfigured" };

export type AuthCheckResult =
  | { status: "ok"; user: AuthenticatedUser }
  | { status: "unauthorized" | "forbidden" | "unconfigured" };

export type ResolvedGoogleUserResult =
  | { status: "ok"; user: { id: string; email: string; displayName: string } }
  | { status: "ambiguous_legacy_account" };

export function parseCookies(request: Request): Record<string, string> {
  const header = request.headers.get("cookie");
  if (!header) return {};
  const cookies: Record<string, string> = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawValue = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawValue);
    } catch {
      cookies[key] = rawValue;
    }
  }
  return cookies;
}

export function serializeSessionCookie(
  token: string,
  secure: boolean,
  maxAgeSeconds = SESSION_TTL_SECONDS,
): string {
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (secure) attrs.push("Secure");
  return attrs.join("; ");
}

export function serializeOAuthBindCookie(token: string, secure: boolean): string {
  const attrs = [
    `${OAUTH_BIND_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/api/auth/google",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${OAUTH_BIND_TTL_SECONDS}`,
  ];
  if (secure) attrs.push("Secure");
  return attrs.join("; ");
}

export function serializeClearCookie(name: string, path: string, secure: boolean): string {
  const attrs = [`${name}=`, `Path=${path}`, "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (secure) attrs.push("Secure");
  return attrs.join("; ");
}

export async function resolveOrCreateGoogleUser(
  db: D1Database,
  google: GoogleVerifiedClaims,
  nowIso = new Date().toISOString(),
): Promise<ResolvedGoogleUserResult> {
  const normalizedEmail = normalizeEmail(google.email);
  const existingIdentity = await db
    .prepare(
      "SELECT user_id FROM auth_identities WHERE provider = 'google' AND provider_subject = ?",
    )
    .bind(google.sub)
    .first<{ user_id: string }>();

  if (existingIdentity?.user_id) {
    await db.batch([
      db
        .prepare(
          `UPDATE auth_identities
           SET email = ?, email_verified = 1, display_name = ?, avatar_url = ?, updated_at = ?, last_login_at = ?
           WHERE provider = 'google' AND provider_subject = ?`,
        )
        .bind(normalizedEmail, google.displayName, google.avatarUrl, nowIso, nowIso, google.sub),
      db
        .prepare(
          `UPDATE app_profiles SET email = ? WHERE id = ? AND lower(trim(email)) <> ?`,
        )
        .bind(normalizedEmail, existingIdentity.user_id, normalizedEmail),
    ]);
    const profile = await db
      .prepare("SELECT display_name FROM app_profiles WHERE id = ?")
      .bind(existingIdentity.user_id)
      .first<{ display_name?: string }>();
    return {
      status: "ok",
      user: {
        id: existingIdentity.user_id,
        email: normalizedEmail,
        displayName: typeof profile?.display_name === "string" ? profile.display_name : "",
      },
    };
  }

  const candidateIds = new Set<string>();
  let existingDisplayName = "";

  const legacyProfiles = await db
    .prepare("SELECT id, display_name FROM app_profiles WHERE lower(trim(email)) = ? LIMIT 2")
    .bind(normalizedEmail)
    .all<{ id: string; display_name?: string }>();
  for (const row of legacyProfiles.results ?? []) {
    if (row.id?.trim()) {
      candidateIds.add(row.id.trim());
      if (!existingDisplayName && typeof row.display_name === "string" && row.display_name.trim()) {
        existingDisplayName = row.display_name.trim();
      }
    }
  }

  const legacySubscribers = await db
    .prepare("SELECT user_sub, display_name FROM user_agent_subscribers WHERE lower(trim(email)) = ? LIMIT 2")
    .bind(normalizedEmail)
    .all<{ user_sub: string; display_name?: string }>()
    .catch(() => ({ results: [] as Array<{ user_sub: string; display_name?: string }> }));
  for (const row of legacySubscribers.results ?? []) {
    if (row.user_sub?.trim()) {
      candidateIds.add(row.user_sub.trim());
      if (!existingDisplayName && typeof row.display_name === "string" && row.display_name.trim()) {
        existingDisplayName = row.display_name.trim();
      }
    }
  }

  if (candidateIds.size > 1) {
    return { status: "ambiguous_legacy_account" };
  }

  const userId = candidateIds.size === 1 ? [...candidateIds][0]! : crypto.randomUUID();
  const displayName = (existingDisplayName || google.displayName).trim().slice(0, 48);

  await db.batch([
    db
      .prepare(
        `INSERT INTO app_profiles (id, email, display_name, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           email = excluded.email,
           display_name = CASE WHEN app_profiles.display_name = '' THEN excluded.display_name ELSE app_profiles.display_name END`,
      )
      .bind(userId, normalizedEmail, displayName, nowIso),
    db
      .prepare(
        `INSERT INTO auth_identities (
           provider, provider_subject, user_id, email, email_verified,
           display_name, avatar_url, created_at, updated_at, last_login_at
         ) VALUES ('google', ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
      )
      .bind(
        google.sub,
        userId,
        normalizedEmail,
        google.displayName,
        google.avatarUrl,
        nowIso,
        nowIso,
        nowIso,
      ),
  ]);

  return {
    status: "ok",
    user: { id: userId, email: normalizedEmail, displayName },
  };
}

export async function createSession(
  db: D1Database,
  input: {
    userId: string;
    email: string;
    clientType: "ios" | "web";
    nowIso?: string;
  },
): Promise<{ sessionId: string; refreshToken: string; expiresAt: string }> {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const sessionId = `ses_${randomToken(18)}`;
  const refreshToken = randomToken(32);
  const refreshTokenHash = await sha256(refreshToken);
  const expiresAt = new Date(Date.parse(nowIso) + SESSION_TTL_SECONDS * 1000).toISOString();
  await db
    .prepare(
      `INSERT INTO auth_sessions (
         session_id, user_id, email, client_type, refresh_token_hash,
         created_at, last_used_at, expires_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(sessionId, input.userId, normalizeEmail(input.email), input.clientType, refreshTokenHash, nowIso, nowIso, expiresAt)
    .run();
  return { sessionId, refreshToken, expiresAt };
}

type SessionRow = {
  session_id: string;
  user_id: string;
  email: string;
  client_type: "ios" | "web";
  expires_at: string;
  revoked_at: string | null;
};

export async function rotateIosRefreshSession(
  db: D1Database,
  refreshToken: string,
  nowIso = new Date().toISOString(),
): Promise<{ sessionId: string; userId: string; email: string; refreshToken: string; expiresAt: string } | null> {
  if (!refreshToken.trim()) return null;
  const oldHash = await sha256(refreshToken);
  const row = await db
    .prepare(
      `SELECT session_id, user_id, email, client_type, expires_at, revoked_at
       FROM auth_sessions WHERE refresh_token_hash = ?`,
    )
    .bind(oldHash)
    .first<SessionRow>();
  if (!row || row.client_type !== "ios" || row.revoked_at !== null || row.expires_at <= nowIso) {
    return null;
  }
  const nextRefreshToken = randomToken(32);
  const nextHash = await sha256(nextRefreshToken);
  const nextExpiresAt = new Date(Date.parse(nowIso) + SESSION_TTL_SECONDS * 1000).toISOString();
  const updated = await db
    .prepare(
      `UPDATE auth_sessions
       SET refresh_token_hash = ?, last_used_at = ?, expires_at = ?
       WHERE session_id = ? AND refresh_token_hash = ? AND revoked_at IS NULL AND expires_at > ?`,
    )
    .bind(nextHash, nowIso, nextExpiresAt, row.session_id, oldHash, nowIso)
    .run();
  if (Number(updated.meta?.changes ?? 0) !== 1) return null;
  return {
    sessionId: row.session_id,
    userId: row.user_id,
    email: normalizeEmail(row.email),
    refreshToken: nextRefreshToken,
    expiresAt: nextExpiresAt,
  };
}

export async function revokeSessionByToken(
  db: D1Database,
  token: string,
  nowIso = new Date().toISOString(),
): Promise<void> {
  if (!token.trim()) return;
  const tokenHash = await sha256(token);
  await db
    .prepare("UPDATE auth_sessions SET revoked_at = ? WHERE refresh_token_hash = ? AND revoked_at IS NULL")
    .bind(nowIso, tokenHash)
    .run();
}

export async function readSessionIdentity(
  request: Request,
  env: AuthEnv,
  nowMs = Date.now(),
): Promise<IdentityCheckResult> {
  const secret = env.AUTH_SESSION_SECRET?.trim();
  if (!secret) return { status: "unconfigured" };

  const authorization = request.headers.get("authorization");
  if (authorization !== null) {
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
    if (!match?.[1]) return { status: "unauthorized" };
    const claims = await verifyAccessToken(match[1], secret, nowMs);
    if (!claims) return { status: "unauthorized" };
    if (!env.DB) return { status: "unconfigured" };
    const row = await env.DB
      .prepare(
        `SELECT session_id, user_id, email, client_type, expires_at, revoked_at
         FROM auth_sessions WHERE session_id = ?`,
      )
      .bind(claims.sid)
      .first<SessionRow>();
    if (
      !row ||
      row.client_type !== "ios" ||
      row.user_id !== claims.sub ||
      row.revoked_at !== null ||
      Date.parse(row.expires_at) <= nowMs
    ) {
      return { status: "unauthorized" };
    }
    return {
      status: "ok",
      user: {
        id: row.user_id,
        email: normalizeEmail(row.email),
        sessionId: row.session_id,
        via: "bearer",
      },
    };
  }

  const cookieToken = parseCookies(request)[SESSION_COOKIE_NAME];
  if (!cookieToken) return { status: "unauthorized" };
  if (!env.DB) return { status: "unconfigured" };

  const tokenHash = await sha256(cookieToken);
  const row = await env.DB
    .prepare(
      `SELECT session_id, user_id, email, client_type, expires_at, revoked_at
       FROM auth_sessions WHERE refresh_token_hash = ?`,
    )
    .bind(tokenHash)
    .first<SessionRow>();
  if (!row || row.client_type !== "web" || row.revoked_at !== null || Date.parse(row.expires_at) <= nowMs) {
    return { status: "unauthorized" };
  }
  return {
    status: "ok",
    user: {
      id: row.user_id,
      email: normalizeEmail(row.email),
      sessionId: row.session_id,
      via: "cookie",
    },
  };
}

export async function authenticateRequest(
  request: Request,
  env: AuthEnv,
  options: { scope: "user" | "admin"; nowMs?: number },
): Promise<AuthCheckResult> {
  const identity = await readSessionIdentity(request, env, options.nowMs);
  if (identity.status !== "ok") return identity;
  const allowed =
    options.scope === "admin"
      ? isEmailAllowedForAdmin(env, identity.user.email)
      : isEmailAllowedForUser(env, identity.user.email);
  if (!allowed) return { status: "forbidden" };
  return identity;
}

export async function pruneExpiredAuthRows(
  db: D1Database,
  nowIso = new Date().toISOString(),
): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM auth_oauth_states WHERE expires_at <= ?").bind(nowIso),
    db.prepare("DELETE FROM auth_exchange_codes WHERE expires_at <= ?").bind(nowIso),
    db.prepare("DELETE FROM auth_sessions WHERE expires_at <= ?").bind(nowIso),
  ]);
}
