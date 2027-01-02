import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type { PortfolioNewsStatus } from "../../agents/user/portfolio-risk/contract.ts";
import { SESSION_COOKIE_NAME, createSession, signAccessToken } from "../../foundation/auth/index.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { createAdminSession } from "./auth.ts";
import { handleAdminGatewayRequest } from "./gateway.ts";
import { handlePortfolioAdminRequest } from "./portfolio.ts";
import { handleResearchAdminRequest } from "./research.ts";
import { PROFILE_HOST } from "../../lib/site.ts";

const origin = "https://admin.example.test";
const sessionSecret = "test-session-secret-0123456789";
const owner = "owner@example.test";
const nonAdminUser = "user@example.test";

async function bearerFor(email?: string, secret = sessionSecret) {
  if (!email) return "";
  const normalized = email.toLowerCase();
  const { token } = await signAccessToken(secret, { sub: `sub:${normalized}`, email: normalized, sid: `ses_${normalized}` });
  return token;
}

function fixture(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(readFileSync(new URL("../../../migrations/0068_app_profiles.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../../../migrations/0106_google_auth.sql", import.meta.url), "utf8"));
  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 3600_000).toISOString();
  for (const email of [owner, nonAdminUser, "outsider@example.test", "other@example.test"]) {
    const normalized = email.toLowerCase();
    const sub = `sub:${normalized}`;
    const sid = `ses_${normalized}`;
    db.prepare("INSERT INTO app_profiles (id, email, display_name, created_at) VALUES (?, ?, '', ?)").run(sub, normalized, nowIso);
    db.prepare(
      `INSERT INTO auth_sessions (session_id, user_id, email, client_type, refresh_token_hash, created_at, last_used_at, expires_at)
       VALUES (?, ?, ?, 'ios', ?, ?, ?, ?)`,
    ).run(sid, sub, normalized, `hash_${sid}`, nowIso, nowIso, expiresAt);
  }
  for (const name of ["0079_portfolio_cache", "0089_research_agent_v2", "0091_portfolio_news", "0099_news_research"]) {
    db.exec(readFileSync(new URL(`../../../migrations/${name}.sql`, import.meta.url), "utf8").split("-- Drop retired legacy")[0]);
  }
  const prepare = (sql: string, args: SQLInputValue[] = []) => ({
    bind: (...values: SQLInputValue[]) => prepare(sql, values),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: db.prepare(sql).run(...args) }),
  });
  const env = {
    REPORT_ADMIN_PASSWORD: "local-only",
    AUTH_SESSION_SECRET: sessionSecret,
    AUTH_ALLOWED_EMAILS: `${owner},${nonAdminUser}`,
    ADMIN_ALLOWED_EMAILS: owner,
    PORTFOLIO_OWNER_EMAIL: owner,
    SNAPTRADE_CLIENT_ID: "local-only",
    SNAPTRADE_CONSUMER_KEY: "local-only",
    DB: { prepare },
  } as unknown as AnalysisEnv;
  const request = async (method = "GET", body?: object, headers: Record<string, string> = {}) => {
    const route = method === "POST" ? "news/run" : "news";
    const token = await bearerFor(owner.toUpperCase());
    return handleAdminGatewayRequest(new Request(`${origin}/api/admin/portfolio/${route}`, {
      method,
      headers: { origin, authorization: `Bearer ${token}`, ...headers },
      body: body ? JSON.stringify(body) : undefined,
    }), env, handlePortfolioAdminRequest);
  };
  return { env, db, request };
}

test("the account origin accepts only the owner session and never exposes other admin routes", async t => {
  const { env, db } = fixture(t);
  const site = `https://${PROFILE_HOST}`;
  const fetchNews = async (route: string, email = owner, method = "GET", reqOrigin = site) => {
    const token = await bearerFor(email);
    return handleAdminGatewayRequest(new Request(`${site}/api/admin/${route}`, {
      method,
      headers: { origin: reqOrigin, authorization: `Bearer ${token}` },
      body: method === "PUT" ? JSON.stringify({ enabled: true }) : undefined,
    }), env, handlePortfolioAdminRequest);
  };
  assert.equal((await fetchNews("portfolio/news")).status, 200);
  assert.equal((await fetchNews("portfolio/news", owner, "PUT")).status, 200);
  assert.equal((await fetchNews("portfolio/news/run", owner, "POST")).status, 200);
  assert.equal((await fetchNews("portfolio/news", owner, "PUT", "https://wrong.example.org")).status, 403);
  assert.equal((await fetchNews("portfolio/news", nonAdminUser)).status, 403);
  assert.equal((await fetchNews("portfolio/news", "outsider@example.test")).status, 403);

  // Web session cookie works on PROFILE_HOST too
  db.prepare("INSERT INTO app_profiles (id, email, display_name, created_at) VALUES ('owner-id', ?, '', '2026-12-30')").run(owner);
  const webSession = await createSession(env.DB!, { userId: "owner-id", email: owner, clientType: "web" });
  const cookieRes = await handleAdminGatewayRequest(
    new Request(`${site}/api/admin/portfolio/news`, {
      method: "GET",
      headers: { cookie: `${SESSION_COOKIE_NAME}=${webSession.refreshToken}` },
    }),
    env,
    handlePortfolioAdminRequest,
  );
  assert.equal(cookieRes.status, 200);

  for (const route of ["portfolio/dashboard", "research/runs", "portfolio/news/extra", "ai/providers"]) {
    assert.equal((await fetchNews(route)).status, 404);
  }
});

test("news requires both auth configuration and a configured portfolio owner", async t => {
  const { env, request } = fixture(t);
  delete env.AUTH_SESSION_SECRET;
  assert.equal((await request()).status, 503);
  env.AUTH_SESSION_SECRET = sessionSecret;
  delete env.PORTFOLIO_OWNER_EMAIL;
  assert.equal((await request("PUT", { enabled: true })).status, 503);
});

test("only the verified owner email controls news reads, changes and manual runs", async t => {
  const { request } = fixture(t);
  const spoofedHeader = { "cf-access-authenticated-user-email": owner };
  const cases = [
    ["", 401],
    [await bearerFor(nonAdminUser), 403],
    [await bearerFor("other@example.test"), 403],
  ] as const;
  for (const [token, expected] of cases) {
    const headers: Record<string, string> = {
      ...spoofedHeader,
      authorization: token ? `Bearer ${token}` : "",
    };
    assert.equal((await request("GET", undefined, headers)).status, expected);
    assert.equal((await request("PUT", { enabled: true }, headers)).status, expected);
    assert.equal((await request("POST", undefined, headers)).status, expected);
  }
});

test("a legacy admin session cannot access news directly outside the owner gateway", async t => {
  const { env } = fixture(t);
  const token = await createAdminSession(env.REPORT_ADMIN_PASSWORD!);
  for (const [method, route] of [["GET", "news"], ["PUT", "news"], ["POST", "news/run"]]) {
    const request = new Request(`${origin}/admin/portfolio/${route}`, {
      method,
      headers: { origin, authorization: `Bearer ${token}` },
      body: method === "PUT" ? JSON.stringify({ enabled: true }) : undefined,
    });
    assert.equal((await handlePortfolioAdminRequest(request, env)).status, 403);
  }
});

test("news rejects cross-origin writes and non-boolean settings without enabling monitoring", async t => {
  const { request } = fixture(t);
  const other = { origin: "https://other.example.test" };
  assert.equal((await request("PUT", { enabled: true }, other)).status, 403);
  assert.equal((await request("POST", undefined, other)).status, 403);
  for (const enabled of ["true", 1, null, undefined]) {
    assert.equal((await request("PUT", { enabled })).status, 400);
  }
  assert.equal((await request("POST")).status, 409);
});

test("the owner can enable, run and pause news, with missing snapshots reported as a failure", async t => {
  const { request } = fixture(t);
  const status = async (method = "GET", body?: object) => {
    const response = await request(method, body);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    return await response.json() as PortfolioNewsStatus;
  };
  assert.equal((await status()).state, "disabled");
  assert.equal((await request("POST")).status, 409);
  assert.equal((await status("PUT", { enabled: true })).state, "waiting");
  assert.equal((await status()).enabled, true);
  const checked = await status("POST");
  assert.equal(checked.state, "error");
  assert.match(checked.message, /持仓/);
  assert.ok(checked.checkedAt);
  assert.equal(checked.checkedCount, 0);
  assert.deepEqual(checked.items, []);
  assert.deepEqual(await status(), checked);
  assert.equal((await status("PUT", { enabled: false })).enabled, false);
  assert.equal((await request("POST")).status, 409);
});

test("only verified owners can see or retry news created by portfolio monitoring in Research Admin", async t => {
  const { env } = fixture(t);
  env.ADMIN_ALLOWED_EMAILS = `${owner},other@example.test`;
  const lead = { ticker: "DEMO", title: "Factory update", url: "https://example.org/news", publishedAt: "2025-01-01T00:00:00Z" };
  const refs = [{ kind: "text", label: "news", content: JSON.stringify(lead) }];
  await env.DB!.prepare(`INSERT INTO research_runs
    (run_id, skill_id, skill_version, trigger_mode, subject_key, ticker, objective, status, created_at, updated_at, reference_inputs_json)
    VALUES ('event', 'news', 1, 'auto', 'news:DEMO:story', 'DEMO', '核对公告', 'failed', '2025-01-01', '2025-01-01', ?)`)
    .bind(JSON.stringify(refs)).run();
  const view = (email: string) => async (path: string, method = "GET") => {
    const token = await bearerFor(email);
    return handleAdminGatewayRequest(new Request(`${origin}/api/admin/research/runs${path}`, {
      method,
      headers: { origin, authorization: `Bearer ${token}`, "cf-access-authenticated-user-email": owner },
    }), env, handleResearchAdminRequest);
  };
  const readOther = view("other@example.test");
  assert.deepEqual(await (await readOther("?skill=news")).json(), { runs: [] });
  assert.equal((await readOther("/event")).status, 404);
  assert.equal((await readOther("/event/retry", "POST")).status, 404);

  const read = view(owner.toUpperCase());
  const listed = await (await read("?skill=news")).json() as { runs: { runId: string }[] };
  assert.deepEqual(listed.runs.map(r => r.runId), ["event"]);
  assert.equal((await read("/event")).status, 200);
  assert.equal((await read("/event/start", "POST")).status, 409);
  await read("/event/retry", "POST");
  const manual = await env.DB!.prepare("SELECT parent_run_id FROM research_runs WHERE trigger_mode='admin'").first();
  assert.ok(manual);
  assert.equal(manual.parent_run_id, null);
  delete env.PORTFOLIO_OWNER_EMAIL;
  assert.equal((await read("/event")).status, 404);
});
