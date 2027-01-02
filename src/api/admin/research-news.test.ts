import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { publishMarkdownReport, RESEARCH_REPORT_SKILL_IDS, type NewsFinding, type ResearchSkillConfig } from "../../agents/research/index.ts";
import { signAccessToken } from "../../foundation/auth/index.ts";
import { sha256 } from "../../lib/sha256.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { createAdminSession } from "./auth.ts";
import { handleAdminGatewayRequest } from "./gateway.ts";
import { handleResearchAdminRequest } from "./research.ts";

function fixture(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const migration = (name: string) => readFileSync(new URL(`../../../migrations/${name}.sql`, import.meta.url), "utf8");
  db.exec(migration("0068_app_profiles"));
  db.exec(migration("0106_google_auth"));
  db.exec(migration("0089_research_agent_v2").split("-- Drop retired legacy")[0]);
  db.exec(migration("0091_portfolio_news"));
  db.exec(migration("0099_news_research"));
  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 3600_000).toISOString();
  db.prepare("INSERT INTO app_profiles (id, email, display_name, created_at) VALUES ('admin-1', 'admin@example.test', '', ?)").run(nowIso);
  db.prepare(
    `INSERT INTO auth_sessions (session_id, user_id, email, client_type, refresh_token_hash, created_at, last_used_at, expires_at)
     VALUES ('ses_1', 'admin-1', 'admin@example.test', 'ios', 'hash_ses_1', ?, ?, ?)`,
  ).run(nowIso, nowIso, expiresAt);
  const prepare = (sql: string, args: SQLInputValue[] = []) => ({
    bind: (...values: SQLInputValue[]) => prepare(sql, values),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: db.prepare(sql).run(...args) }),
  });
  const sessionSecret = "local-auth-secret-0123456789";
  const env = {
    REPORT_ADMIN_PASSWORD: "local",
    AUTH_SESSION_SECRET: sessionSecret,
    ADMIN_ALLOWED_EMAILS: "admin@example.test",
    DB: { prepare, batch: (stmts: { run(): Promise<unknown> }[]) => Promise.all(stmts.map(s => s.run())) },
  } as unknown as AnalysisEnv;
  const origin = "https://example.test";
  const request = async (path: string, method = "GET", body?: object) => {
    const { token } = await signAccessToken(sessionSecret, { sub: "admin-1", email: "admin@example.test", sid: "ses_1" });
    return handleAdminGatewayRequest(new Request(`${origin}/api/admin/research/${path}`, {
      method, headers: { origin, authorization: `Bearer ${token}` }, body: body && JSON.stringify(body),
    }), env, handleResearchAdminRequest);
  };
  return { db, env, request };
}

const news = {
  title: "New public contract", url: "https://news.example.org/story",
  publishedAt: "2025-12-15T14:30:00Z", summary: "Terms pending",
};

test("admin can edit and reset news separately from public research reports", async t => {
  const { request } = fixture(t);
  const initial = await (await request("skills")).json() as { skills: ResearchSkillConfig[] };
  const config = initial.skills.find(s => s.skillId === "news");
  assert.equal(config?.displayName, "新闻调研");
  const custom = await (await request("skills/news", "PUT", { defaultObjective: "核对订单金额", reasoningEffort: "low" }))
    .json() as { skill: ResearchSkillConfig };
  assert.equal(custom.skill.defaultObjective, "核对订单金额");
  assert.equal(custom.skill.maxTokens, 48_000);
  assert.equal(custom.skill.reasoningEffort, "low");
  const reset = await (await request("skills/news", "PUT", { resetToDefault: true })).json() as { skill: ResearchSkillConfig };
  assert.equal(reset.skill.defaultObjective, config?.defaultObjective);
  assert.equal(reset.skill.version, custom.skill.version + 1);
  assert.equal((await request("publications?skill=news")).status, 400);
});

test("news cannot enter report publication, version lists or the public report reader", async t => {
  const { db, env, request } = fixture(t);
  const rejected = await publishMarkdownReport(env, {
    skillId: "news", subjectKey: "news:DEMO:story", ticker: "DEMO", accessionNumber: null,
    runId: "demo", dataAsOf: news.publishedAt, rawMarkdown: "# 假设的公开长报告",
  });
  assert.ok(!rejected.ok && rejected.reason.includes("新闻调研"));
  assert.equal(db.prepare("SELECT count(*) AS n FROM research_publications").get()?.n, 0);
  db.exec(`INSERT INTO research_publications VALUES
    ('private','news:DEMO:story','news','DEMO',NULL,1,'demo','title','summary','[]','test.md',NULL,'hash','date','date')`);
  assert.deepEqual(await (await request("publications?includeVersions=1")).json(), { publications: [] });
  assert.equal((await request("publications/private")).status, 404);
});

test("manual news launches require a valid single public event, exclude plan approval and surface shared results", async t => {
  const { db, request } = fixture(t);
  const create = (body: object) => request("runs", "POST", { ticker: "demo", skillId: "news", ...body });
  for (const invalid of [{}, { news, pauseForPlanApproval: true }, { news: { ...news, ticker: "OTHER" } },
    { news: { ...news, url: "https://localhost/story" } }, { news: { ...news, title: " " } },
    { news: { ...news, publishedAt: "2099-12-15T00:00:00Z" } }]) {
    assert.equal((await create(invalid)).status, 400);
  }
  assert.equal(db.prepare("SELECT count(*) AS n FROM research_runs").get()?.n, 0);
  const id = "res_news_DEMO_event";
  const subject = "manual:news:DEMO:" + await sha256(news.url);
  const at = new Date().toISOString();
  db.prepare(`INSERT INTO research_runs (run_id, skill_id, skill_version, trigger_mode, subject_key, ticker, objective, status, created_at, updated_at)
    VALUES (?, 'news', 1, 'admin', ?, 'DEMO', '核对公告', 'planning', ?, ?)`).run(id, subject, at, at);
  const active = await create({ news });
  assert.equal(active.status, 200);
  const result = await active.json() as { reused: boolean; run: { runId: string } };
  assert.ok(result.reused);
  assert.equal(result.run.runId, id);
  assert.equal((await request("runs/" + id + "/retry", "POST")).status, 409);
  assert.equal((await request("runs/" + id + "/start", "POST")).status, 409);
  const refs = [{ kind: "text", label: "news", content: JSON.stringify({ ...news, ticker: "DEMO" }) }];
  db.prepare(`INSERT INTO research_runs (run_id, skill_id, skill_version, trigger_mode, subject_key, ticker, objective,
    status, created_at, updated_at, reference_inputs_json) VALUES ('failed', 'news', 1, 'admin', ?, 'DEMO', '核对公告', 'failed', ?, ?, ?)`)
    .run(subject, at, at, JSON.stringify(refs));
  const retry = await request("runs/failed/retry", "POST");
  assert.equal(retry.status, 202);
  const retried = await retry.json() as { reused: boolean; run: { runId: string; triggerMode: string } };
  assert.ok(retried.reused);
  assert.equal(retried.run.runId, id);
  assert.equal(retried.run.triggerMode, "admin");
  const finding: NewsFinding = {
    ticker: "DEMO", title: "新合同", severity: "watch", summary: "据媒体报道，合同金额待公布。",
    eventKey: "event", publishedAt: news.publishedAt, sourceUrl: news.url, impact: "交付节奏取决于正式条款。",
    research: { verdict: "reported", watchFor: "关注正式合同公告。", sources: [
      { kind: "media", title: news.title, url: news.url, publishedAt: news.publishedAt, quote: "" },
    ] },
  };
  db.prepare("INSERT INTO research_news_results VALUES (?, ?, ?, ?)").run(id, subject, JSON.stringify(finding), at);
  db.prepare("UPDATE research_runs SET status='completed' WHERE run_id=?").run(id);
  const detail = await (await request("runs/" + id)).json() as { newsResult: NewsFinding };
  assert.deepEqual(detail.newsResult, finding);
  assert.equal((await request("runs/" + id + "/cancel", "POST")).status, 409);
  assert.equal((await request("runs/" + id + "/retry", "POST")).status, 409);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM research_publications").get()?.n, 0);
});

test("ordinary Admin access excludes monitored news before pagination and preserves every other skill", async t => {
  const { db, env, request } = fixture(t);
  env.PORTFOLIO_OWNER_EMAIL = "owner@example.test";
  const insert = db.prepare(`INSERT INTO research_runs
    (run_id, skill_id, skill_version, trigger_mode, subject_key, ticker, objective, status, created_at, updated_at)
    VALUES (?, ?, 1, ?, ?, 'DEMO', '核对公告', 'failed', ?, ?)`);
  for (const skill of RESEARCH_REPORT_SKILL_IDS) insert.run(skill, skill, "auto", skill, "2025-01-01", "2025-01-01");
  insert.run("manual", "news", "admin", "manual:story", "2025-01-02", "2025-01-02");
  insert.run("opaque", "news", "auto", "private:story", "2025-01-03", "2025-01-03");
  const ids = async (query: string) => {
    const response = await request("runs" + query);
    assert.equal(response.status, 200);
    const { runs } = await response.json() as { runs: { runId: string }[] };
    return runs.map(row => row.runId);
  };
  assert.deepEqual((await ids("")).sort(), [...RESEARCH_REPORT_SKILL_IDS, "manual"].sort());
  assert.deepEqual(await ids("?skill=news&status=failed&ticker=DEMO&limit=1"), ["manual"]);
  for (const id of [...RESEARCH_REPORT_SKILL_IDS, "manual"]) {
    assert.equal((await request("runs/" + id)).status, 200);
  }
  const missing = await (await request("runs/missing")).json();
  for (const [suffix, method] of [["", "GET"], ["/plan", "PATCH"], ["/start", "POST"], ["/cancel", "POST"], ["/retry", "POST"]]) {
    const response = await request("runs/opaque" + suffix, method);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), missing);
  }
  const token = await createAdminSession(env.REPORT_ADMIN_PASSWORD!);
  const legacy = new Request("https://example.test/admin/research/runs/opaque", {
    headers: { authorization: "Bearer " + token, "cf-access-authenticated-user-email": env.PORTFOLIO_OWNER_EMAIL },
  });
  assert.equal((await handleResearchAdminRequest(legacy, env)).status, 404);
});
