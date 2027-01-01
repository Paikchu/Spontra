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
  sql.exec(`
    CREATE TABLE pipeline_outbox(id TEXT, type TEXT, ticker TEXT, cik TEXT, task TEXT, detail TEXT, cause_id TEXT, created_at TEXT);
    CREATE TABLE research_state(k INTEGER, run_id TEXT, status TEXT, spec_json TEXT, stopped INTEGER, data_as_of TEXT,
      session_id TEXT, operation_id TEXT, progress_summary TEXT, updated_at INTEGER, skill_json TEXT);
    INSERT INTO research_runs(run_id, skill_id, skill_version, trigger_mode, subject_key, ticker, objective, status, created_at, updated_at)
    VALUES ('run','expectations',1,'auto','expectations:TEST','TEST','study','running','2026-12-01','2026-12-01');
  `);
  const spec = { runId: "run", skillId: "expectations", subjectKey: "expectations:TEST", ticker: "TEST", accessionNumber: null };
  sql.prepare("INSERT INTO research_state VALUES(1,'run','running',?,0,'2026-12-01','session','op','',0,?)").run(JSON.stringify(spec), JSON.stringify({ skillId: "expectations" }));
  const fault = { r2: false, before: false, after: false, projection: false, interrupted: false, cancel: false, offline: false, invalid: false };
  const db = {
    prepare(query: string) {
      return { bind: (...values: SQLInputValue[]) => ({
        first: async () => {
          if (fault.offline) throw new Error("D1 unavailable");
          return sql.prepare(query).get(...values) ?? null;
        },
        run: async () => {
          if (fault.projection && query.includes("UPDATE research_runs") && values.includes("completed")) throw new Error("projection unavailable");
          return sql.prepare(query).run(...values);
        },
      }) };
    },
    async batch(statements: Array<{ run(): Promise<unknown> }>) {
      if (fault.before) throw new Error("before commit");
      sql.exec("BEGIN");
      for (const s of statements) await s.run();
      sql.exec("COMMIT");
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
    db: () => ({ exec: (q: string, ...args: SQLInputValue[]) => sql.prepare(q).run(...args) }),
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
  return { agent, sql, files, fault, state, count, wakes };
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
  f.fault.projection = true;
  await f.agent.recoverSession();
  assert.equal(f.state().status, "writing");
  assert.equal(f.wakes.size, 1);
  f.fault.projection = false;
  f.fault.offline = true;
  const repair = async () => {
    const [id, runId] = [...f.wakes.entries()][0]!;
    f.wakes.delete(id);
    await f.agent.recoverSession(runId);
  };
  await repair();
  assert.equal(f.wakes.size, 1);
  f.fault.offline = false;
  await repair();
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

test("earnings research retains its direct Markdown publication path without a recovery watchdog", async t => {
  const f = fixture(t);
  f.sql.prepare("UPDATE research_state SET spec_json=?, skill_json=?").run(JSON.stringify({
    runId: "run", skillId: "earnings", subjectKey: "earnings:TEST:original", ticker: "TEST", accessionNumber: "original",
  }), JSON.stringify({ skillId: "earnings" }));
  Object.assign(f.agent, { cachedPrepared: {}, schedule: async () => { throw new Error("unexpected wake"); } });
  await f.agent.recoverSession();
  assert.equal(f.state().status, "completed");
  assert.equal(f.count("research_publications"), 1);
  assert.equal(f.files.size, 1);
  const request = f.sql.prepare("SELECT detail FROM pipeline_outbox WHERE type='earnings.card.requested'").get();
  const edition = f.sql.prepare("SELECT publication_id, content_sha256 FROM research_publications").get()!;
  assert.deepEqual(JSON.parse(String(request?.detail)), {
    publicationId: edition.publication_id, contentSha256: edition.content_sha256,
  });
  assert.equal(f.count("pipeline_outbox"), 2);
});

test("business recovery cannot publish a cited but unreviewed draft under an edited prompt", async t => {
  const f = fixture(t);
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
    list: t.mock.fn(async () => new Map()),
    transaction: async (fn: (tx: unknown) => Promise<void>) => fn(storage),
  };
  type Handlers = {
    beforeRequest(req: object, api: { conversationId: number }): Promise<unknown>;
    beforeCompact(req: object, api: { conversationId: number }): Promise<{ summary: string }>;
  };
  const handlers = {} as Handlers;
  Object.assign(agent, {
    env: {},
    ctx: { storage },
    cachedPrepared: {},
    emitLiveState: () => {},
    workspace: { fs: { find: async () => [] } },
    harness: { sessions: { get: () => ({ steer: async () => {} }) } },
    db: () => ({ exec: (q: string, ...args: SQLInputValue[]) => {
      const rows = sql.prepare(q).all(...args);
      return { toArray: () => rows };
    } }),
    registry: { install(extension: { hooks?: { handlers: Partial<Handlers> }[] }) {
      for (const hook of extension?.hooks ?? []) Object.assign(handlers, hook.handlers);
    } },
  });
  agent["installExtensions"]();
  return { agent, sql, handlers, storage };
}

test("concurrent child requests share web tools and count calls without advancing root progress", async t => {
  const { agent, sql, handlers, storage } = runtimeFixture(t);
  const request = (conversationId: number) => handlers.beforeRequest({}, { conversationId });
  await Promise.all([request(2), request(3)]);
  const web = agent["cachedHostModules"]?.web;
  assert.ok(web);
  await request(2);
  assert.equal(agent["cachedHostModules"]?.web, web);
  assert.equal(storage.list.mock.callCount(), 1);
  const row = sql.prepare("SELECT model_calls, guardrail_json FROM research_state").get()!;
  assert.equal(row.model_calls, 3);
  assert.equal(row.guardrail_json, null);
});

test("accepted steering survives repeated compaction without relying on assistant text", async t => {
  const { agent, handlers } = runtimeFixture(t);
  const latest = "金额使用美元。" + "补充".repeat(990);
  for (const instruction of ["旧".repeat(2000), "排除已出售部门", latest]) {
    assert.equal((await agent.steer(instruction)).ok, true);
  }
  for (let i = 0; i < 2; i++) {
    const { summary } = await handlers.beforeCompact({ reason: "auto", messages: [] }, { conversationId: 1 });
    assert.ok(summary.includes("排除已出售部门\n" + latest));
    assert.ok(!summary.includes("旧"));
    assert.ok(summary.length <= 4000);
  }
});
