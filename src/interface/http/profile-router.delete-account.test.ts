import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";
import {
  SESSION_COOKIE_NAME,
  createSession,
  handleAuthRequest,
  signAccessToken,
} from "../../foundation/auth/index.ts";
import { PROFILE_HOST } from "../../lib/site.ts";
import type { InterfaceReadEnv } from "../types.ts";
import { handleProfileRequest } from "./profile-router.ts";

const TEST_SECRET = "delete-account-test-secret-0123456789";

function createFullProfileDb(t: TestContext) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys = ON;");
  sql.exec(readFileSync(new URL("../../../migrations/0068_app_profiles.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("../../../migrations/0081_user_agent_subscribers.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("../../../migrations/0094_macro_push_devices.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("../../../migrations/0097_portfolio_news_push.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("../../../migrations/0100_user_companion_system.sql", import.meta.url), "utf8"));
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

function seedUser(sql: DatabaseSync, userId: string, email: string, sid: string) {
  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 3600_000).toISOString();
  sql.prepare("INSERT INTO app_profiles (id, email, display_name, created_at) VALUES (?, ?, ?, ?)").run(
    userId,
    email,
    `User ${userId}`,
    nowIso,
  );
  sql.prepare(
    `INSERT INTO auth_identities (provider, provider_subject, user_id, email, email_verified, display_name, created_at, updated_at, last_login_at)
     VALUES ('google', ?, ?, ?, 1, ?, ?, ?, ?)`,
  ).run(`sub-${userId}`, userId, email, `User ${userId}`, nowIso, nowIso, nowIso);
  sql.prepare(
    `INSERT INTO auth_sessions (session_id, user_id, email, client_type, refresh_token_hash, created_at, last_used_at, expires_at)
     VALUES (?, ?, ?, 'ios', ?, ?, ?, ?)`,
  ).run(sid, userId, email, `hash_${sid}`, nowIso, nowIso, expiresAt);
  sql.prepare(
    `INSERT INTO auth_exchange_codes (code_hash, user_id, email, client_type, redirect_uri, created_at, expires_at)
     VALUES (?, ?, ?, 'ios', 'com.spontra.ios:/oauth/callback', ?, ?)`,
  ).run(`code_${userId}`, userId, email, nowIso, expiresAt);
  sql.prepare(
    `INSERT INTO app_profile_watchlist (profile_id, ticker, added_at) VALUES (?, 'NVDA', ?)`,
  ).run(userId, nowIso);
  sql.prepare(
    `INSERT INTO user_investment_profiles (profile_id, created_at, updated_at) VALUES (?, ?, ?)`,
  ).run(userId, nowIso, nowIso);
  sql.prepare(
    `INSERT INTO macro_push_devices (installation_id, device_token, environment, user_sub, binding_id, registered_at)
     VALUES (?, ?, 'production', ?, ?, ?)`,
  ).run(`inst_${userId}`, `tok_${userId}`, userId, `bind_${userId}`, Date.now());
  sql.prepare(
    `INSERT INTO user_agent_subscribers (user_sub, email, display_name, has_portfolio_access, last_seen_at)
     VALUES (?, ?, ?, 0, ?)`,
  ).run(userId, email, `User ${userId}`, nowIso);
}

function countUserRows(sql: DatabaseSync, userId: string) {
  return {
    app_profiles: Number(sql.prepare("SELECT COUNT(*) AS n FROM app_profiles WHERE id = ?").get(userId)?.n ?? 0),
    auth_identities: Number(sql.prepare("SELECT COUNT(*) AS n FROM auth_identities WHERE user_id = ?").get(userId)?.n ?? 0),
    auth_sessions: Number(sql.prepare("SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = ?").get(userId)?.n ?? 0),
    auth_exchange_codes: Number(sql.prepare("SELECT COUNT(*) AS n FROM auth_exchange_codes WHERE user_id = ?").get(userId)?.n ?? 0),
    app_profile_watchlist: Number(sql.prepare("SELECT COUNT(*) AS n FROM app_profile_watchlist WHERE profile_id = ?").get(userId)?.n ?? 0),
    user_investment_profiles: Number(sql.prepare("SELECT COUNT(*) AS n FROM user_investment_profiles WHERE profile_id = ?").get(userId)?.n ?? 0),
    macro_push_devices: Number(sql.prepare("SELECT COUNT(*) AS n FROM macro_push_devices WHERE user_sub = ?").get(userId)?.n ?? 0),
    user_agent_subscribers: Number(sql.prepare("SELECT COUNT(*) AS n FROM user_agent_subscribers WHERE user_sub = ?").get(userId)?.n ?? 0),
  };
}

function stubAgentsModule(t: TestContext) {
  const purgedNames: string[] = [];
  (globalThis as Record<string, unknown>).__testPurgedAgents = purgedNames;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "agents") {
        return {
          shortCircuit: true,
          url: `data:text/javascript,${encodeURIComponent(`
            export async function getAgentByName(_ns, name) {
              return {
                async purgeAccountData() {
                  globalThis.__testPurgedAgents.push(name);
                  return { purged: true };
                }
              };
            }
          `)}`,
        };
      }
      return nextResolve(specifier, context);
    },
  });
  t.after(() => {
    hooks.deregister();
    delete (globalThis as Record<string, unknown>).__testPurgedAgents;
  });
  return purgedNames;
}

test("DELETE /api/profile/v1 purges all D1 tables and Durable Object state and immediately invalidates bearer JWTs", async (t) => {
  const purgedNames = stubAgentsModule(t);
  const { sql, db } = createFullProfileDb(t);
  seedUser(sql, "user-victim", "victim@example.test", "ses_victim");
  seedUser(sql, "user-other", "other@example.test", "ses_other");

  const env: InterfaceReadEnv = {
    DB: db,
    AUTH_SESSION_SECRET: TEST_SECRET,
    AUTH_ALLOW_OPEN_SIGNUP: "true",
    USER_AGENTS: {
      idFromName: (name: string) => name,
      get: () => ({}),
    },
  };

  // Unauthenticated DELETE returns 401.
  const unauthRes = await handleProfileRequest(
    new Request(`https://${PROFILE_HOST}/api/profile/v1`, { method: "DELETE" }),
    env,
  );
  assert.equal(unauthRes.status, 401);

  const { token: victimBearer } = await signAccessToken(TEST_SECRET, {
    sub: "user-victim",
    email: "victim@example.test",
    sid: "ses_victim",
  });

  // Delete account succeeds and returns { deleted: true }.
  const deleteRes = await handleProfileRequest(
    new Request(`https://${PROFILE_HOST}/api/profile/v1`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${victimBearer}` },
    }),
    env,
  );
  assert.equal(deleteRes.status, 200);
  assert.equal(deleteRes.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await deleteRes.json(), { deleted: true });

  // Zero rows remain for deleted user across all 8 tables.
  assert.deepEqual(countUserRows(sql, "user-victim"), {
    app_profiles: 0,
    auth_identities: 0,
    auth_sessions: 0,
    auth_exchange_codes: 0,
    app_profile_watchlist: 0,
    user_investment_profiles: 0,
    macro_push_devices: 0,
    user_agent_subscribers: 0,
  });

  // Other user's data is completely untouched.
  assert.deepEqual(countUserRows(sql, "user-other"), {
    app_profiles: 1,
    auth_identities: 1,
    auth_sessions: 1,
    auth_exchange_codes: 1,
    app_profile_watchlist: 1,
    user_investment_profiles: 1,
    macro_push_devices: 1,
    user_agent_subscribers: 1,
  });

  // Durable Object purgeAccountData() was invoked once for the deleted user.
  assert.equal(purgedNames.length, 1);
  assert.match(purgedNames[0]!, /^user:[a-f0-9]{32}$/);

  // Previously minted bearer JWT is immediately rejected with HTTP 401.
  const getAfter = await handleProfileRequest(
    new Request(`https://${PROFILE_HOST}/api/profile/v1`, {
      method: "GET",
      headers: { authorization: `Bearer ${victimBearer}` },
    }),
    env,
  );
  assert.equal(getAfter.status, 401);

  const deleteAgain = await handleProfileRequest(
    new Request(`https://${PROFILE_HOST}/api/profile/v1`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${victimBearer}` },
    }),
    env,
  );
  assert.equal(deleteAgain.status, 401);

  const sessionAfter = await handleAuthRequest(
    new Request(`https://${PROFILE_HOST}/api/auth/session`, {
      headers: { authorization: `Bearer ${victimBearer}` },
    }),
    env,
  );
  assert.equal(sessionAfter.status, 401);
  assert.equal(((await sessionAfter.json()) as { authenticated: boolean }).authenticated, false);
});

test("DELETE /api/profile/v1 enforces same-origin check and clears session cookie for cookie-authenticated requests", async (t) => {
  const purgedNames = stubAgentsModule(t);
  const { sql, db } = createFullProfileDb(t);
  seedUser(sql, "web-user", "web@example.test", "ses_ios_unused");
  const webSession = await createSession(db, {
    userId: "web-user",
    email: "web@example.test",
    clientType: "web",
  });

  const env: InterfaceReadEnv = {
    DB: db,
    AUTH_SESSION_SECRET: TEST_SECRET,
    AUTH_ALLOW_OPEN_SIGNUP: "true",
    USER_AGENTS: {
      idFromName: (name: string) => name,
      get: () => ({}),
    },
  };

  // Missing or mismatched Origin is rejected with 403 and account remains intact.
  const badOriginRes = await handleProfileRequest(
    new Request(`https://${PROFILE_HOST}/api/profile/v1`, {
      method: "DELETE",
      headers: {
        origin: "https://evil.example",
        cookie: `${SESSION_COOKIE_NAME}=${webSession.refreshToken}`,
      },
    }),
    env,
  );
  assert.equal(badOriginRes.status, 403);
  assert.equal(countUserRows(sql, "web-user").app_profiles, 1);
  assert.equal(purgedNames.length, 0);

  // Matching Origin succeeds, deletes all rows, and clears spontra_session cookie.
  const okRes = await handleProfileRequest(
    new Request(`https://${PROFILE_HOST}/api/profile/v1`, {
      method: "DELETE",
      headers: {
        origin: `https://${PROFILE_HOST}`,
        cookie: `${SESSION_COOKIE_NAME}=${webSession.refreshToken}`,
      },
    }),
    env,
  );
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), { deleted: true });
  const setCookie = okRes.headers.get("set-cookie") ?? "";
  assert.match(setCookie, new RegExp(`^${SESSION_COOKIE_NAME}=;`));
  assert.match(setCookie, /Max-Age=0/);
  assert.equal(countUserRows(sql, "web-user").app_profiles, 0);
  assert.equal(purgedNames.length, 1);
});

test("DELETE /api/profile/v1 leaves account and Durable Object untouched when the D1 batch fails", async (t) => {
  const purgedNames = stubAgentsModule(t);
  const { sql, db } = createFullProfileDb(t);
  seedUser(sql, "fail-user", "fail@example.test", "ses_fail");

  const failingDb = {
    prepare: (query: string) => db.prepare(query),
    batch: async () => {
      throw new Error("simulated D1 batch failure");
    },
  } as unknown as D1Database;

  const env: InterfaceReadEnv = {
    DB: failingDb,
    AUTH_SESSION_SECRET: TEST_SECRET,
    AUTH_ALLOW_OPEN_SIGNUP: "true",
    USER_AGENTS: {
      idFromName: (name: string) => name,
      get: () => ({}),
    },
  };

  const { token } = await signAccessToken(TEST_SECRET, {
    sub: "fail-user",
    email: "fail@example.test",
    sid: "ses_fail",
  });

  const res = await handleProfileRequest(
    new Request(`https://${PROFILE_HOST}/api/profile/v1`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    }),
    env,
  );
  assert.equal(res.status, 503);
  assert.deepEqual(countUserRows(sql, "fail-user"), {
    app_profiles: 1,
    auth_identities: 1,
    auth_sessions: 1,
    auth_exchange_codes: 1,
    app_profile_watchlist: 1,
    user_investment_profiles: 1,
    macro_push_devices: 1,
    user_agent_subscribers: 1,
  });
  assert.equal(purgedNames.length, 0);
});
