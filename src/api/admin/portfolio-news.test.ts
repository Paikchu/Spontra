import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type { PortfolioNewsStatus } from "../../agents/user/portfolio-risk/contract.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { createAdminSession } from "./auth.ts";
import { handleAdminGatewayRequest } from "./gateway.ts";
import { handlePortfolioAdminRequest } from "./portfolio.ts";
import { handleResearchAdminRequest } from "./research.ts";
import { PROFILE_HOST } from "../../lib/site.ts";

const origin = "https://admin.example.test";
const issuer = "https://access.example.test";
const audience = "local-admin";
const owner = "owner@example.test";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const kid = "local-test-key";

function assertion(email?: string) {
  const encode = (object: object) => Buffer.from(JSON.stringify(object)).toString("base64url");
  const header = encode({ alg: "RS256", kid });
  const claims = encode({ iss: issuer, aud: [audience], email, exp: Math.floor(Date.now() / 1000) + 300 });
  const data = `${header}.${claims}`;
  return `${data}.${sign("sha256", Buffer.from(data), privateKey).toString("base64url")}`;
}

function fixture(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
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
    ACCESS_TEAM_DOMAIN: issuer,
    ACCESS_AUD: audience,
    PORTFOLIO_OWNER_EMAIL: owner,
    SNAPTRADE_CLIENT_ID: "local-only",
    SNAPTRADE_CONSUMER_KEY: "local-only",
    DB: { prepare },
  } as unknown as AnalysisEnv;
  const certs: typeof fetch = async url => {
    assert.equal(String(url), `${issuer}/cdn-cgi/access/certs`);
    return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid }] });
  };
  const token = assertion(owner.toUpperCase());
  const request = (method = "GET", body?: object, headers: Record<string, string> = {}) => {
    const route = method === "POST" ? "news/run" : "news";
    return handleAdminGatewayRequest(new Request(`${origin}/api/admin/portfolio/${route}`, {
      method,
      headers: { origin, "cf-access-jwt-assertion": token, ...headers },
      body: body ? JSON.stringify(body) : undefined,
    }), env, handlePortfolioAdminRequest, certs);
  };
  return { env, request, certs };
}

test("the account origin accepts only the owner profile assertion and never exposes other admin routes", async t => {
  const { env, certs } = fixture(t);
  env.PROFILE_ACCESS_AUD = audience;
  env.ACCESS_AUD = "separate-admin-audience";
  const site = `https://${PROFILE_HOST}`;
  const fetchNews = (route: string, email = owner, method = "GET", origin = site) =>
    handleAdminGatewayRequest(new Request(`${site}/api/admin/${route}`, {
      method, headers: { origin, "cf-access-jwt-assertion": assertion(email) },
      body: method === "PUT" ? JSON.stringify({ enabled: true }) : undefined,
    }), env, handlePortfolioAdminRequest, certs);
  assert.equal((await fetchNews("portfolio/news")).status, 200);
  assert.equal((await fetchNews("portfolio/news", owner, "PUT")).status, 200);
  assert.equal((await fetchNews("portfolio/news/run", owner, "POST")).status, 200);
  assert.equal((await fetchNews("portfolio/news", owner, "PUT", "https://wrong.example.org")).status, 403);
  assert.equal((await fetchNews("portfolio/news", "other@example.test")).status, 403);
  for (const route of ["portfolio/dashboard", "research/runs", "portfolio/news/extra", "ai/providers"]) {
    assert.equal((await fetchNews(route)).status, 404);
  }
  assert.equal(env.ACCESS_AUD, "separate-admin-audience");
  delete env.PROFILE_ACCESS_AUD;
  assert.equal((await fetchNews("portfolio/news")).status, 503);
});

test("news requires both Access configuration and a configured portfolio owner", async t => {
  const { env, request } = fixture(t);
  delete env.ACCESS_AUD;
  assert.equal((await request()).status, 503);
  env.ACCESS_AUD = audience;
  delete env.PORTFOLIO_OWNER_EMAIL;
  assert.equal((await request("PUT", { enabled: true })).status, 503);
});

test("only the verified Access email controls news reads, changes and manual runs", async t => {
  const { request } = fixture(t);
  const claimedOwner = { "cf-access-authenticated-user-email": owner };
  for (const [token, expected] of [["", 401], [assertion(), 403], [assertion("other@example.test"), 403]] as const) {
    const headers = { ...claimedOwner, "cf-access-jwt-assertion": token };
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
  const { env, certs } = fixture(t);
  const lead = { ticker: "DEMO", title: "Factory update", url: "https://example.org/news", publishedAt: "2025-01-01T00:00:00Z" };
  const refs = [{ kind: "text", label: "news", content: JSON.stringify(lead) }];
  await env.DB!.prepare(`INSERT INTO research_runs
    (run_id, skill_id, skill_version, trigger_mode, subject_key, ticker, objective, status, created_at, updated_at, reference_inputs_json)
    VALUES ('event', 'news', 1, 'auto', 'news:DEMO:story', 'DEMO', '核对公告', 'failed', '2025-01-01', '2025-01-01', ?)`)
    .bind(JSON.stringify(refs)).run();
  const view = (email?: string) => (path: string, method = "GET") =>
    handleAdminGatewayRequest(new Request(`${origin}/api/admin/research/runs${path}`, {
      method, headers: { origin, "cf-access-jwt-assertion": assertion(email), "cf-access-authenticated-user-email": owner },
    }), env, handleResearchAdminRequest, certs);
  for (const read of [view(), view("other@example.test")]) {
    assert.deepEqual(await (await read("?skill=news")).json(), { runs: [] });
    assert.equal((await read("/event")).status, 404);
    assert.equal((await read("/event/retry", "POST")).status, 404);
  }
  const read = view(owner.toUpperCase());
  const listed = await (await read("?skill=news")).json() as { runs: { runId: string }[] };
  assert.deepEqual(listed.runs.map(r => r.runId), ["event"]);
  assert.equal((await read("/event")).status, 200);
  assert.equal((await read("/event/start", "POST")).status, 409);
  // No engine is bound in this fixture. Inspect the standalone retry before any model is called.
  await read("/event/retry", "POST");
  const manual = await env.DB!.prepare("SELECT parent_run_id FROM research_runs WHERE trigger_mode='admin'").first();
  assert.ok(manual);
  assert.equal(manual.parent_run_id, null);
  delete env.PORTFOLIO_OWNER_EMAIL;
  assert.equal((await read("/event")).status, 404);
});
