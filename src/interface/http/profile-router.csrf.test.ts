import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import type { AnalysisEnv } from "../../operations.ts";
import worker from "../../worker.ts";
import { handleProfileRequest } from "./profile-router.ts";

const ORIGIN = "https://account.businessview.info";
const AGENTS_STUB_URL = "data:text/javascript," + encodeURIComponent("export const getAgentByName = async (ns, key) => ns.get(key)");

async function createProfileHarness(t: test.TestContext) {
  const hooks = registerHooks({
    resolve(id, context, next) {
      return id === "agents" ? { shortCircuit: true, url: AGENTS_STUB_URL } : next(id, context);
    },
  });
  t.after(() => hooks.deregister());

  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(readFileSync(new URL("../../../migrations/0081_user_agent_subscribers.sql", import.meta.url), "utf8"));
  sql.exec("CREATE TABLE app_profiles(id TEXT PRIMARY KEY, display_name TEXT, email TEXT, created_at TEXT, updated_at TEXT)");
  sql.exec("CREATE TABLE app_profile_watchlist(profile_id TEXT, ticker TEXT, added_at TEXT)");

  const db = {
    prepare(query: string) {
      const stmt = sql.prepare(query);
      return {
        bind: (...params: SQLInputValue[]) => ({
          run: async () => ({ meta: stmt.run(...params) }),
          all: async () => ({ results: stmt.all(...params) }),
          first: async () => stmt.get(...params) ?? null,
        }),
      };
    },
    batch: async (stmts: { all(): Promise<unknown> }[]) => Promise.all(stmts.map((s) => s.all())),
  } as unknown as D1Database;

  const kid = crypto.randomUUID();
  const teamDomain = `${kid}.invalid`;
  const pair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  t.mock.method(globalThis, "fetch", async () => Response.json({ keys: [{ ...jwk, kid }] }));

  const encode = (data: unknown) => Buffer.from(JSON.stringify(data)).toString("base64url");
  const payload = {
    iss: `https://${teamDomain}`,
    aud: "profile",
    exp: Math.floor(Date.now() / 1000) + 300,
    sub: "verified-user",
    email: "user@test.invalid",
  };
  const signed = `${encode({ alg: "RS256", kid })}.${encode(payload)}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(signed));
  const jwt = `${signed}.${Buffer.from(signature).toString("base64url")}`;

  const calls = {
    markAllBriefingsRead: 0,
    agentFetch: 0,
    abortTurn: 0,
    updateBriefing: 0,
    upsertGuardrailRpc: 0,
    simulateRebalanceRpc: 0,
  };

  const stub = {
    setName: async () => undefined,
    markAllBriefingsRead: async () => {
      calls.markAllBriefingsRead += 1;
      return { briefings: [], unreadCount: 0 };
    },
    fetch: async () => {
      calls.agentFetch += 1;
      return Response.json({ ok: true });
    },
    abortTurn: async (operationId: string) => {
      calls.abortTurn += 1;
      return { aborted: true, operationId };
    },
    updateBriefing: async () => {
      calls.updateBriefing += 1;
      return { briefings: [], unreadCount: 0 };
    },
    upsertGuardrailRpc: async () => {
      calls.upsertGuardrailRpc += 1;
      return { guardrails: [] };
    },
    simulateRebalanceRpc: async () => {
      calls.simulateRebalanceRpc += 1;
      return { appliedSummary: [] };
    },
  };

  const env = {
    DB: db,
    ACCESS_TEAM_DOMAIN: teamDomain,
    PROFILE_ACCESS_AUD: "profile",
    USER_AGENTS: {
      idFromName: (name: string) => name,
      get: () => stub,
    },
  } as unknown as AnalysisEnv;

  return { env, jwt, calls };
}

function assertSecurityHeaders(res: Response) {
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
}

test("blocks cross-origin POST /agent/briefings/read-all and /agent/messages via worker.fetch with HTTP 403", async (t) => {
  const { env, jwt, calls } = await createProfileHarness(t);

  const crossOriginReadAllReq = new Request(`${ORIGIN}/api/profile/v1/agent/briefings/read-all`, {
    method: "POST",
    headers: {
      "cf-access-jwt-assertion": jwt,
      origin: "https://untrusted.example",
      "sec-fetch-site": "cross-site",
      "content-type": "text/plain",
    },
  });
  const readAllRes = await worker.fetch(crossOriginReadAllReq, env);
  assert.equal(readAllRes.status, 403);
  assertSecurityHeaders(readAllRes);
  assert.deepEqual(await readAllRes.json(), { error: "请求来源无效" });
  assert.equal(calls.markAllBriefingsRead, 0);

  const crossOriginMsgReq = new Request(`${ORIGIN}/api/profile/v1/agent/messages`, {
    method: "POST",
    headers: {
      "cf-access-jwt-assertion": jwt,
      origin: "https://untrusted.example",
      "sec-fetch-site": "cross-site",
      "content-type": "text/plain",
    },
    body: JSON.stringify({ text: "CSRF_MARKER_INERT_CHECK" }),
  });
  const msgRes = await worker.fetch(crossOriginMsgReq, env);
  assert.equal(msgRes.status, 403);
  assertSecurityHeaders(msgRes);
  assert.deepEqual(await msgRes.json(), { error: "请求来源无效" });
  assert.equal(calls.agentFetch, 0);
});

test("blocks mismatched Origin or cross-site/same-site Sec-Fetch-Site on profile mutations", async (t) => {
  const { env, jwt, calls } = await createProfileHarness(t);

  const originOnlyRes = await handleProfileRequest(
    new Request(`${ORIGIN}/api/profile/v1/agent/briefings/read-all`, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": jwt,
        origin: "https://untrusted.example",
      },
    }),
    env,
  );
  assert.equal(originOnlyRes.status, 403);
  assertSecurityHeaders(originOnlyRes);
  assert.equal(calls.markAllBriefingsRead, 0);

  const crossSiteNoOrigin = await handleProfileRequest(
    new Request(`${ORIGIN}/api/profile/v1/agent/messages`, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": jwt,
        "sec-fetch-site": "cross-site",
        "content-type": "application/json",
      },
      body: JSON.stringify({ text: "hello" }),
    }),
    env,
  );
  assert.equal(crossSiteNoOrigin.status, 403);
  assertSecurityHeaders(crossSiteNoOrigin);
  assert.equal(calls.agentFetch, 0);

  const sameSiteNoOrigin = await handleProfileRequest(
    new Request(`${ORIGIN}/api/profile/v1/agent/messages`, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": jwt,
        "sec-fetch-site": "same-site",
        "content-type": "application/json",
      },
      body: JSON.stringify({ text: "hello" }),
    }),
    env,
  );
  assert.equal(sameSiteNoOrigin.status, 403);
  assertSecurityHeaders(sameSiteNoOrigin);
  assert.equal(calls.agentFetch, 0);
});

test("rejects non-JSON Content-Type with HTTP 415 on JSON-body profile mutation routes", async (t) => {
  const { env, jwt, calls } = await createProfileHarness(t);

  const textPlainMessages = await handleProfileRequest(
    new Request(`${ORIGIN}/api/profile/v1/agent/messages`, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": jwt,
        "content-type": "text/plain",
      },
      body: JSON.stringify({ text: "hello" }),
    }),
    env,
  );
  assert.equal(textPlainMessages.status, 415);
  assertSecurityHeaders(textPlainMessages);
  assert.equal(calls.agentFetch, 0);

  const jsonRoutes: Array<{ method: string; path: string; body: string }> = [
    { method: "PATCH", path: "/api/profile/v1", body: JSON.stringify({ displayName: "Alice" }) },
    { method: "PATCH", path: "/api/profile/v1/investment-profile", body: JSON.stringify({}) },
    { method: "PUT", path: "/api/profile/v1/agent/macro-push", body: JSON.stringify({}) },
    { method: "DELETE", path: "/api/profile/v1/agent/macro-push", body: JSON.stringify({}) },
    { method: "POST", path: "/api/profile/v1/agent/abort", body: JSON.stringify({ operationId: "op1" }) },
    { method: "PATCH", path: "/api/profile/v1/agent/briefings/brief_1234", body: JSON.stringify({ read: true }) },
    { method: "PUT", path: "/api/profile/v1/agent/guardrails", body: JSON.stringify({}) },
    { method: "POST", path: "/api/profile/v1/agent/simulate", body: JSON.stringify({ actions: [] }) },
  ];

  for (const route of jsonRoutes) {
    const res = await handleProfileRequest(
      new Request(`${ORIGIN}${route.path}`, {
        method: route.method,
        headers: {
          "cf-access-jwt-assertion": jwt,
          "content-type": "text/plain",
        },
        body: route.body,
      }),
      env,
    );
    assert.equal(res.status, 415, `${route.method} ${route.path} should reject text/plain with 415`);
    assertSecurityHeaders(res);
  }
  assert.equal(calls.abortTurn, 0);
  assert.equal(calls.updateBriefing, 0);
  assert.equal(calls.upsertGuardrailRpc, 0);
  assert.equal(calls.simulateRebalanceRpc, 0);
});

test("allows legitimate native iOS and same-origin profile mutations with HTTP 200", async (t) => {
  const { env, jwt, calls } = await createProfileHarness(t);

  // Native iOS style: no Origin, no Sec-Fetch-Site
  const iosReadAll = await handleProfileRequest(
    new Request(`${ORIGIN}/api/profile/v1/agent/briefings/read-all`, {
      method: "POST",
      headers: { "cf-access-jwt-assertion": jwt },
    }),
    env,
  );
  assert.equal(iosReadAll.status, 200);
  assert.equal(calls.markAllBriefingsRead, 1);

  const iosMsg = await handleProfileRequest(
    new Request(`${ORIGIN}/api/profile/v1/agent/messages`, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": jwt,
        "content-type": "application/json",
      },
      body: JSON.stringify({ text: "hello from iOS" }),
    }),
    env,
  );
  assert.equal(iosMsg.status, 200);
  assert.equal(calls.agentFetch, 1);

  // Same-origin browser style with charset parameter
  const sameOriginReadAll = await handleProfileRequest(
    new Request(`${ORIGIN}/api/profile/v1/agent/briefings/read-all`, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": jwt,
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
      },
    }),
    env,
  );
  assert.equal(sameOriginReadAll.status, 200);
  assert.equal(calls.markAllBriefingsRead, 2);

  const sameOriginMsg = await handleProfileRequest(
    new Request(`${ORIGIN}/api/profile/v1/agent/messages`, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": jwt,
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({ text: "hello from same-origin" }),
    }),
    env,
  );
  assert.equal(sameOriginMsg.status, 200);
  assert.equal(calls.agentFetch, 2);

  // Sec-Fetch-Site: none (direct/bookmark) without Origin
  const fetchSiteNoneMsg = await handleProfileRequest(
    new Request(`${ORIGIN}/api/profile/v1/agent/abort`, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": jwt,
        "sec-fetch-site": "none",
        "content-type": "application/json",
      },
      body: JSON.stringify({ operationId: "op_123" }),
    }),
    env,
  );
  assert.equal(fetchSiteNoneMsg.status, 200);
  assert.equal(calls.abortTurn, 1);
});
