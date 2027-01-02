import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type { AnalysisEnv } from "../../operations.ts";
import { signAccessToken } from "../../foundation/auth/index.ts";
import { handleAdminGatewayRequest } from "./gateway.ts";
import { handleResearchAdminRequest } from "./research.ts";

function fixture(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const migration = readFileSync(new URL("../../../migrations/0089_research_agent_v2.sql", import.meta.url), "utf8");
  db.exec(readFileSync(new URL("../../../migrations/0068_app_profiles.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../../../migrations/0106_google_auth.sql", import.meta.url), "utf8"));
  db.exec(migration.split("-- Drop retired legacy")[0]);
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
    run: async () => db.prepare(sql).run(...args),
  });
  const sessionSecret = "local-auth-secret-0123456789";
  const env = {
    REPORT_ADMIN_PASSWORD: "local-only",
    AUTH_SESSION_SECRET: sessionSecret,
    ADMIN_ALLOWED_EMAILS: "admin@example.test",
    DB: { prepare, batch: (statements: { run(): Promise<unknown> }[]) => Promise.all(statements.map(s => s.run())) },
    SEC_FILINGS: { get: async (key: string) => ({ text: async () => `# ${key}` }) },
  } as unknown as AnalysisEnv;
  const origin = "https://example.test";
  const request = async (route: string, method = "GET", body?: object) => {
    const { token } = await signAccessToken(sessionSecret, { sub: "admin-1", email: "admin@example.test", sid: "ses_1" });
    return handleAdminGatewayRequest(new Request(`${origin}/api/admin/research/${route}`, {
      method, headers: { origin, authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined,
    }), env, handleResearchAdminRequest);
  };
  return { db, request };
}

test("expectations settings use the registered skill through both Admin route checks", async t => {
  const { request } = fixture(t);
  const updated = await request("skills/expectations", "PUT", { defaultObjective: "只研究市场预期" });
  assert.equal(updated.status, 200);
  const { skills } = await (await request("skills")).json() as { skills: { skillId: string; defaultObjective: string }[] };
  assert.deepEqual(skills.filter(s => s.defaultObjective === "只研究市场预期").map(s => s.skillId), ["expectations"]);
  assert.equal((await request("skills/not-registered", "PUT", {})).status, 404);
  assert.equal((await request("runs", "POST", { skillId: "not-registered", ticker: "TEST" })).status, 400);
});

test("manual launch reuses only the matching ticker-scoped expectations run and filters by skill", async t => {
  const { db, request } = fixture(t);
  for (const [id, skill, ticker] of [["run1", "business", "TEST.A"], ["run2", "earnings", "TEST.A"],
    ["run3", "expectations", "TEST.A"], ["run4", "expectations", "OTHER"]]) {
    db.prepare(`INSERT INTO research_runs
      (run_id, skill_id, skill_version, trigger_mode, subject_key, ticker, objective, status, created_at, updated_at)
      VALUES (?, ?, 1, 'admin', ?, ?, 'test', 'planning', '2026-12-20', '2026-12-20')`)
      .run(id, skill, `${skill}:${ticker}`, ticker);
  }
  const created = await request("runs", "POST", { skillId: "expectations", ticker: "test-a", accessionNumber: "ignored" });
  assert.equal(created.status, 200);
  const { run, reused } = await created.json() as { run: { runId: string; subjectKey: string }; reused: boolean };
  assert.equal(reused, true);
  assert.equal(run.runId, "run3");
  assert.equal(run.subjectKey, "expectations:TEST.A");
  const { runs } = await (await request("runs?skill=expectations&ticker=test-a")).json() as { runs: { runId: string }[] };
  assert.deepEqual(runs.map(r => r.runId), ["run3"]);
  assert.equal((await request("runs?skill=typo")).status, 400);
  assert.equal((await request("runs", "POST", { skillId: "expectations", ticker: "" })).status, 400);
});

test("the Admin reader isolates current and historical expectations versions from business reports", async t => {
  const { db, request } = fixture(t);
  for (const [id, skill, version] of [["p1", "expectations", 1], ["p2", "expectations", 2], ["other", "business", 1]] as const) {
    const subject = `${skill}:TEST`;
    db.prepare(`INSERT INTO research_publications
      (publication_id, subject_key, skill_id, ticker, version_number, run_id, title, summary, toc_json,
       body_r2_key, content_sha256, data_as_of, published_at)
      VALUES (?, ?, ?, 'TEST', ?, 'run', 'report', 'summary', '[]', ?, 'test', '2026-12-20', '2026-12-20')`)
      .run(id, subject, skill, version, id);
    db.prepare(`INSERT OR REPLACE INTO research_current_publications
      (subject_key, skill_id, ticker, publication_id, version_number, published_at, updated_at)
      VALUES (?, ?, 'TEST', ?, ?, '2026-12-20', '2026-12-20')`).run(subject, skill, id, version);
  }
  const { publications } = await (await request("publications?skill=expectations&ticker=test")).json() as {
    publications: { publicationId: string }[];
  };
  assert.deepEqual(publications.map(p => p.publicationId), ["p2"]);
  for (const [ref, id] of [["expectations%3ATEST", "p2"], ["expectations:TEST?version=1", "p1"], ["p2?version=1", "p1"]]) {
    const result = await request(`publications/${ref}`);
    assert.equal(result.status, 200);
    const item = await result.json() as { skillId: string; bodyMarkdown: string };
    assert.equal(item.skillId, "expectations");
    assert.equal(item.bodyMarkdown, `# ${id}`);
  }
  assert.equal((await request("publications?skill=unknown")).status, 400);
  assert.equal((await request("publications/expectations%3AOTHER")).status, 404);
});

test("Admin gateway allows POST /api/admin/research/runs/:runId/steer and forwards to backend", async t => {
  const { request } = fixture(t);
  const res = await request("runs/missing-run/steer", "POST", { instruction: "请重点核对云业务毛利率" });
  // Gateway permits the route and reaches the research backend (404 run not found from backend, not gateway 404).
  const body = await res.json() as { error?: string };
  assert.equal(res.status, 404);
  assert.notEqual(body.error, "Not found");
});
