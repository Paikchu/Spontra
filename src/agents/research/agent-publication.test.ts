import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as modules from "node:module";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";

// Exercise the actual finalizer and SQL publication path. Only the Cloudflare
// base classes and external bindings need stand-ins in this Node test process.
const stub = "data:text/javascript,export class Agent{};export class PiHarness{};export class WorkerEntrypoint{};export class RpcTarget{};export class DurableObject{}";
const imports = ["agents", "agents/harness/pi", "cloudflare:workers"];
const hooks = modules.registerHooks?.({
  resolve: (id, ctx, next) => imports.includes(id) ? { shortCircuit: true, url: stub } : next(id, ctx),
});
if (!hooks) {
  // Node 22.13 predates synchronous loader hooks.
  modules.register("data:text/javascript," + encodeURIComponent(`export function resolve(id, ctx, next) {
    return ${JSON.stringify(imports)}.includes(id) ? { shortCircuit: true, url: ${JSON.stringify(stub)} } : next(id, ctx);
  }`));
}
const { ResearchAgent } = await import("./agent.ts");
hooks?.deregister();

function fixture(t: TestContext) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(readFileSync("migrations/0089_research_agent_v2.sql", "utf8").split("-- Drop retired")[0]!);
  sql.exec(readFileSync("migrations/0107_research_lifecycle_guards.sql", "utf8"));
  sql.exec(`
    CREATE TABLE pipeline_outbox(id TEXT, type TEXT, ticker TEXT, cik TEXT, task TEXT, detail TEXT, cause_id TEXT, created_at TEXT);
    CREATE TABLE research_state(k INTEGER, run_id TEXT, status TEXT, spec_json TEXT, stopped INTEGER, data_as_of TEXT,
      session_id TEXT, operation_id TEXT, progress_summary TEXT, updated_at INTEGER, skill_json TEXT,
      last_model_error TEXT, yield_repairs INTEGER DEFAULT 0, execution_started_at INTEGER,
      web_state_json TEXT DEFAULT '{}');
    CREATE TABLE research_journal(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE research_web_pages(id TEXT PRIMARY KEY, url TEXT NOT NULL, final_url TEXT NOT NULL, title TEXT NOT NULL,
      published_at TEXT, sha256 TEXT NOT NULL, r2_key TEXT, text TEXT NOT NULL, created_at INTEGER NOT NULL);
    INSERT INTO research_runs(run_id, skill_id, skill_version, trigger_mode, subject_key, ticker, objective, status, created_at, updated_at)
    VALUES ('run','expectations',1,'auto','expectations:TEST','TEST','study','running','2026-12-01','2026-12-01');
  `);
  const spec = { runId: "run", skillId: "expectations", subjectKey: "expectations:TEST", ticker: "TEST", accessionNumber: null };
  sql.prepare(
    "INSERT INTO research_state(k,run_id,status,spec_json,stopped,data_as_of,session_id,operation_id,progress_summary,updated_at,skill_json) VALUES(1,'run','running',?,0,'2026-12-01','session','op','',0,?)",
  ).run(JSON.stringify(spec), JSON.stringify({ skillId: "expectations" }));
  const fault = { r2: false, before: false, after: false, projection: false, interrupted: false, cancel: false, offline: false, invalid: false };
  const db = {
    prepare(query: string) {
      return { bind: (...values: SQLInputValue[]) => ({
        first: async () => {
          if (fault.offline) throw new Error("D1 unavailable");
          return sql.prepare(query).get(...values) ?? null;
        },
        run: async () => {
          if (fault.projection && query.includes("UPDATE research_runs") && (values.includes("completed") || query.includes("status = 'completed'"))) throw new Error("projection unavailable");
          return sql.prepare(query).run(...values);
        },
      }) };
    },
    async batch(statements: Array<{ run(): Promise<unknown> }>) {
      if (fault.before) throw new Error("before commit");
      sql.exec("BEGIN");
      try {
        for (const s of statements) await s.run();
        sql.exec("COMMIT");
      } catch (err) {
        try { sql.exec("ROLLBACK"); } catch { /* ignore */ }
        throw err;
      }
      if (fault.after) throw new Error("lost acknowledgement");
    },
  };
  const files = new Map<string, string>();
  const wakes = new Map<string, string>();
  let counter = 0;
  const markdown = "# Market expectations\n\n" + "Current price and operating expectations. ".repeat(20);
  const agent = Object.assign(Object.create(ResearchAgent.prototype), {
    env: { DB: db, SEC_FILINGS: {
      async put(key: string, text: string) {
        if (fault.r2) throw new Error("R2 unavailable");
        files.set(key, text);
        if (fault.cancel && key.endsWith(".md")) await agent.cancel();
      },
      get: async (key: string) => ({ text: async () => files.get(key) }),
    } },
    db: () => ({ exec: (q: string, ...args: SQLInputValue[]) => {
      const trimmed = q.trim().toUpperCase();
      if (trimmed.startsWith("SELECT") || trimmed.startsWith("PRAGMA") || /\bRETURNING\b/i.test(q)) {
        const rows = sql.prepare(q).all(...args);
        return { toArray: () => rows };
      }
      sql.prepare(q).run(...args);
      return { toArray: () => [] };
    } }),
    readState: () => sql.prepare("SELECT * FROM research_state WHERE k = 1").get(),
    schedule: async (_seconds: number, _method: string, payload: string) => {
      const id = String(++counter);
      wakes.set(id, payload);
      return { id };
    },
    cancelSchedule: async (id: string) => wakes.delete(id),
    getSchedules: () => Array.from(wakes.keys(), id => ({ id })),
    workspace: { fs: { readFile: async () => fault.invalid ? "# Too short" : markdown } },
    harness: {
      pending: async () => [],
      sessions: { get: () => ({ abort: async () => {}, wait: async () => fault.interrupted
        ? { status: "unanswered", reason: "aborted" } : { status: "done" } }) },
    },
  }) as InstanceType<typeof ResearchAgent>;
  const state = () => sql.prepare("SELECT status, publication_id, error_message FROM research_runs WHERE run_id='run'").get()!;
  const count = (table: string) => sql.prepare("SELECT count(*) AS n FROM " + table).get()!.n;
  return { agent, sql, files, fault, state, count, wakes, db };
}

test("ambiguous commit and cold writing state reconcile the run without another publication", async t => {
  const f = fixture(t);
  f.fault.after = true;
  await f.agent.recoverSession();
  const first = f.state();
  assert.equal(first.status, "completed");
  assert.ok(first.publication_id);
  f.sql.exec("UPDATE research_state SET status='writing', session_id=NULL; UPDATE research_runs SET status='writing', publication_id=NULL");
  f.fault.r2 = true;
  await f.agent.recoverSession();
  assert.deepEqual(f.state(), first);
  assert.equal(f.count("research_publications"), 1);
  assert.equal(f.count("pipeline_outbox"), 1);
  assert.equal(f.files.size, 1);
  assert.match([...f.files.keys()][0]!, /\.md$/);
});

test("an interrupted write without a receipt, a failed upload or transaction and an unanswered run never publish", async t => {
  for (const kind of ["writing", "r2", "before", "interrupted", "invalid"] as const) {
    const f = fixture(t);
    if (kind === "writing") f.sql.exec("UPDATE research_state SET status='writing'");
    else f.fault[kind] = true;
    await f.agent.recoverSession();
    assert.equal(f.state().status, "failed", kind);
    assert.equal(f.count("research_publications"), 0);
    assert.equal(f.count("pipeline_outbox"), 0);
    assert.equal(f.wakes.size, 0);
  }
});

test("projection repair after D1 recovery cannot repeat the publication batch", async t => {
  const f = fixture(t);
  // First verify an atomic batch failure rolls back cleanly without orphan publications.
  f.fault.projection = true;
  await f.agent.recoverSession();
  assert.equal(f.state().status, "failed");
  assert.equal(f.count("research_publications"), 0);
  assert.equal(f.count("pipeline_outbox"), 0);

  // Now simulate a committed publication whose D1 projection needs repair while D1 briefly goes offline.
  f.fault.projection = false;
  f.sql.exec("UPDATE research_state SET status='running'; UPDATE research_runs SET status='running', error_message=NULL");
  await f.agent.recoverSession();
  assert.equal(f.state().status, "completed");
  assert.equal(f.count("research_publications"), 1);
  assert.equal(f.count("pipeline_outbox"), 1);

  f.sql.exec("UPDATE research_state SET status='writing'; UPDATE research_runs SET status='writing', publication_id=NULL");
  f.fault.offline = true;
  await f.agent.recoverSession("run");
  assert.equal(f.wakes.size, 1);
  f.fault.offline = false;
  const [id, runId] = [...f.wakes.entries()][0]!;
  f.wakes.delete(id);
  await f.agent.recoverSession(runId);
  assert.equal(f.state().status, "completed");
  assert.equal(f.count("research_publications"), 1);
  assert.equal(f.count("pipeline_outbox"), 1);
  assert.equal(f.wakes.size, 0);
});

test("cancellation while R2 is writing prevents the subsequent D1 switch", async t => {
  const f = fixture(t);
  f.fault.cancel = true;
  await f.agent.recoverSession();
  await f.agent.recoverSession();
  assert.equal(f.state().status, "cancelled");
  assert.equal(f.count("research_publications"), 0);
  assert.equal(f.count("pipeline_outbox"), 0);
});

test("recovery ignores an older publication of the same subject", async t => {
  const f = fixture(t);
  await f.agent.recoverSession();
  const old = f.state().publication_id;
  f.sql.exec("UPDATE research_publications SET run_id='earlier'; UPDATE research_state SET status='writing'; UPDATE research_runs SET status='writing', publication_id=NULL");
  await f.agent.recoverSession();
  assert.equal(f.state().status, "failed");
  assert.equal(f.state().publication_id, null);
  assert.equal(f.sql.prepare("SELECT publication_id FROM research_current_publications").get()!.publication_id, old);
  assert.equal(f.count("pipeline_outbox"), 1);
});

test("earnings publishes atomically with watchdog protection and earnings card outbox on clean completion", async t => {
  const f = fixture(t);
  f.sql.prepare("UPDATE research_runs SET skill_id='earnings', subject_key='earnings:TEST:original', accession_number='original'").run();
  f.sql.prepare("UPDATE research_state SET spec_json=?, skill_json=?").run(JSON.stringify({
    runId: "run", skillId: "earnings", subjectKey: "earnings:TEST:original", ticker: "TEST", accessionNumber: "original",
  }), JSON.stringify({ skillId: "earnings" }));
  Object.assign(f.agent, { cachedPrepared: {} });
  await f.agent.recoverSession();
  assert.equal(f.state().status, "completed");
  assert.equal(f.count("research_publications"), 1);
  assert.equal(f.files.size, 1);
  assert.equal(f.wakes.size, 0);
  const request = f.sql.prepare("SELECT detail FROM pipeline_outbox WHERE type='earnings.card.requested'").get();
  const edition = f.sql.prepare("SELECT publication_id, content_sha256 FROM research_publications").get()!;
  assert.deepEqual(JSON.parse(String(request?.detail)), {
    publicationId: edition.publication_id, contentSha256: edition.content_sha256,
  });
  assert.equal(f.count("pipeline_outbox"), 2);
});

test("earnings Fail-Closed: turn_limit, model_error, aborted, terminate, and interrupt never publish drafts", async t => {
  const validDraft = "# TEST 2026Q1 财报分析：核心业务稳健增长\n\n## 核心结论\n\n" + "营收与经营现金流稳步提升，毛利率同比改善。".repeat(30) + "\n\n## 风险与关注点\n\n关注渠道库存变化。";
  for (const scenario of ["turn_limit", "model_error", "aborted", "persisted_error", "interrupt", "missing_report_file", "leaked_internal_path"] as const) {
    const f = fixture(t);
    f.sql.prepare("UPDATE research_runs SET skill_id='earnings', subject_key='earnings:TEST:0001', accession_number='0001'").run();
    f.sql.prepare("UPDATE research_state SET spec_json=?, skill_json=?").run(
      JSON.stringify({ runId: "run", skillId: "earnings", subjectKey: "earnings:TEST:0001", ticker: "TEST", accessionNumber: "0001" }),
      JSON.stringify({ skillId: "earnings" }),
    );
    Object.assign(f.agent, {
      cachedPrepared: {},
      workspace: {
        fs: {
          readFile: async () => {
            if (scenario === "missing_report_file") throw new Error("ENOENT");
            if (scenario === "leaked_internal_path") return `${validDraft}\n\n来源：/workspace/in/filing/fulltext.txt`;
            return validDraft;
          },
        },
      },
      harness: {
        pending: async () => [],
        sessions: {
          get: () => ({
            abort: async () => {},
            wait: async () =>
              scenario === "turn_limit" || scenario === "model_error" || scenario === "aborted"
                ? { status: "unanswered", reason: scenario }
                : { status: "done" },
          }),
        },
      },
    });
    if (scenario === "persisted_error") {
      f.sql.prepare("UPDATE research_state SET last_model_error = 'provider_500' WHERE k = 1").run();
    }
    if (scenario === "interrupt") {
      const row = f.sql.prepare("SELECT * FROM research_state WHERE k = 1").get();
      await (f.agent as unknown as { interruptExecution(r: unknown, reason: string): Promise<void> })
        .interruptExecution(row, "超出最大时间预算");
    } else {
      await f.agent.recoverSession();
    }
    assert.equal(f.state().status, "failed", scenario);
    assert.equal(f.count("research_publications"), 0, scenario);
    assert.equal(f.count("pipeline_outbox"), 0, scenario);
    assert.equal(f.wakes.size, 0, scenario);
  }
});

test("earnings Fail-Closed rejects publication when model ran without reading any /workspace/in input", async t => {
  const f = fixture(t);
  f.sql.exec("ALTER TABLE research_state ADD COLUMN model_calls INTEGER DEFAULT 3");
  f.sql.prepare("UPDATE research_runs SET skill_id='earnings', subject_key='earnings:TEST:0002', accession_number='0002'").run();
  f.sql.prepare("UPDATE research_state SET spec_json=?, skill_json=?, model_calls=3").run(
    JSON.stringify({ runId: "run", skillId: "earnings", subjectKey: "earnings:TEST:0002", ticker: "TEST", accessionNumber: "0002" }),
    JSON.stringify({ skillId: "earnings" }),
  );
  await f.agent.recoverSession();
  assert.equal(f.state().status, "failed");
  assert.match(String(f.state().error_message), /未读取/);
  assert.equal(f.count("research_publications"), 0);
  assert.equal(f.count("pipeline_outbox"), 0);
});

test("cold cancel mutex returns false and reconciles DO when D1 publication already committed after lost ack", async t => {
  const f = fixture(t);
  f.fault.after = true;
  await f.agent.recoverSession();
  // D1 already committed publication + completed run, simulate cold DO still seeing writing before recovery.
  f.sql.exec("UPDATE research_state SET status='writing', stopped=0 WHERE k=1");
  const cancelled = await f.agent.cancel();
  assert.equal(cancelled.ok, false);
  assert.equal(f.state().status, "completed");
  assert.equal(f.sql.prepare("SELECT status, stopped FROM research_state WHERE k=1").get()?.status, "completed");
  assert.equal(f.count("research_publications"), 1);
});

test("concurrent appendResearchStep calls assign unique monotonic seq and keep truncated detail valid JSON", async t => {
  const { appendResearchStep } = await import("./store/runs.ts");
  const f = fixture(t);
  const seqs = await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      appendResearchStep(f.db as unknown as D1Database, {
        runId: "run",
        phase: "research",
        stepType: "tool_activity",
        summary: `step-${i}`,
        detail: i === 4 ? { huge: "中".repeat(9_000) } : { idx: i },
      }),
    ),
  );
  assert.deepEqual([...seqs].sort((a, b) => a - b), [1, 2, 3, 4, 5]);
  const rows = f.sql.prepare("SELECT seq, detail_json FROM research_steps WHERE run_id='run' ORDER BY seq ASC").all() as Array<{ seq: number; detail_json: string | null }>;
  assert.equal(rows.length, 5);
  for (const row of rows) {
    assert.doesNotThrow(() => JSON.parse(String(row.detail_json)));
    assert.ok(String(row.detail_json).length <= 8000);
  }
});

test("business recovery cannot publish a cited but unreviewed draft under an edited prompt", async t => {
  const f = fixture(t);
  f.sql.prepare("UPDATE research_runs SET skill_id='business', subject_key='business:TEST'").run();
  f.sql.prepare("UPDATE research_state SET spec_json=?, skill_json=?").run(JSON.stringify({
    runId: "run", skillId: "business", subjectKey: "business:TEST", ticker: "TEST", accessionNumber: null,
  }), JSON.stringify({ skillId: "business", instructionsMd: "自定义报告" }));
  Object.assign(f.agent, {
    ctx: { storage: { get: async () => undefined } },
    researchMaterials: async () => ({ docs: [{ id: "ref-1", title: "合同", text: "按月收取" }], entries: [] }),
    workspace: { fs: { readFile: async () => "# 商业模式\n\n按月收取 [ref-1]\n\n" + "交付资料。".repeat(70) } },
  });
  await f.agent.recoverSession();
  assert.equal(f.state().status, "failed");
  assert.match(String(f.state().error_message), /未完成独立证据审查/);
  assert.equal(f.count("research_publications"), 0);
  assert.equal(f.count("pipeline_outbox"), 0);
  assert.equal(f.files.size, 0);
});

function runtimeFixture(t: TestContext) {
  const { agent, sql } = fixture(t);
  sql.exec(`
    ALTER TABLE research_state ADD COLUMN conversation_id TEXT DEFAULT '1';
    ALTER TABLE research_state ADD COLUMN model_calls INTEGER DEFAULT 0;
    ALTER TABLE research_state ADD COLUMN guardrail_json TEXT;
    UPDATE research_state SET spec_json = json_set(spec_json, '$.objective', 'study', '$.skillId', 'business'),
      skill_json = json_set(skill_json, '$.skillId', 'business', '$.webSearchEnabled', 1, '$.maxSearches', 5);
    CREATE TABLE pi_request_meter(id INTEGER, operation_id TEXT, input INTEGER, output INTEGER, reserved INTEGER);
  `);
  const values = new Map<string, unknown>();
  const storage = {
    get: async (key: string) => values.get(key),
    put: async (key: string, value: unknown) => values.set(key, value),
    delete: async (keys: string | string[]) => {
      if (Array.isArray(keys)) {
        let count = 0;
        for (const k of keys) if (values.delete(k)) count += 1;
        return count;
      }
      return values.delete(keys);
    },
    list: t.mock.fn(async () => new Map()),
    transaction: async (fn: (tx: unknown) => Promise<void>) => fn(storage),
  };
  type Handlers = {
    beforeRequest(req: { messages: unknown[] }, api: { conversationId: number }): Promise<{ messages?: Array<{ content: Array<{ text: string }> }> } | undefined>;
    beforeCompact(req: { reason: string; messages: unknown[] }, api: { conversationId: number }): Promise<unknown>;
    afterTool(call: { name: string; arguments?: unknown; parent?: unknown }, result: { isError?: boolean; output?: unknown[] }, api: { conversationId: number }): Promise<unknown>;
  };
  const handlers = {} as Handlers;
  Object.assign(agent, {
    env: {},
    ctx: { storage },
    cachedPrepared: {},
    emitLiveState: () => {},
    workspace: { fs: { find: async () => [], readFile: async () => "" } },
    harness: { sessions: { get: () => ({ steer: async () => {} }) } },
    db: () => ({ exec: (q: string, ...args: SQLInputValue[]) => {
      const trimmed = q.trim().toUpperCase();
      if (trimmed.startsWith("SELECT") || trimmed.startsWith("PRAGMA") || /\bRETURNING\b/i.test(q)) {
        const rows = sql.prepare(q).all(...args);
        return { toArray: () => rows };
      }
      sql.prepare(q).run(...args);
      return { toArray: () => [] };
    } }),
    registry: { install(extension: { hooks?: { handlers: Partial<Handlers> }[] }) {
      for (const hook of extension?.hooks ?? []) Object.assign(handlers, hook.handlers);
    } },
  });
  agent["installExtensions"]();
  return { agent, sql, handlers, storage, values };
}

test("concurrent child requests share prepared context and count calls without advancing root progress", async t => {
  const { agent, sql, handlers } = runtimeFixture(t);
  let rehydrateCalls = 0;
  agent["cachedPrepared"] = null;
  agent["restoreExecution"] = async () => {
    rehydrateCalls += 1;
    await new Promise((r) => setTimeout(r, 5));
    agent["cachedPrepared"] = { workspaceFiles: [], contextSummary: "", dataAsOf: "2026-12-01", initialSources: [] };
  };
  const request = (conversationId: number) => handlers.beforeRequest({ messages: [] }, { conversationId });
  await Promise.all([request(2), request(3)]);
  await request(2);
  assert.equal(rehydrateCalls, 1);
  const row = sql.prepare("SELECT model_calls, guardrail_json FROM research_state").get()!;
  assert.equal(row.model_calls, 3);
  assert.equal(row.guardrail_json, null);
});

test("accepted steering survives repeated Pi native compaction via beforeRequest reminder", async t => {
  const { agent, handlers } = runtimeFixture(t);
  const latest = "金额使用美元。" + "补充".repeat(990);
  for (const instruction of ["旧".repeat(2000), "排除已出售部门", latest]) {
    assert.equal((await agent.steer(instruction)).ok, true);
  }
  for (let i = 0; i < 2; i++) {
    // Native Pi compaction is preserved (beforeCompact returns undefined instead of replacing LLM summary).
    assert.equal(await handlers.beforeCompact({ reason: "auto", messages: [] }, { conversationId: 1 }), undefined);
    const out = await handlers.beforeRequest({ messages: [] }, { conversationId: 1 });
    const reminder = out?.messages?.at(-1)?.content?.[0]?.text ?? "";
    assert.ok(reminder.includes("排除已出售部门\n" + latest));
    assert.ok(!reminder.includes("旧"));
    assert.ok(reminder.length <= 2400);
  }
});

test("steer invalidates stored reviews and steeringDigest invalidates pre-steer business review hash", async t => {
  const { pendingReviewIssue, reviewHash } = await import("./skills/business/review.ts");
  const { sha256 } = await import("../../lib/sha256.ts");
  const { agent, values } = runtimeFixture(t);
  const docs = [{ id: "ref-1", title: "10-K", text: "Segment A grew 12%." }];
  const draft = "# 商业模式\n\n业务分部增长 [ref-1]\n\n" + "原文数据支持。".repeat(40);
  const oldHash = await reviewHash(draft, docs, []);
  const passedReview = {
    status: "reviewed" as const,
    challenges: [],
    decisions: [{ id: 1, line: 2, sourceIds: ["ref-1"], verdict: "S" as const }],
    called: true,
    requests: 1,
    tokens: 100,
    draftHash: oldHash,
    round: 1,
  };
  values.set("business-review", passedReview);
  values.set("valuation-review", { status: "reviewed" });

  // Before steering, old review satisfies pendingReviewIssue with empty steeringDigest.
  assert.equal(await pendingReviewIssue(passedReview, draft, { docs, entries: [] }, ""), null);

  // Calling steer() deletes both stored review keys.
  assert.equal((await agent.steer("请补充毛利率拆分")).ok, true);
  assert.equal(values.has("business-review"), false);
  assert.equal(values.has("valuation-review"), false);

  // Even if an old review record survived, passing the new steeringDigest rejects it.
  const steeringDigest = await sha256(JSON.stringify(["请补充毛利率拆分"]));
  const issue = await pendingReviewIssue(passedReview, draft, { docs, entries: [] }, steeringDigest);
  assert.ok(issue && issue.includes("不一致"));
});

test("earnings input grounding ignores directory listings (ls/find) and requires actual content reads", async t => {
  const { sql, handlers } = runtimeFixture(t);
  sql.exec(`
    UPDATE research_state
    SET spec_json = json_set(spec_json, '$.skillId', 'earnings', '$.subjectKey', 'earnings:TEST:0009'),
        skill_json = json_set(skill_json, '$.skillId', 'earnings')
  `);
  const readFlag = () => sql.prepare("SELECT value FROM research_journal WHERE key = 'earnings-inputs-read'").get();
  await handlers.afterTool({ name: "ls", arguments: { path: "/workspace/in" } }, { isError: false, output: [] }, { conversationId: 1 });
  await handlers.afterTool({ name: "find", arguments: { path: "/workspace/in", pattern: "*" } }, { isError: false, output: [] }, { conversationId: 1 });
  await handlers.afterTool({ name: "exec", arguments: { command: "echo hi" } }, { isError: false, output: [] }, { conversationId: 1 });
  assert.equal(readFlag(), undefined);

  await handlers.afterTool({ name: "read", arguments: { path: "/workspace/in/filing/fulltext.txt" } }, { isError: false, output: [] }, { conversationId: 1 });
  assert.equal(readFlag()?.value, "1");
});

test("0110 partial unique index enforces single active run and publishMarkdownReport rejects baseline drift and older data_as_of", async t => {
  const { publishMarkdownReport } = await import("./store/publications.ts");
  const f = fixture(t);
  f.sql.exec(readFileSync("migrations/0110_research_concurrency_and_memory.sql", "utf8"));
  // Same subject_key with active status ('running') is rejected by 0110 partial unique index.
  assert.throws(() => {
    f.sql.exec(`
      INSERT INTO research_runs(run_id, skill_id, skill_version, trigger_mode, subject_key, ticker, objective, status, created_at, updated_at)
      VALUES ('run-dup','expectations',1,'auto','expectations:TEST','TEST','study','planning','2026-12-01','2026-12-01')
    `);
  }, /UNIQUE constraint failed/);

  const validMd = "# Market expectations\n\n" + "Current operating metrics and pricing overview. ".repeat(20);
  const env = { DB: f.db as unknown as D1Database, SEC_FILINGS: f.agent["env"].SEC_FILINGS };
  const first = await publishMarkdownReport(env, {
    subjectKey: "expectations:TEST",
    skillId: "expectations",
    ticker: "TEST",
    accessionNumber: null,
    runId: "run-v1",
    rawMarkdown: validMd,
    dataAsOf: "2026-12-10",
    expectedCurrentPublicationId: null,
  });
  assert.equal(first.ok, true);
  if (!first.ok) return;

  // Baseline drift: a slower run launched when current was null cannot overwrite v1.
  const drifted = await publishMarkdownReport(env, {
    subjectKey: "expectations:TEST",
    skillId: "expectations",
    ticker: "TEST",
    accessionNumber: null,
    runId: "run-slow",
    rawMarkdown: validMd + "\n\nDelayed edition.",
    dataAsOf: "2026-12-11",
    expectedCurrentPublicationId: null,
  });
  assert.equal(drifted.ok, false);
  assert.match(drifted.reason, /更新版本/);

  // Older data_as_of cannot overwrite a newer data_as_of even when baseline matches.
  const staleAsOf = await publishMarkdownReport(env, {
    subjectKey: "expectations:TEST",
    skillId: "expectations",
    ticker: "TEST",
    accessionNumber: null,
    runId: "run-old-asof",
    rawMarkdown: validMd + "\n\nOlder cutoff.",
    dataAsOf: "2026-12-05",
    expectedCurrentPublicationId: first.publication.publicationId,
  });
  assert.equal(staleAsOf.ok, false);
  assert.match(staleAsOf.reason, /资料时点更新/);

  const current = f.sql.prepare("SELECT publication_id FROM research_current_publications WHERE subject_key='expectations:TEST'").get();
  assert.equal(current?.publication_id, first.publication.publicationId);
});

test("plan optimistic locking, beginExecution rollback, and never-submitted empty run recovery", async t => {
  const f = fixture(t);
  f.sql.exec(`
    ALTER TABLE research_state ADD COLUMN plan_json TEXT DEFAULT '{"summary":"研究主线","items":[{"id":"p1","goal":"核对核心收入口径","status":"pending","findings":[],"openQuestions":[],"sources":[]}]}';
    ALTER TABLE research_state ADD COLUMN plan_revision INTEGER DEFAULT 1;
    ALTER TABLE research_state ADD COLUMN model_calls INTEGER DEFAULT 0;
    UPDATE research_state SET status = 'awaiting_plan_approval', session_id = NULL, operation_id = NULL WHERE k = 1;
    UPDATE research_runs SET status = 'awaiting_plan_approval' WHERE run_id = 'run';
  `);
  Object.assign(f.agent, { emitLiveState: () => {} });

  // Stale revision is rejected with conflict: true.
  const stalePatch = await f.agent.updatePlan({ summary: "更新后的计划", items: [{ id: "p1", goal: "核对收入与毛利率口径", status: "pending" }] }, 99);
  assert.equal(stalePatch.ok, false);
  assert.equal(stalePatch.conflict, true);

  // Matching revision bumps plan_revision to 2.
  const okPatch = await f.agent.updatePlan({ summary: "更新后的计划", items: [{ id: "p1", goal: "核对收入与毛利率口径", status: "pending" }] }, 1);
  assert.equal(okPatch.ok, true);
  assert.equal(okPatch.planRevision, 2);

  // confirmAndStart with stale revision conflicts; valid revision transitions to planning and prevents duplicate start.
  const staleStart = await f.agent.confirmAndStart(1);
  assert.equal(staleStart.ok, false);
  assert.equal(staleStart.conflict, true);

  const okStart = await f.agent.confirmAndStart(2);
  assert.equal(okStart.ok, true);
  assert.equal(okStart.status, "planning");
  const dupStart = await f.agent.confirmAndStart(2);
  assert.equal(dupStart.ok, false);

  // beginExecution failure rolls back DO & D1 to failed cleanly.
  Object.assign(f.agent, {
    rehydrateExecution: async () => { throw new Error("provider-mount-failed"); },
  });
  await assert.rejects(() => f.agent.beginExecution(), /provider-mount-failed/);
  assert.equal(f.state().status, "failed");
  assert.match(String(f.state().error_message), /provider-mount-failed/);
  // Subsequent retry on failed run is a safe no-op.
  await f.agent.beginExecution();

  // recoverSession settles a never-submitted empty run (model_calls = 0, session.wait = null) as failed.
  f.sql.exec("UPDATE research_state SET status = 'running', session_id = 's1', operation_id = 'op1', model_calls = 0 WHERE k = 1");
  f.sql.exec("UPDATE research_runs SET status = 'running', error_message = NULL WHERE run_id = 'run'");
  Object.assign(f.agent, {
    harness: {
      pending: async () => [],
      sessions: { get: () => ({ abort: async () => {}, wait: async () => { throw new Error("timeout"); } }) },
    },
  });
  await f.agent.recoverSession();
  assert.equal(f.state().status, "failed");
  assert.match(String(f.state().error_message), /未完成或已超时/);
});
