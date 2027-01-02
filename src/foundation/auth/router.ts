import { PROFILE_HOST } from "../../lib/site.ts";
import { sha256 } from "../../lib/sha256.ts";
import {
  configuredAuthProviders,
  isAllowedReturnOrigin,
  isAuthRuntimeConfigured,
  isEmailAllowedForAdmin,
  isEmailAllowedForUser,
  isEmailPortfolioOwner,
  isGoogleOAuthConfigured,
  isSecureRequest,
  resolveGoogleRedirectUri,
  sanitizeReturnTo,
  type AuthEnv,
} from "./config.ts";
import { buildGoogleAuthorizationUrl, exchangeGoogleCode, verifyGoogleIdToken } from "./google.ts";
import { constantTimeEqual, randomToken, signAccessToken, verifyPkceS256 } from "./jwt.ts";
import {
  OAUTH_BIND_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  createSession,
  parseCookies,
  pruneExpiredAuthRows,
  readSessionIdentity,
  resolveOrCreateGoogleUser,
  revokeSessionByToken,
  rotateIosRefreshSession,
  serializeClearCookie,
  serializeOAuthBindCookie,
  serializeSessionCookie,
} from "./session.ts";

const AUTH_HEADERS: Record<string, string> = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
};

const OAUTH_STATE_TTL_MS = 10 * 60_000;
const EXCHANGE_CODE_TTL_MS = 2 * 60_000;
const MAX_TOKEN_BODY_BYTES = 4096;
const MAX_LOGOUT_BODY_BYTES = 2048;
const IOS_CALLBACK_URL = "com.spontra.ios:/oauth/callback";
const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;

export type AuthRouteContext = { waitUntil(promise: Promise<unknown>): void };
export type AuthRouteDeps = {
  fetcher?: typeof fetch;
  now?: () => number;
  googleCertsUrl?: string;
};

type OAuthStateRow = {
  state_hash: string;
  client_type: "ios" | "web";
  origin: string;
  return_to: string;
  code_challenge: string | null;
  nonce: string;
  expires_at: string;
  consumed_at: string | null;
};

type ExchangeCodeRow = {
  code_hash: string;
  user_id: string;
  email: string;
  client_type: "ios" | "web";
  code_challenge: string | null;
  redirect_uri: string;
  expires_at: string;
  consumed_at: string | null;
};

function jsonResponse(body: unknown, status = 200, extraHeaders?: Headers): Response {
  const headers = new Headers(AUTH_HEADERS);
  headers.set("content-type", "application/json; charset=utf-8");
  extraHeaders?.forEach((value, key) => headers.append(key, value));
  return new Response(JSON.stringify(body), { status, headers });
}

function redirectResponse(location: string, cookies: string[] = []): Response {
  const headers = new Headers(AUTH_HEADERS);
  headers.set("location", location);
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}

function withAuthError(origin: string, returnTo: string, errorCode: string): string {
  const target = new URL(sanitizeReturnTo(returnTo, "/"), origin);
  target.searchParams.set("authError", errorCode);
  return target.toString();
}

function iosCallbackUrl(params: Record<string, string>): string {
  const query = new URLSearchParams(params);
  return `${IOS_CALLBACK_URL}?${query.toString()}`;
}

function defaultWebReturnTo(hostname: string): string {
  return hostname === PROFILE_HOST ? "/portfolio-news" : "/admin";
}

function requiresAdminForWebOrigin(origin: string): boolean {
  try {
    return new URL(origin).hostname !== PROFILE_HOST;
  } catch {
    return true;
  }
}

async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes) return null;
  const buffer = await request.arrayBuffer();
  if (buffer.byteLength > maxBytes) return null;
  return new TextDecoder().decode(buffer);
}

async function isRateLimited(request: Request, env: AuthEnv, bucket: string): Promise<boolean> {
  if (!env.PUBLIC_READ_LIMIT) return false;
  const ip = request.headers.get("cf-connecting-ip") ?? "anonymous";
  const result = await env.PUBLIC_READ_LIMIT.limit({ key: `auth:${bucket}:${ip}` });
  return !result.success;
}

export async function handleAuthRequest(
  request: Request,
  env: AuthEnv,
  ctx?: AuthRouteContext,
  deps: AuthRouteDeps = {},
): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  const nowMs = (deps.now ?? Date.now)();
  const nowIso = new Date(nowMs).toISOString();

  if (pathname === "/api/auth/session") {
    if (request.method !== "GET") return jsonResponse({ error: "Method not allowed" }, 405);
    return handleSession(request, env, nowMs);
  }
  if (pathname === "/api/auth/google/start") {
    if (request.method !== "GET") return jsonResponse({ error: "Method not allowed" }, 405);
    return handleGoogleStart(request, url, env, nowMs, nowIso);
  }
  if (pathname === "/api/auth/google/callback") {
    if (request.method !== "GET") return jsonResponse({ error: "Method not allowed" }, 405);
    return handleGoogleCallback(request, url, env, ctx, deps, nowMs, nowIso);
  }
  if (pathname === "/api/auth/google/complete") {
    if (request.method !== "GET") return jsonResponse({ error: "Method not allowed" }, 405);
    return handleGoogleComplete(request, url, env, nowMs, nowIso);
  }
  if (pathname === "/api/auth/token") {
    if (request.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
    return handleToken(request, env, nowMs, nowIso);
  }
  if (pathname === "/api/auth/logout") {
    if (request.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
    return handleLogout(request, url, env, nowIso);
  }
  return jsonResponse({ error: "Not found" }, 404);
}

async function handleSession(request: Request, env: AuthEnv, nowMs: number): Promise<Response> {
  const configured = isAuthRuntimeConfigured(env);
  const googleConfigured = isGoogleOAuthConfigured(env);
  const providers = configuredAuthProviders(env);
  const identity = await readSessionIdentity(request, env, nowMs);
  if (identity.status !== "ok") {
    const status = request.headers.get("authorization") !== null && identity.status === "unauthorized" ? 401 : 200;
    return jsonResponse(
      {
        configured,
        googleConfigured,
        providers,
        authenticated: false,
        user: null,
      },
      status,
    );
  }
  let displayName = "";
  if (env.DB) {
    const profile = await env.DB
      .prepare("SELECT display_name FROM app_profiles WHERE id = ?")
      .bind(identity.user.id)
      .first<{ display_name?: string }>()
      .catch(() => null);
    if (typeof profile?.display_name === "string") displayName = profile.display_name;
  }
  return jsonResponse({
    configured,
    googleConfigured,
    providers,
    authenticated: true,
    user: {
      id: identity.user.id,
      email: identity.user.email,
      displayName,
      isAllowedUser: isEmailAllowedForUser(env, identity.user.email),
      isAdmin: isEmailAllowedForAdmin(env, identity.user.email),
      isPortfolioOwner: isEmailPortfolioOwner(env, identity.user.email),
    },
  });
}

async function handleGoogleStart(
  request: Request,
  url: URL,
  env: AuthEnv,
  nowMs: number,
  nowIso: string,
): Promise<Response> {
  if (await isRateLimited(request, env, "start")) {
    return jsonResponse({ error: "请求过于频繁，请稍后重试。" }, 429);
  }

  const client = url.searchParams.get("client");
  if (client !== "ios" && client !== "web") {
    return jsonResponse({ error: "Invalid client" }, 400);
  }

  const clientId = env.GOOGLE_CLIENT_ID?.trim() ?? "";
  if (!isGoogleOAuthConfigured(env) || !env.DB || !clientId) {
    if (client === "ios") {
      const state = url.searchParams.get("state") ?? "";
      return redirectResponse(
        iosCallbackUrl({
          error: "auth_unavailable",
          ...(state ? { state } : {}),
        }),
      );
    }
    const returnTo = sanitizeReturnTo(url.searchParams.get("returnTo"), defaultWebReturnTo(url.hostname));
    if ((request.headers.get("accept") ?? "").includes("text/html")) {
      return redirectResponse(withAuthError(url.origin, returnTo, "auth_unavailable"));
    }
    return jsonResponse({ error: "Google 登录尚未配置。" }, 503);
  }

  const oauthState = randomToken(32);
  const stateHash = await sha256(oauthState);
  const nonce = randomToken(16);
  const expiresAt = new Date(nowMs + OAUTH_STATE_TTL_MS).toISOString();
  const redirectUri = resolveGoogleRedirectUri(url, env);

  if (client === "ios") {
    const clientState = (url.searchParams.get("state") ?? "").trim();
    const codeChallenge = (url.searchParams.get("code_challenge") ?? "").trim();
    const method = url.searchParams.get("code_challenge_method");
    if (!clientState || clientState.length > 256 || !PKCE_CHALLENGE_RE.test(codeChallenge) || method !== "S256") {
      return jsonResponse({ error: "Invalid PKCE parameters" }, 400);
    }
    await env.DB
      .prepare(
        `INSERT INTO auth_oauth_states (
           state_hash, client_type, origin, return_to, code_challenge, nonce, created_at, expires_at
         ) VALUES (?, 'ios', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(stateHash, clientState, IOS_CALLBACK_URL, codeChallenge, nonce, nowIso, expiresAt)
      .run();
    return redirectResponse(
      buildGoogleAuthorizationUrl({ clientId, redirectUri, state: oauthState, nonce }),
    );
  }

  if (!isAllowedReturnOrigin(url.origin, url, env)) {
    return jsonResponse({ error: "Origin not allowed" }, 403);
  }
  const returnTo = sanitizeReturnTo(url.searchParams.get("returnTo"), defaultWebReturnTo(url.hostname));
  const bindToken = randomToken(32);
  const bindHash = await sha256(bindToken);
  await env.DB
    .prepare(
      `INSERT INTO auth_oauth_states (
         state_hash, client_type, origin, return_to, code_challenge, nonce, created_at, expires_at
       ) VALUES (?, 'web', ?, ?, ?, ?, ?, ?)`,
    )
    .bind(stateHash, url.origin, returnTo, bindHash, nonce, nowIso, expiresAt)
    .run();

  return redirectResponse(
    buildGoogleAuthorizationUrl({ clientId, redirectUri, state: oauthState, nonce }),
    [serializeOAuthBindCookie(bindToken, isSecureRequest(url))],
  );
}

async function handleGoogleCallback(
  request: Request,
  url: URL,
  env: AuthEnv,
  ctx: AuthRouteContext | undefined,
  deps: AuthRouteDeps,
  nowMs: number,
  nowIso: string,
): Promise<Response> {
  const clientId = env.GOOGLE_CLIENT_ID?.trim() ?? "";
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim() ?? "";
  if (!isGoogleOAuthConfigured(env) || !env.DB || !clientId || !clientSecret) {
    return jsonResponse({ error: "Google 登录尚未配置。" }, 503);
  }

  const rawState = url.searchParams.get("state") ?? "";
  if (!rawState) return jsonResponse({ error: "Missing OAuth state" }, 400);
  const stateHash = await sha256(rawState);

  const stateRow = await env.DB
    .prepare(
      `SELECT state_hash, client_type, origin, return_to, code_challenge, nonce, expires_at, consumed_at
       FROM auth_oauth_states WHERE state_hash = ?`,
    )
    .bind(stateHash)
    .first<OAuthStateRow>();
  if (!stateRow || stateRow.consumed_at !== null || stateRow.expires_at <= nowIso) {
    return jsonResponse({ error: "登录请求已失效，请重新发起登录。" }, 400);
  }

  const consumed = await env.DB
    .prepare(
      `UPDATE auth_oauth_states
       SET consumed_at = ?
       WHERE state_hash = ? AND consumed_at IS NULL AND expires_at > ?`,
    )
    .bind(nowIso, stateHash, nowIso)
    .run();
  if (Number(consumed.meta?.changes ?? 0) !== 1) {
    return jsonResponse({ error: "登录请求已失效，请重新发起登录。" }, 400);
  }

  const secure = isSecureRequest(url);
  const isSameOriginWeb = stateRow.client_type === "web" && stateRow.origin === url.origin;
  const clearBind = isSameOriginWeb ? [serializeClearCookie(OAUTH_BIND_COOKIE_NAME, "/api/auth/google", secure)] : [];

  const fail = (errorCode: string): Response => {
    if (stateRow.client_type === "ios") {
      return redirectResponse(iosCallbackUrl({ error: errorCode, state: stateRow.origin }));
    }
    if (!isAllowedReturnOrigin(stateRow.origin, url, env)) {
      return jsonResponse({ error: "登录请求来源无效。" }, 400);
    }
    return redirectResponse(withAuthError(stateRow.origin, stateRow.return_to, errorCode), clearBind);
  };

  if (stateRow.client_type === "web" && !isAllowedReturnOrigin(stateRow.origin, url, env)) {
    return jsonResponse({ error: "登录请求来源无效。" }, 400);
  }

  const googleError = url.searchParams.get("error");
  if (googleError) {
    return fail(googleError === "access_denied" ? "cancelled" : "auth_unavailable");
  }

  if (isSameOriginWeb) {
    const bindToken = parseCookies(request)[OAUTH_BIND_COOKIE_NAME] ?? "";
    if (!bindToken || !stateRow.code_challenge) return fail("invalid_state");
    const bindHash = await sha256(bindToken);
    if (!constantTimeEqual(bindHash, stateRow.code_challenge)) return fail("invalid_state");
  }

  const code = url.searchParams.get("code") ?? "";
  if (!code) return fail("auth_unavailable");

  let claims;
  try {
    const redirectUri = resolveGoogleRedirectUri(url, env);
    const { idToken } = await exchangeGoogleCode({
      code,
      clientId,
      clientSecret,
      redirectUri,
      fetcher: deps.fetcher,
    });
    claims = await verifyGoogleIdToken({
      idToken,
      clientId,
      expectedNonce: stateRow.nonce,
      fetcher: deps.fetcher,
      nowMs,
      certsUrl: deps.googleCertsUrl,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "google-auth-verify-failed",
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    return fail("auth_unavailable");
  }

  if (!isEmailAllowedForUser(env, claims.email)) {
    return fail("account_not_allowed");
  }
  if (stateRow.client_type === "web" && requiresAdminForWebOrigin(stateRow.origin) && !isEmailAllowedForAdmin(env, claims.email)) {
    return fail("account_not_allowed");
  }

  const resolved = await resolveOrCreateGoogleUser(env.DB, claims, nowIso);
  if (resolved.status !== "ok") {
    console.error(JSON.stringify({ event: "google-auth-account-conflict" }));
    return fail("account_conflict");
  }

  const prunePromise = pruneExpiredAuthRows(env.DB, nowIso).catch(() => undefined);
  if (ctx) ctx.waitUntil(prunePromise);
  else await prunePromise;

  if (stateRow.client_type === "ios") {
    const exchangeCode = randomToken(32);
    const codeHash = await sha256(exchangeCode);
    const expiresAt = new Date(nowMs + EXCHANGE_CODE_TTL_MS).toISOString();
    await env.DB
      .prepare(
        `INSERT INTO auth_exchange_codes (
           code_hash, user_id, email, client_type, code_challenge, redirect_uri, created_at, expires_at
         ) VALUES (?, ?, ?, 'ios', ?, ?, ?, ?)`,
      )
      .bind(codeHash, resolved.user.id, resolved.user.email, stateRow.code_challenge, IOS_CALLBACK_URL, nowIso, expiresAt)
      .run();
    return redirectResponse(iosCallbackUrl({ code: exchangeCode, state: stateRow.origin }));
  }

  if (isSameOriginWeb) {
    const session = await createSession(env.DB, {
      userId: resolved.user.id,
      email: resolved.user.email,
      clientType: "web",
      nowIso,
    });
    const destination = new URL(sanitizeReturnTo(stateRow.return_to, defaultWebReturnTo(url.hostname)), stateRow.origin);
    return redirectResponse(destination.toString(), [
      serializeSessionCookie(session.refreshToken, secure),
      ...clearBind,
    ]);
  }

  const exchangeCode = randomToken(32);
  const codeHash = await sha256(exchangeCode);
  const expiresAt = new Date(nowMs + EXCHANGE_CODE_TTL_MS).toISOString();
  await env.DB
    .prepare(
      `INSERT INTO auth_exchange_codes (
         code_hash, user_id, email, client_type, code_challenge, redirect_uri, created_at, expires_at
       ) VALUES (?, ?, ?, 'web', ?, ?, ?, ?)`,
    )
    .bind(codeHash, resolved.user.id, resolved.user.email, stateRow.code_challenge, stateRow.return_to, nowIso, expiresAt)
    .run();
  const completeUrl = new URL("/api/auth/google/complete", stateRow.origin);
  completeUrl.searchParams.set("code", exchangeCode);
  return redirectResponse(completeUrl.toString());
}

async function handleGoogleComplete(
  request: Request,
  url: URL,
  env: AuthEnv,
  _nowMs: number,
  nowIso: string,
): Promise<Response> {
  const secure = isSecureRequest(url);
  const fallbackReturnTo = defaultWebReturnTo(url.hostname);
  const clearBind = [serializeClearCookie(OAUTH_BIND_COOKIE_NAME, "/api/auth/google", secure)];

  if (!env.DB || !isAuthRuntimeConfigured(env)) {
    return redirectResponse(withAuthError(url.origin, fallbackReturnTo, "auth_unavailable"), clearBind);
  }
  const code = url.searchParams.get("code") ?? "";
  const bindToken = parseCookies(request)[OAUTH_BIND_COOKIE_NAME] ?? "";
  if (!code || !bindToken) {
    return redirectResponse(withAuthError(url.origin, fallbackReturnTo, "invalid_state"), clearBind);
  }

  const codeHash = await sha256(code);
  const row = await env.DB
    .prepare(
      `SELECT code_hash, user_id, email, client_type, code_challenge, redirect_uri, expires_at, consumed_at
       FROM auth_exchange_codes WHERE code_hash = ?`,
    )
    .bind(codeHash)
    .first<ExchangeCodeRow>();
  if (!row || row.client_type !== "web" || row.consumed_at !== null || row.expires_at <= nowIso || !row.code_challenge) {
    return redirectResponse(withAuthError(url.origin, fallbackReturnTo, "invalid_state"), clearBind);
  }

  const bindHash = await sha256(bindToken);
  if (!constantTimeEqual(bindHash, row.code_challenge)) {
    return redirectResponse(withAuthError(url.origin, fallbackReturnTo, "invalid_state"), clearBind);
  }

  const consumed = await env.DB
    .prepare(
      `UPDATE auth_exchange_codes
       SET consumed_at = ?
       WHERE code_hash = ? AND consumed_at IS NULL AND expires_at > ?`,
    )
    .bind(nowIso, codeHash, nowIso)
    .run();
  if (Number(consumed.meta?.changes ?? 0) !== 1) {
    return redirectResponse(withAuthError(url.origin, fallbackReturnTo, "invalid_state"), clearBind);
  }

  const returnTo = sanitizeReturnTo(row.redirect_uri, fallbackReturnTo);
  if (!isEmailAllowedForUser(env, row.email)) {
    return redirectResponse(withAuthError(url.origin, returnTo, "account_not_allowed"), clearBind);
  }
  if (requiresAdminForWebOrigin(url.origin) && !isEmailAllowedForAdmin(env, row.email)) {
    return redirectResponse(withAuthError(url.origin, returnTo, "account_not_allowed"), clearBind);
  }

  const session = await createSession(env.DB, {
    userId: row.user_id,
    email: row.email,
    clientType: "web",
    nowIso,
  });
  return redirectResponse(new URL(returnTo, url.origin).toString(), [
    serializeSessionCookie(session.refreshToken, secure),
    ...clearBind,
  ]);
}

function parseTokenPayload(request: Request, rawBody: string): Record<string, string> | null {
  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const params = new URLSearchParams(rawBody);
    const out: Record<string, string> = {};
    params.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  try {
    const parsed: unknown = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") out[key] = value;
    }
    return out;
  } catch {
    return null;
  }
}

async function handleToken(
  request: Request,
  env: AuthEnv,
  nowMs: number,
  nowIso: string,
): Promise<Response> {
  if (await isRateLimited(request, env, "token")) {
    return jsonResponse({ error: "请求过于频繁，请稍后重试。" }, 429);
  }
  const secret = env.AUTH_SESSION_SECRET?.trim();
  if (!env.DB || !secret) {
    return jsonResponse({ error: "Auth unavailable" }, 503);
  }

  const rawBody = await readBoundedText(request, MAX_TOKEN_BODY_BYTES);
  if (rawBody === null) return jsonResponse({ error: "请求体过大。" }, 413);
  const body = parseTokenPayload(request, rawBody);
  if (!body) return jsonResponse({ error: "请求格式无效。" }, 400);

  const grantType = body.grantType ?? body.grant_type ?? "";
  if (grantType === "authorization_code") {
    const code = (body.code ?? "").trim();
    const codeVerifier = (body.codeVerifier ?? body.code_verifier ?? "").trim();
    if (!code || !codeVerifier) {
      return jsonResponse({ error: "invalid_request" }, 400);
    }
    const codeHash = await sha256(code);
    const row = await env.DB
      .prepare(
        `SELECT code_hash, user_id, email, client_type, code_challenge, redirect_uri, expires_at, consumed_at
         FROM auth_exchange_codes WHERE code_hash = ?`,
      )
      .bind(codeHash)
      .first<ExchangeCodeRow>();
    if (!row || row.client_type !== "ios" || row.consumed_at !== null || row.expires_at <= nowIso || !row.code_challenge) {
      return jsonResponse({ error: "invalid_grant" }, 400);
    }
    if (!(await verifyPkceS256(codeVerifier, row.code_challenge))) {
      return jsonResponse({ error: "invalid_grant" }, 400);
    }
    const consumed = await env.DB
      .prepare(
        `UPDATE auth_exchange_codes
         SET consumed_at = ?
         WHERE code_hash = ? AND consumed_at IS NULL AND expires_at > ?`,
      )
      .bind(nowIso, codeHash, nowIso)
      .run();
    if (Number(consumed.meta?.changes ?? 0) !== 1) {
      return jsonResponse({ error: "invalid_grant" }, 400);
    }
    if (!isEmailAllowedForUser(env, row.email)) {
      return jsonResponse({ error: "account_not_allowed" }, 403);
    }
    const session = await createSession(env.DB, {
      userId: row.user_id,
      email: row.email,
      clientType: "ios",
      nowIso,
    });
    const access = await signAccessToken(
      secret,
      { sub: row.user_id, email: row.email, sid: session.sessionId },
      nowMs,
    );
    return jsonResponse({
      accessToken: access.token,
      refreshToken: session.refreshToken,
      expiresIn: access.expiresIn,
      tokenType: "Bearer",
    });
  }

  if (grantType === "refresh_token") {
    const refreshToken = (body.refreshToken ?? body.refresh_token ?? "").trim();
    if (!refreshToken) return jsonResponse({ error: "invalid_request" }, 400);
    const rotated = await rotateIosRefreshSession(env.DB, refreshToken, nowIso);
    if (!rotated) return jsonResponse({ error: "invalid_grant" }, 401);
    if (!isEmailAllowedForUser(env, rotated.email)) {
      await revokeSessionByToken(env.DB, rotated.refreshToken, nowIso);
      return jsonResponse({ error: "account_not_allowed" }, 403);
    }
    const access = await signAccessToken(
      secret,
      { sub: rotated.userId, email: rotated.email, sid: rotated.sessionId },
      nowMs,
    );
    return jsonResponse({
      accessToken: access.token,
      refreshToken: rotated.refreshToken,
      expiresIn: access.expiresIn,
      tokenType: "Bearer",
    });
  }

  return jsonResponse({ error: "unsupported_grant_type" }, 400);
}

async function handleLogout(
  request: Request,
  url: URL,
  env: AuthEnv,
  nowIso: string,
): Promise<Response> {
  const cookieToken = parseCookies(request)[SESSION_COOKIE_NAME] ?? "";
  if (cookieToken && request.headers.get("origin") !== url.origin) {
    return jsonResponse({ error: "请求来源无效" }, 403);
  }
  const extraHeaders = new Headers();
  if (env.DB) {
    if (cookieToken) {
      await revokeSessionByToken(env.DB, cookieToken, nowIso);
      extraHeaders.append("set-cookie", serializeClearCookie(SESSION_COOKIE_NAME, "/", isSecureRequest(url)));
    }
    const rawBody = await readBoundedText(request, MAX_LOGOUT_BODY_BYTES);
    if (rawBody && rawBody.trim()) {
      const body = parseTokenPayload(request, rawBody);
      const refreshToken = (body?.refreshToken ?? body?.refresh_token ?? "").trim();
      if (refreshToken) {
        await revokeSessionByToken(env.DB, refreshToken, nowIso);
      }
    }
  } else if (cookieToken) {
    extraHeaders.append("set-cookie", serializeClearCookie(SESSION_COOKIE_NAME, "/", isSecureRequest(url)));
  }
  return jsonResponse({ ok: true }, 200, extraHeaders);
}
