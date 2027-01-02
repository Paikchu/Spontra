import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as modules from "node:module";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import { signAccessToken } from "../../foundation/auth/index.ts";
import {
  AI_CONSENT_REQUIRED_CODE,
  CURRENT_AI_CONSENT_DISCLOSURE_VERSION,
} from "../../foundation/user-profile/index.ts";

const agentsStub = "data:text/javascript," + encodeURIComponent(`
  export async function getAgentByName(namespace, name) {
    return namespace.get(namespace.idFromName(name));
  }
  export class Agent {}
  export class WorkerEntrypoint {}
  export class RpcTarget {}
  export class DurableObject {}
`);
const hooks = modules.registerHooks?.({
  resolve: (id, ctx, next) =>
    id === "agents" || id === "cloudflare:workers" ? { shortCircuit: true, url: agentsStub } : next(id, ctx),
});
const { handleProfileRequest } = await import("./profile-router.ts");

function createTestD1(sql: DatabaseSync): D1Database {
  return {
    prepare(query: string) {
      const stmt = sql.prepare(query);
      const wrap = (params: SQLInputValue[]) => ({
        run: async () => ({ meta: stmt.run(...params) }),
        all: async () => ({ results: stmt.all(...params) }),
        first: async <T = Record<string, unknown>>() => (stmt.get(...params) as T | undefined) ?? null,
      });
      return {
        ...wrap([]),
        bind: (...params: SQLInputValue[]) => wrap(params),
      };
    },
    batch: async (stmts: Array<{ all(): Promise<unknown> }>) => Promise.all(stmts.map((s) => s.all())),
  } as unknown as D1Database;
}

test("AI consent defaults to denied, blocks interactive AI routes with 403, persists grant/revocation, and preserves read-only portfolio access", async (t) => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => {
    hooks?.deregister();
    sql.close();
  });

  sql.exec(readFileSync(new URL("../../../migrations/0068_app_profiles.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("../../../migrations/0077_portfolio_snaptrade.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("../../../migrations/0079_portfolio_cache.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("../../../migrations/0081_user_agent_subscribers.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("../../../migrations/0094_macro_push_devices.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("../../../migrations/0097_portfolio_news_push.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("../../../migrations/0100_user_companion_system.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("../../../migrations/0111_user_ai_consent.sql", import.meta.url), "utf8"));
  sql.exec("CREATE TABLE IF NOT EXISTS research_current_publications (ticker TEXT, skill_id TEXT)");

  const db = createTestD1(sql);
  const secret = "test-session-secret-0123456789";
  const payload = { sub: "usr_ai_consent_1", email: "owner@test.invalid", sid: "ses_ai_1" };
  const { token } = await signAccessToken(secret, payload);

  let agentFetchCalls = 0;
  const fakeUserAgents = {
    idFromName: (name: string) => ({ toString: () => name }),
    get: () => ({
      fetch: async () => {
        agentFetchCalls += 1;
        return new Response("data: [DONE]\n\n", {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      },
    }),
  };

  const env = {
    DB: db,
    AUTH_SESSION_SECRET: secret,
    AUTH_ALLOWED_EMAILS: payload.email,
    PORTFOLIO_OWNER_EMAIL: payload.email,
    USER_AGENTS: fakeUserAgents as never,
  };

  const call = (path: string, method = "GET", body?: unknown) =>
    handleProfileRequest(
      new Request(`https://test.invalid${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      env,
    );

  // 1. Default profile state has consent denied.
  const initialRes = await call("/api/profile/v1", "GET");
  assert.equal(initialRes.status, 200);
  const initialProfile = (await initialRes.json()) as {
    aiConsent: {
      granted: boolean;
      active: boolean;
      disclosureVersion: string | null;
      requiredDisclosureVersion: string;
      grantedAt: string | null;
      revokedAt: string | null;
    };
  };
  assert.equal(initialProfile.aiConsent.granted, false);
  assert.equal(initialProfile.aiConsent.active, false);
  assert.equal(initialProfile.aiConsent.disclosureVersion, null);
  assert.equal(initialProfile.aiConsent.requiredDisclosureVersion, CURRENT_AI_CONSENT_DISCLOSURE_VERSION);
  assert.equal(initialProfile.aiConsent.grantedAt, null);
  assert.equal(initialProfile.aiConsent.revokedAt, null);

  // 2. Interactive chat fails closed with HTTP 403 and structured consent-required code.
  const chatBlockedRes = await call("/api/profile/v1/agent/messages", "POST", { text: "帮我分析持仓" });
  assert.equal(chatBlockedRes.status, 403);
  const chatBlockedBody = (await chatBlockedRes.json()) as { code: string; error: string; requiredDisclosureVersion: string };
  assert.equal(chatBlockedBody.code, AI_CONSENT_REQUIRED_CODE);
  assert.equal(chatBlockedBody.requiredDisclosureVersion, CURRENT_AI_CONSENT_DISCLOSURE_VERSION);
  assert.ok(chatBlockedBody.error.length > 0);
  assert.equal(agentFetchCalls, 0);

  // 3. Portfolio AI diagnosis fails closed with HTTP 403 before invoking any LLM.
  const diagBlockedRes = await call("/api/profile/v1/portfolio/diagnose", "POST");
  assert.equal(diagBlockedRes.status, 403);
  const diagBlockedBody = (await diagBlockedRes.json()) as { code: string };
  assert.equal(diagBlockedBody.code, AI_CONSENT_REQUIRED_CODE);

  // 4. Read-only portfolio endpoint remains functional without AI consent.
  const portfolioGetRes = await call("/api/profile/v1/portfolio", "GET");
  assert.equal(portfolioGetRes.status, 200);

  // 5. Reject stale disclosure version when granting consent.
  const staleRes = await call("/api/profile/v1/ai-consent", "PATCH", {
    granted: true,
    disclosureVersion: "1999-01-01-v0",
  });
  assert.equal(staleRes.status, 400);

  // 6. Granting consent persists record and unlocks chat endpoint.
  const grantRes = await call("/api/profile/v1/ai-consent", "PATCH", {
    granted: true,
    disclosureVersion: CURRENT_AI_CONSENT_DISCLOSURE_VERSION,
  });
  assert.equal(grantRes.status, 200);
  const grantedProfile = (await grantRes.json()) as { aiConsent: typeof initialProfile.aiConsent };
  assert.equal(grantedProfile.aiConsent.granted, true);
  assert.equal(grantedProfile.aiConsent.active, true);
  assert.equal(grantedProfile.aiConsent.disclosureVersion, CURRENT_AI_CONSENT_DISCLOSURE_VERSION);
  assert.ok(grantedProfile.aiConsent.grantedAt);
  assert.equal(grantedProfile.aiConsent.revokedAt, null);

  const chatAllowedRes = await call("/api/profile/v1/agent/messages", "POST", { text: "帮我分析持仓" });
  assert.equal(chatAllowedRes.status, 200);
  assert.equal(agentFetchCalls, 1);

  // 7. Revoking consent immediately blocks subsequent AI calls.
  const revokeRes = await call("/api/profile/v1/ai-consent", "PATCH", { granted: false });
  assert.equal(revokeRes.status, 200);
  const revokedProfile = (await revokeRes.json()) as { aiConsent: typeof initialProfile.aiConsent };
  assert.equal(revokedProfile.aiConsent.granted, false);
  assert.equal(revokedProfile.aiConsent.active, false);
  assert.ok(revokedProfile.aiConsent.grantedAt);
  assert.ok(revokedProfile.aiConsent.revokedAt);

  const chatAfterRevokeRes = await call("/api/profile/v1/agent/messages", "POST", { text: "再次提问" });
  assert.equal(chatAfterRevokeRes.status, 403);
  assert.equal(agentFetchCalls, 1);

  const diagAfterRevokeRes = await call("/api/profile/v1/portfolio/diagnose", "POST");
  assert.equal(diagAfterRevokeRes.status, 403);
});
