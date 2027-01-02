import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { PROFILE_HOST } from "../../lib/site.ts";
import {
  isEmailAllowedForAdmin,
  isEmailAllowedForUser,
  isEmailPortfolioOwner,
  resolveGoogleRedirectUri,
  sanitizeReturnTo,
  type AuthEnv,
} from "./config.ts";
import { signAccessToken, verifyAccessToken, verifyPkceS256 } from "./jwt.ts";
import { handleAuthRequest } from "./router.ts";
import { SESSION_COOKIE_NAME, authenticateRequest } from "./session.ts";

const TEST_SECRET = "test-session-secret-0123456789abcdef";
const GOOGLE_CLIENT_ID = "test-google-client.apps.googleusercontent.com";
const GOOGLE_CLIENT_SECRET = "test-google-secret";
const GOOGLE_CERTS_URL = "https://google-certs.test/jwks";
const OWNER_EMAIL = "owner@gmail.com";
const OTHER_EMAIL = "other@gmail.com";
const KID = "google-test-kid";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

function encodeBase64Url(value: Buffer | object): string {
  const buf = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
  return buf.toString("base64url");
}

function makeGoogleIdToken(claims: Record<string, unknown>): string {
  const header = encodeBase64Url({ alg: "RS256", kid: KID, typ: "JWT" });
  const payload = encodeBase64Url({
    iss: "https://accounts.google.com",
    aud: GOOGLE_CLIENT_ID,
    exp: Math.floor(Date.now() / 1000) + 600,
    sub: "google-sub-123",
    email: OWNER_EMAIL,
    email_verified: true,
    name: "Max Owner",
    picture: "https://lh3.googleusercontent.com/avatar.png",
    ...claims,
  });
  const signingInput = `${header}.${payload}`;
  const sig = sign("sha256", Buffer.from(signingInput), privateKey).toString("base64url");
  return `${signingInput}.${sig}`;
}

function pkcePair(verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk") {
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

function createAuthDb(t: TestContext) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys = ON;");
  sql.exec(readFileSync(new URL("../../../migrations/0068_app_profiles.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("../../../migrations/0081_user_agent_subscribers.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("../../../migrations/0106_google_auth.sql", import.meta.url), "utf8"));

  const prepare = (query: string, params: SQLInputValue[] = []) => ({
    bind: (...values: SQLInputValue[]) => prepare(query, values),
    first: async <T>() => (sql.prepare(query).get(...params) as T | undefined) ?? null,
    all: async <T>() => ({ results: sql.prepare(query).all(...params) as T[] }),
    run: async () => {
      const info = sql.prepare(query).run(...params);
      return { meta: { changes: Number(info.changes ?? 0) } };
    },
  });

  const db = {
    prepare: (query: string) => prepare(query),
    batch: async (stmts: Array<{ run(): Promise<unknown> }>) => {
      sql.exec("BEGIN");
      try {
        const results = [];
        for (const stmt of stmts) results.push(await stmt.run());
        sql.exec("COMMIT");
        return results;
      } catch (err) {
        sql.exec("ROLLBACK");
        throw err;
      }
    },
  } as unknown as D1Database;

  return { sql, db };
}

function cookieJar(response: Response): Map<string, string> {
  const out = new Map<string, string>();
  const setCookies = response.headers.getSetCookie();
  for (const raw of setCookies) {
    const first = raw.split(";", 1)[0] ?? "";
    const eq = first.indexOf("=");
    if (eq > 0) out.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
  }
  return out;
}

function makeGoogleFetcher(getToken: (code: string) => string): typeof fetch {
  return async (input, init) => {
    const url = String(input);
    if (url === GOOGLE_CERTS_URL) {
      return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: KID }] });
    }
    if (url === "https://oauth2.googleapis.com/token") {
      const body = new URLSearchParams(String(init?.body ?? ""));
      const code = body.get("code") ?? "";
      return Response.json({ id_token: getToken(code) });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
}

test("JWT signing, verification, and PKCE S256 checks enforce integrity and expiry", async () => {
  const now = Date.parse("2026-12-30T00:00:00.000Z");
  const { token, expiresIn } = await signAccessToken(
    TEST_SECRET,
    { sub: "user-1", email: "OWNER@Gmail.com", sid: "ses_1" },
    now,
  );
  assert.equal(expiresIn, 3600);

  const claims = await verifyAccessToken(token, TEST_SECRET, now + 1000);
  assert.deepEqual(claims, { sub: "user-1", email: OWNER_EMAIL, sid: "ses_1" });
  assert.equal(await verifyAccessToken(token, "wrong-secret", now), null);
  assert.equal(await verifyAccessToken(`${token}tamper`, TEST_SECRET, now), null);
  assert.equal(await verifyAccessToken(token, TEST_SECRET, now + 3700_000), null);

  const { verifier, challenge } = pkcePair();
  assert.equal(await verifyPkceS256(verifier, challenge), true);
  assert.equal(await verifyPkceS256(verifier + "x", challenge), false);
  assert.equal(await verifyPkceS256("short", challenge), false);
});

test("allowlist and admin isolation follow AUTH_ALLOW_OPEN_SIGNUP and ADMIN_ALLOWED_EMAILS", () => {
  const closed: AuthEnv = {
    AUTH_ALLOWED_EMAILS: "owner@gmail.com, helper@example.com",
    PORTFOLIO_OWNER_EMAIL: OWNER_EMAIL,
  };
  assert.equal(isEmailAllowedForUser(closed, "OWNER@gmail.com"), true);
  assert.equal(isEmailAllowedForUser(closed, OTHER_EMAIL), false);
  assert.equal(isEmailAllowedForAdmin(closed, "helper@example.com"), true);
  assert.equal(isEmailPortfolioOwner(closed, "helper@example.com"), false);

  const open: AuthEnv = {
    AUTH_ALLOW_OPEN_SIGNUP: "true",
    AUTH_ALLOWED_EMAILS: "owner@gmail.com",
    PORTFOLIO_OWNER_EMAIL: OWNER_EMAIL,
  };
  assert.equal(isEmailAllowedForUser(open, OTHER_EMAIL), true);
  assert.equal(isEmailAllowedForAdmin(open, OTHER_EMAIL), false);
  assert.equal(isEmailAllowedForAdmin(open, OWNER_EMAIL), true);

  const explicitAdmin: AuthEnv = {
    ...closed,
    ADMIN_ALLOWED_EMAILS: "admin@example.com",
  };
  assert.equal(isEmailAllowedForAdmin(explicitAdmin, OWNER_EMAIL), false);
  assert.equal(isEmailAllowedForAdmin(explicitAdmin, "admin@example.com"), true);

  assert.equal(resolveGoogleRedirectUri(new URL("https://admin.businessview.info/api/auth/google/start"), {}), `https://${PROFILE_HOST}/api/auth/google/callback`);
  assert.equal(sanitizeReturnTo("/admin/macro?range=1y", "/admin"), "/admin/macro?range=1y");
  assert.equal(sanitizeReturnTo("//evil.example/path", "/admin"), "/admin");
  assert.equal(sanitizeReturnTo("https://evil.example/path", "/admin"), "/admin");
});

test("iOS Google OAuth flow handles PKCE exchange, refresh rotation, replay rejection, legacy linking, and logout", async (t) => {
  const { sql, db } = createAuthDb(t);
  sql.prepare("INSERT INTO app_profiles (id, email, display_name, created_at) VALUES (?, ?, ?, ?)").run(
    "legacy-user-42",
    OWNER_EMAIL,
    "Original Name",
    "2026-11-01T00:00:00.000Z",
  );
  sql.prepare(
    "INSERT INTO user_agent_subscribers (user_sub, email, display_name, has_portfolio_access, last_seen_at) VALUES (?, ?, ?, 1, ?)",
  ).run("legacy-user-42", OWNER_EMAIL, "Original Name", "2026-12-01T00:00:00.000Z");

  const env: AuthEnv = {
    DB: db,
    GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET,
    AUTH_SESSION_SECRET: TEST_SECRET,
    AUTH_ALLOWED_EMAILS: OWNER_EMAIL,
    PORTFOLIO_OWNER_EMAIL: OWNER_EMAIL,
  };

  let lastNonce = "";
  const fetcher = makeGoogleFetcher(() => makeGoogleIdToken({ nonce: lastNonce, email: OWNER_EMAIL }));
  const deps = { fetcher, googleCertsUrl: GOOGLE_CERTS_URL };
  const { verifier, challenge } = pkcePair();

  const startRes = await handleAuthRequest(
    new Request(
      `https://${PROFILE_HOST}/api/auth/google/start?client=ios&state=ios-state-1&code_challenge=${challenge}&code_challenge_method=S256`,
    ),
    env,
    undefined,
    deps,
  );
  assert.equal(startRes.status, 302);
  const googleUrl = new URL(startRes.headers.get("location")!);
  assert.equal(googleUrl.origin, "https://accounts.google.com");
  assert.equal(googleUrl.searchParams.get("redirect_uri"), `https://${PROFILE_HOST}/api/auth/google/callback`);
  lastNonce = googleUrl.searchParams.get("nonce")!;
  const oauthState = googleUrl.searchParams.get("state")!;

  const cbRes = await handleAuthRequest(
    new Request(`https://${PROFILE_HOST}/api/auth/google/callback?code=g-code-1&state=${encodeURIComponent(oauthState)}`),
    env,
    undefined,
    deps,
  );
  assert.equal(cbRes.status, 302);
  const iosRedirect = new URL(cbRes.headers.get("location")!);
  assert.equal(iosRedirect.protocol, "com.spontra.ios:");
  assert.equal(iosRedirect.pathname, "/oauth/callback");
  assert.equal(iosRedirect.searchParams.get("state"), "ios-state-1");
  const exchangeCode = iosRedirect.searchParams.get("code")!;

  const badPkce = await handleAuthRequest(
    new Request(`https://${PROFILE_HOST}/api/auth/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grantType: "authorization_code",
        code: exchangeCode,
        codeVerifier: "wrong-verifier-012345678901234567890123456789012345",
      }),
    }),
    env,
    undefined,
    deps,
  );
  assert.equal(badPkce.status, 400);

  const tokenRes = await handleAuthRequest(
    new Request(`https://${PROFILE_HOST}/api/auth/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ grantType: "authorization_code", code: exchangeCode, codeVerifier: verifier }),
    }),
    env,
    undefined,
    deps,
  );
  assert.equal(tokenRes.status, 200);
  const tokens = (await tokenRes.json()) as { accessToken: string; refreshToken: string; expiresIn: number };
  assert.equal(tokens.expiresIn, 3600);

  const authCheck = await authenticateRequest(
    new Request(`https://${PROFILE_HOST}/api/profile/v1`, {
      headers: { authorization: `Bearer ${tokens.accessToken}` },
    }),
    env,
    { scope: "user" },
  );
  assert.equal(authCheck.status, "ok");
  assert.equal(authCheck.user.id, "legacy-user-42");
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM app_profiles").get()?.n, 1);
  assert.equal(sql.prepare("SELECT display_name FROM app_profiles WHERE id = 'legacy-user-42'").get()?.display_name, "Original Name");

  // Reusing the exchange code must fail.
  const replayCode = await handleAuthRequest(
    new Request(`https://${PROFILE_HOST}/api/auth/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ grantType: "authorization_code", code: exchangeCode, codeVerifier: verifier }),
    }),
    env,
    undefined,
    deps,
  );
  assert.equal(replayCode.status, 400);

  // Rotate refresh token.
  const refreshRes = await handleAuthRequest(
    new Request(`https://${PROFILE_HOST}/api/auth/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ grantType: "refresh_token", refreshToken: tokens.refreshToken }),
    }),
    env,
    undefined,
    deps,
  );
  assert.equal(refreshRes.status, 200);
  const rotated = (await refreshRes.json()) as { accessToken: string; refreshToken: string };
  assert.notEqual(rotated.refreshToken, tokens.refreshToken);

  // Old refresh token is rejected.
  const replayRefresh = await handleAuthRequest(
    new Request(`https://${PROFILE_HOST}/api/auth/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ grantType: "refresh_token", refreshToken: tokens.refreshToken }),
    }),
    env,
    undefined,
    deps,
  );
  assert.equal(replayRefresh.status, 401);

  // Logout revokes the rotated refresh token.
  const logoutRes = await handleAuthRequest(
    new Request(`https://${PROFILE_HOST}/api/auth/logout`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: rotated.refreshToken }),
    }),
    env,
    undefined,
    deps,
  );
  assert.equal(logoutRes.status, 200);
  const afterLogout = await handleAuthRequest(
    new Request(`https://${PROFILE_HOST}/api/auth/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ grantType: "refresh_token", refreshToken: rotated.refreshToken }),
    }),
    env,
    undefined,
    deps,
  );
  assert.equal(afterLogout.status, 401);
});

test("Google callback rejects unverified emails, wrong nonce, disallowed emails, and ambiguous legacy accounts", async (t) => {
  const { sql, db } = createAuthDb(t);
  const env: AuthEnv = {
    DB: db,
    GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET,
    AUTH_SESSION_SECRET: TEST_SECRET,
    AUTH_ALLOWED_EMAILS: OWNER_EMAIL,
  };
  const { challenge } = pkcePair();

  async function runAttempt(claimsOverride: (nonce: string) => Record<string, unknown>) {
    let nonce = "";
    const deps = {
      fetcher: makeGoogleFetcher(() => makeGoogleIdToken(claimsOverride(nonce))),
      googleCertsUrl: GOOGLE_CERTS_URL,
    };
    const start = await handleAuthRequest(
      new Request(
        `https://${PROFILE_HOST}/api/auth/google/start?client=ios&state=s1&code_challenge=${challenge}&code_challenge_method=S256`,
      ),
      env,
      undefined,
      deps,
    );
    const g = new URL(start.headers.get("location")!);
    nonce = g.searchParams.get("nonce")!;
    const cb = await handleAuthRequest(
      new Request(`https://${PROFILE_HOST}/api/auth/google/callback?code=c1&state=${encodeURIComponent(g.searchParams.get("state")!)}`),
      env,
      undefined,
      deps,
    );
    return new URL(cb.headers.get("location")!).searchParams.get("error");
  }

  assert.equal(await runAttempt((nonce) => ({ nonce, email_verified: false })), "auth_unavailable");
  assert.equal(await runAttempt(() => ({ nonce: "wrong-nonce" })), "auth_unavailable");
  assert.equal(await runAttempt((nonce) => ({ nonce, aud: "other-client" })), "auth_unavailable");
  assert.equal(await runAttempt((nonce) => ({ nonce, email: OTHER_EMAIL })), "account_not_allowed");

  sql.prepare("INSERT INTO app_profiles (id, email, display_name, created_at) VALUES ('a', ?, '', '2026-01-01')").run(OWNER_EMAIL);
  sql.prepare("INSERT INTO app_profiles (id, email, display_name, created_at) VALUES ('b', ?, '', '2026-01-02')").run(OWNER_EMAIL);
  assert.equal(await runAttempt((nonce) => ({ nonce, email: OWNER_EMAIL })), "account_conflict");
});

test("Web same-origin and cross-origin flows enforce bind cookies and expose accurate session status", async (t) => {
  const { db } = createAuthDb(t);
  const env: AuthEnv = {
    DB: db,
    GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET,
    AUTH_SESSION_SECRET: TEST_SECRET,
    AUTH_ALLOWED_EMAILS: OWNER_EMAIL,
    PORTFOLIO_OWNER_EMAIL: OWNER_EMAIL,
  };
  let nonce = "";
  const deps = {
    fetcher: makeGoogleFetcher(() => makeGoogleIdToken({ nonce, email: OWNER_EMAIL })),
    googleCertsUrl: GOOGLE_CERTS_URL,
  };

  // Same-origin on PROFILE_HOST
  const sameStart = await handleAuthRequest(
    new Request(`https://${PROFILE_HOST}/api/auth/google/start?client=web&returnTo=/portfolio-news`),
    env,
    undefined,
    deps,
  );
  const sameCookies = cookieJar(sameStart);
  const sameBind = sameCookies.get("spontra_oauth_bind")!;
  assert.ok(sameBind);
  const sameGoogle = new URL(sameStart.headers.get("location")!);
  nonce = sameGoogle.searchParams.get("nonce")!;
  const sameState = sameGoogle.searchParams.get("state")!;

  // Missing bind cookie is rejected as CSRF (state consumed)
  const csrfStart = await handleAuthRequest(
    new Request(`https://${PROFILE_HOST}/api/auth/google/start?client=web&returnTo=/portfolio-news`),
    env,
    undefined,
    deps,
  );
  const csrfState = new URL(csrfStart.headers.get("location")!).searchParams.get("state")!;
  const csrfCb = await handleAuthRequest(
    new Request(`https://${PROFILE_HOST}/api/auth/google/callback?code=c&state=${encodeURIComponent(csrfState)}`),
    env,
    undefined,
    deps,
  );
  assert.equal(new URL(csrfCb.headers.get("location")!).searchParams.get("authError"), "invalid_state");

  // Valid same-origin callback sets HttpOnly session cookie
  const sameCb = await handleAuthRequest(
    new Request(`https://${PROFILE_HOST}/api/auth/google/callback?code=c&state=${encodeURIComponent(sameState)}`, {
      headers: { cookie: `spontra_oauth_bind=${sameBind}` },
    }),
    env,
    undefined,
    deps,
  );
  assert.equal(sameCb.status, 302);
  assert.equal(sameCb.headers.get("location"), `https://${PROFILE_HOST}/portfolio-news`);
  const sessionToken = cookieJar(sameCb).get(SESSION_COOKIE_NAME)!;
  assert.ok(sessionToken);

  const sessionRes = await handleAuthRequest(
    new Request(`https://${PROFILE_HOST}/api/auth/session`, {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionToken}` },
    }),
    env,
    undefined,
    deps,
  );
  const sessionBody = (await sessionRes.json()) as {
    configured: boolean;
    googleConfigured: boolean;
    providers: Array<{ id: string; enabled: boolean }>;
    authenticated: boolean;
    user: { email: string; isAllowedUser: boolean; isAdmin: boolean; isPortfolioOwner: boolean };
  };
  assert.equal(sessionBody.configured, true);
  assert.equal(sessionBody.googleConfigured, true);
  assert.deepEqual(sessionBody.providers, [{ id: "google", enabled: true }]);
  assert.equal(sessionBody.authenticated, true);
  assert.equal(sessionBody.user.email, OWNER_EMAIL);
  assert.equal(sessionBody.user.isAllowedUser, true);
  assert.equal(sessionBody.user.isAdmin, true);
  assert.equal(sessionBody.user.isPortfolioOwner, true);

  // Cross-origin from admin.businessview.info -> callback on account.businessview.info -> complete on admin.businessview.info
  const adminOrigin = "https://admin.businessview.info";
  const adminStart = await handleAuthRequest(
    new Request(`${adminOrigin}/api/auth/google/start?client=web&returnTo=/admin/macro`),
    env,
    undefined,
    deps,
  );
  const adminBind = cookieJar(adminStart).get("spontra_oauth_bind")!;
  const adminGoogle = new URL(adminStart.headers.get("location")!);
  assert.equal(adminGoogle.searchParams.get("redirect_uri"), `https://${PROFILE_HOST}/api/auth/google/callback`);
  nonce = adminGoogle.searchParams.get("nonce")!;
  const adminCb = await handleAuthRequest(
    new Request(
      `https://${PROFILE_HOST}/api/auth/google/callback?code=c2&state=${encodeURIComponent(adminGoogle.searchParams.get("state")!)}`,
    ),
    env,
    undefined,
    deps,
  );
  const completeUrl = new URL(adminCb.headers.get("location")!);
  assert.equal(completeUrl.origin, adminOrigin);
  assert.equal(completeUrl.pathname, "/api/auth/google/complete");

  const completeRes = await handleAuthRequest(
    new Request(completeUrl.toString(), {
      headers: { cookie: `spontra_oauth_bind=${adminBind}` },
    }),
    env,
    undefined,
    deps,
  );
  assert.equal(completeRes.status, 302);
  assert.equal(completeRes.headers.get("location"), `${adminOrigin}/admin/macro`);
  assert.ok(cookieJar(completeRes).get(SESSION_COOKIE_NAME));

  // Cross-origin logout without matching Origin is rejected
  const badLogout = await handleAuthRequest(
    new Request(`${adminOrigin}/api/auth/logout`, {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        cookie: `${SESSION_COOKIE_NAME}=${cookieJar(completeRes).get(SESSION_COOKIE_NAME)!}`,
      },
    }),
    env,
    undefined,
    deps,
  );
  assert.equal(badLogout.status, 403);
});

test("readSessionIdentity and /api/auth/session reject bearer JWTs whose auth_sessions row is missing, revoked, or expired", async (t) => {
  const { sql, db } = createAuthDb(t);
  const env: AuthEnv = {
    DB: db,
    GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET,
    AUTH_SESSION_SECRET: TEST_SECRET,
    AUTH_ALLOWED_EMAILS: OWNER_EMAIL,
  };
  const nowMs = Date.parse("2026-12-30T12:00:00.000Z");
  const nowIso = new Date(nowMs).toISOString();
  const futureIso = new Date(nowMs + 3600_000).toISOString();
  sql.prepare("INSERT INTO app_profiles (id, email, display_name, created_at) VALUES ('user-1', ?, 'Owner', ?)").run(OWNER_EMAIL, nowIso);
  sql.prepare(
    `INSERT INTO auth_sessions (session_id, user_id, email, client_type, refresh_token_hash, created_at, last_used_at, expires_at)
     VALUES ('ses_active', 'user-1', ?, 'ios', 'hash_active', ?, ?, ?)`,
  ).run(OWNER_EMAIL, nowIso, nowIso, futureIso);

  const { token } = await signAccessToken(TEST_SECRET, { sub: "user-1", email: OWNER_EMAIL, sid: "ses_active" }, nowMs);
  const makeReq = (path: string) =>
    new Request(`https://${PROFILE_HOST}${path}`, { headers: { authorization: `Bearer ${token}` } });

  // Active session passes
  assert.equal((await authenticateRequest(makeReq("/api/profile/v1"), env, { scope: "user", nowMs })).status, "ok");
  const okSession = await handleAuthRequest(makeReq("/api/auth/session"), env, undefined, { now: () => nowMs });
  assert.equal(okSession.status, 200);
  assert.equal(((await okSession.json()) as { authenticated: boolean }).authenticated, true);

  // Revoked session is rejected immediately with 401
  sql.prepare("UPDATE auth_sessions SET revoked_at = ? WHERE session_id = 'ses_active'").run(nowIso);
  assert.equal((await authenticateRequest(makeReq("/api/profile/v1"), env, { scope: "user", nowMs })).status, "unauthorized");
  const revokedSession = await handleAuthRequest(makeReq("/api/auth/session"), env, undefined, { now: () => nowMs });
  assert.equal(revokedSession.status, 401);
  assert.equal(((await revokedSession.json()) as { authenticated: boolean }).authenticated, false);

  // Expired session is rejected
  sql.prepare("UPDATE auth_sessions SET revoked_at = NULL, expires_at = ? WHERE session_id = 'ses_active'").run(
    new Date(nowMs - 1000).toISOString(),
  );
  assert.equal((await authenticateRequest(makeReq("/api/profile/v1"), env, { scope: "user", nowMs })).status, "unauthorized");

  // Deleted session (e.g. via account deletion) is rejected
  sql.prepare("DELETE FROM app_profiles WHERE id = 'user-1'").run();
  assert.equal((await authenticateRequest(makeReq("/api/profile/v1"), env, { scope: "user", nowMs })).status, "unauthorized");
  const deletedSession = await handleAuthRequest(makeReq("/api/auth/session"), env, undefined, { now: () => nowMs });
  assert.equal(deletedSession.status, 401);
});

