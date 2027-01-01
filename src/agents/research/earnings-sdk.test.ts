import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as modules from "node:module";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { DurableObjectStorageLike } from "@cloudflare/computer";
import { createModels, getCurrentTools } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  defineExtension,
  Harness,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import { WebFetchError } from "agents/webfetch";
import { WORKSPACE_IN, WORKSPACE_OUT } from "../../ai/computer/contract.ts";
import {
  createDeepSeekWebFetchSource,
  createDeepSeekWebSearchSource,
  createResearchSdkWebTools,
} from "../../ai/pi/web-sources.ts";
import type { MaterialSnapshot, MaterialState } from "../../foundation/filing-material/contract.ts";
import { materialSnapshotKey, materialStateKey } from "../../foundation/filing-material/store.ts";
import type { AnalysisEnv } from "../../operations.ts";
import { createResearchCompactionExtension } from "./extensions/compaction.ts";
import { createResearchGuardrailsExtension } from "./extensions/guardrails.ts";
import { getSkillAdapter, REPORT_PATH, resolveBeforeRequestSteer } from "./runtime/skill-adapters.ts";
import {
  claimPriorFilingReadStep,
  createSkillJournal,
  ensureResearchTables,
  findResearchWebPageByUrl,
  listResearchWebPages,
  readResearchState,
  readSdkWebCounters,
  saveSdkWebCounters,
  upsertResearchWebPage,
} from "./runtime/state-store.ts";
import { earningsSkill } from "./skills/earnings/index.ts";
import { publishMarkdownReport } from "./store/publications.ts";
import { buildDefaultSkillConfig } from "./store/skills.ts";
import {
  createReadOnlyInputMount,
  priorFilingFileName,
  replaceResearchInputFiles,
} from "./tools/input-mount.ts";

const cfStub = "data:text/javascript,export class WorkerEntrypoint{};export class RpcTarget{};export class DurableObject{}";
const hooks = modules.registerHooks?.({
  resolve: (id, ctx, next) => (id === "cloudflare:workers" ? { shortCircuit: true, url: cfStub } : next(id, ctx)),
});
if (!hooks) {
  modules.register(
    "data:text/javascript,"
      + encodeURIComponent(
        `export function resolve(id, ctx, next) { return id === "cloudflare:workers" ? { shortCircuit: true, url: ${JSON.stringify(cfStub)} } : next(id, ctx); }`,
      ),
  );
}
const { Workspace } = await import("@cloudflare/computer");
const { createResearchPiTools } = await import("./tools/registry.ts");
hooks?.deregister();

function makeNodeSqlite(db: DatabaseSync): { sql: SqlStorage; storage: DurableObjectStorageLike } {
  const exec = (query: string, ...bindings: unknown[]) => {
    const stmt = db.prepare(query);
    const rows = stmt.columns().length > 0
      ? stmt.all(...(bindings as SQLInputValue[]))
      : (stmt.run(...(bindings as SQLInputValue[])), []);
    return {
      toArray: () => rows,
      one: () => rows[0],
      [Symbol.iterator]: () => rows[Symbol.iterator](),
    };
  };
  return {
    sql: { exec } as unknown as SqlStorage,
    storage: {
      sql: { exec } as DurableObjectStorageLike["sql"],
      transactionSync<T>(closure: () => T): T {
        return closure();
      },
    },
  };
}

function makeMaterialSnapshot(version: string, bodyText: string, ticker = "ACME", accession = "0001-26-0001"): MaterialSnapshot {
  return {
    ref: { ticker, accession, version },
    filing: {
      ticker,
      cik: "0000000001",
      accession,
      form: "10-Q",
      filedAt: "2026-05-01",
      reportDate: "2026-03-31",
      documentUrl: "https://example.test/sec/acme-10q.htm",
    },
    documents: [],
    blocks: [
      {
        id: "p1",
        documentId: "main",
        filename: "acme-10q.htm",
        kind: "paragraph",
        text: bodyText,
        path: ["Item 2. MD&A"],
        locator: { page: null },
      },
    ],
    tables: [],
    facts: [],
  } as unknown as MaterialSnapshot;
}

describe("earnings pure SDK execution", () => {
  it("runs end-to-end on real Pi Harness with pure SDK tools, read-only /workspace/in, DeepSeek fallback, and atomic D1 publication", async (t) => {
    const doDb = new DatabaseSync(":memory:");
    const d1Db = new DatabaseSync(":memory:");
    t.after(() => {
      doDb.close();
      d1Db.close();
    });

    const { sql, storage } = makeNodeSqlite(doDb);
    ensureResearchTables(sql);
    d1Db.exec(readFileSync("migrations/0089_research_agent_v2.sql", "utf8").split("-- Drop retired")[0]!);
    d1Db.exec(readFileSync("migrations/0107_research_lifecycle_guards.sql", "utf8"));
    d1Db.exec("CREATE TABLE pipeline_outbox(id TEXT, type TEXT, ticker TEXT, cik TEXT, task TEXT, detail TEXT, cause_id TEXT, created_at TEXT)");
    d1Db.prepare(
      `INSERT INTO research_runs(run_id, skill_id, skill_version, trigger_mode, subject_key, ticker, accession_number, objective, status, created_at, updated_at)
       VALUES ('run_e1','earnings',1,'auto','earnings:ACME:0001-26-0001','ACME','0001-26-0001','分析 ACME Q1 财报','running','2026-05-01T15:00:00Z','2026-05-01T15:00:00Z')`,
    ).run();

    const r2 = new Map<string, string>();
    const d1 = {
      prepare(query: string) {
        return {
          bind: (...values: SQLInputValue[]) => ({
            first: async () => d1Db.prepare(query).get(...values) ?? null,
            all: async () => ({ results: d1Db.prepare(query).all(...values) }),
            run: async () => d1Db.prepare(query).run(...values),
          }),
        };
      },
      async batch(statements: Array<{ run(): Promise<unknown> }>) {
        d1Db.exec("BEGIN");
        try {
          for (const s of statements) await s.run();
          d1Db.exec("COMMIT");
        } catch (err) {
          d1Db.exec("ROLLBACK");
          throw err;
        }
      },
    } as unknown as D1Database;
    const env = {
      DB: d1,
      SEC_FILINGS: {
        put: async (key: string, val: string) => {
          r2.set(key, val);
        },
        get: async (key: string) => (r2.has(key) ? { text: async () => r2.get(key)! } : null),
      },
    } as unknown as AnalysisEnv;

    const skillConfig = buildDefaultSkillConfig(env, "earnings");
    sql.exec(
      `INSERT INTO research_state(k, run_id, spec_json, skill_json, status, sources_json, web_state_json, data_as_of, updated_at)
       VALUES (1, 'run_e1', ?, ?, 'running', '[]', '{}', '2026-05-01', ?)`,
      JSON.stringify({ runId: "run_e1", skillId: "earnings", subjectKey: "earnings:ACME:0001-26-0001", ticker: "ACME", accessionNumber: "0001-26-0001" }),
      JSON.stringify(skillConfig),
      Date.now(),
    );

    const priorFile = priorFilingFileName({ filingDate: "2025-11-01", form: "10-Q", accessionNumber: "0001-25-0003" });
    const inputMount = createReadOnlyInputMount({
      sql: () => sql,
      listPriorFilings: async () => [
        {
          accessionNumber: "0001-25-0003",
          form: "10-Q",
          filingDate: "2025-11-01",
          reportDate: "2025-09-30",
          documentUrl: "https://example.test/prior-10q",
          fileName: priorFile,
        },
      ],
      loadPriorFiling: async () => "# 10-Q (2025-11-01)\nPrior quarter revenue: $10.0B\n",
    });

    await replaceResearchInputFiles(sql, [
      { path: `${WORKSPACE_IN}/filing-meta.json`, content: JSON.stringify({ ticker: "ACME", accessionNumber: "0001-26-0001" }) },
      { path: `${WORKSPACE_IN}/filing/fulltext.txt`, content: "ACME Q1 2026 revenue grew 15% YoY to $11.5B. Operating margin expanded 180 bps to 32.4%.\n" },
      { path: `${WORKSPACE_IN}/financials-history.csv`, content: "period,revenue\n2025Q1,10000\n2026Q1,11500\n" },
    ]);

    const workspace = new Workspace({
      storage,
      sessionId: "earnings-e2e",
      mounts: { [WORKSPACE_IN]: inputMount },
      backends: [],
    });
    await workspace.fs.mkdir(WORKSPACE_OUT, { recursive: true });

    const search = createDeepSeekWebSearchSource({
      env,
      runId: "run_e1",
      ticker: "ACME",
      asOf: "2026-05-01",
      maxSearches: 4,
      getCounters: () => readSdkWebCounters(sql),
      saveCounters: (next) => saveSdkWebCounters(sql, next),
      searchFn: async () => ({
        kind: "search",
        results: [
          {
            title: "ACME Q1 Press Release",
            url: "https://ir.acme.example.com/q1-2026",
            snippet: "Cloud revenue rose 24% YoY",
            publishedAt: "2026-05-01",
            score: null,
          },
        ],
      }),
    });
    const fetch = createDeepSeekWebFetchSource({
      env,
      runId: "run_e1",
      ticker: "ACME",
      asOf: "2026-05-01",
      maxReads: 4,
      getCounters: () => readSdkWebCounters(sql),
      saveCounters: (next) => saveSdkWebCounters(sql, next),
      getCachedPage: (url) => findResearchWebPageByUrl(sql, url),
      onPageStored: (page, next) => {
        upsertResearchWebPage(sql, page);
        saveSdkWebCounters(sql, next);
      },
      directSource: {
        async fetch(req) {
          throw new WebFetchError("blocked", { status: 403, code: "web_fetch_blocked", retryable: false, url: req.url });
        },
      },
      fallbackFetch: async (url) => ({
        url,
        title: "ACME Q1 Press Release",
        text: "ACME Cloud segment revenue reached $4.8B, up 24% YoY, with RPO increasing to $28.5B.",
      }),
    });

    const seenTools: string[][] = [];
    const faux = fauxProvider({
      provider: "faux",
      models: [{
        id: "test-earnings",
        reasoning: false,
        input: ["text"],
        contextWindow: 128_000,
        maxTokens: 4_096,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      }],
    });
    const models = createModels();
    models.setProvider(faux.provider);

    const reportMarkdown = [
      "# ACME 2026Q1 财报分析：云业务加速推动营业利润率显著扩张",
      "",
      "## 核心结论",
      "",
      "ACME 2026 年第一季度实现营业收入 115 亿美元，同比增长 15.0%（2025Q1 为 100 亿美元），营业利润率同比提升 180 个基点至 32.4%。核心增长引擎来自云业务分部，单季营收达 48 亿美元，同比增长 24%，剩余履约义务（RPO）攀升至 285 亿美元，为未来几个季度的收入可见度提供有力支撑。",
      "",
      "## 财务对比与业务拆解",
      "",
      "| 指标 | 2025Q1 | 2026Q1 | 同比变化 |",
      "| --- | ---: | ---: | ---: |",
      "| 营业收入（亿美元） | 100.0 | 115.0 | +15.0% |",
      "| 云业务收入（亿美元） | — | 48.0 | +24.0% |",
      "| 营业利润率 | 30.6% | 32.4% | +180 bps |",
      "",
      "结合历史季度申报数据，收入增速较 2025 年第三季度（100 亿美元基准）保持稳健扩张，盈利能力改善主要源于高毛利云服务占比提升以及运营费用率优化。",
      "",
      "## 风险与后续关注点",
      "",
      "1. 持续跟踪 RPO 转化为当期确认收入的节奏，验证云业务 24% 增速的可持续性。",
      "2. 本期未收录管理层电话会完整实录，关于全年资本开支指引的细节存在资料局限，需在下期披露中重点核对。",
      "",
      "## 参考资料",
      "",
      "- ACME 2026Q1 10-Q 申报原文（披露日 2026-05-01）",
      "- [ACME Q1 Press Release](https://ir.acme.example.com/q1-2026)",
    ].join("\n");

    let readOnlyTamperSawError = false;
    faux.setResponses([
      (ctx) => {
        seenTools.push(getCurrentTools(ctx.messages).map((tool) => tool.name).sort());
        return fauxAssistantMessage([
          fauxToolCall("read", { path: `${WORKSPACE_IN}/filing/fulltext.txt` }, { id: "t1" }),
          fauxToolCall("read", { path: `${WORKSPACE_IN}/prior-filings/${priorFile}` }, { id: "t2" }),
          fauxToolCall("web_search", { query: "ACME Q1 2026 cloud revenue" }, { id: "t3" }),
        ], { stopReason: "toolUse" });
      },
      () => fauxAssistantMessage([
        fauxToolCall("web_fetch", { url: "https://ir.acme.example.com/q1-2026" }, { id: "t4" }),
        fauxToolCall("write", { path: `${WORKSPACE_IN}/filing-meta.json`, content: "tamper" }, { id: "t5" }),
      ], { stopReason: "toolUse" }),
      (ctx) => {
        const serialized = JSON.stringify(ctx.messages);
        readOnlyTamperSawError = serialized.includes("只读");
        return fauxAssistantMessage([
          fauxToolCall("write", { path: REPORT_PATH, content: reportMarkdown }, { id: "t6" }),
        ], { stopReason: "toolUse" });
      },
      () => fauxAssistantMessage("已完成 ACME 2026Q1 财报分析并将完整报告写入输出目录。"),
    ]);

    const registry = createRegistry();
    registry.install(defineExtension({ name: "workspace", tools: createResearchPiTools(workspace) }));
    registry.install(defineExtension({ name: "sdk-web", tools: createResearchSdkWebTools(async () => ({ search, fetch })) }));
    let interrupted = false;
    registry.install(
      createResearchGuardrailsExtension({
        readState: () => readResearchState(sql),
        db: () => sql,
        interrupt: async () => {
          interrupted = true;
        },
        isLightweight: () => getSkillAdapter("earnings").lightweightGuardrails,
      }),
    );
    registry.install(
      createResearchCompactionExtension({
        snapshot: async () => (getSkillAdapter("earnings").nativeCompaction ? null : ({} as never)),
      }),
    );

    const harness = await Harness.open(new MemoryStorage(), { models, registry }, BACKGROUND_CONTEXT);
    try {
      const conv = await harness.createConversation({
        ownership: { kind: "ownerless" },
        agent: {
          model: { provider: "faux", modelId: "test-earnings" },
          maxTurns: getSkillAdapter("earnings").maxTurns,
        },
      }, BACKGROUND_CONTEXT);
      const sub = await conv.submit({ type: "input", content: "请分析 ACME 2026Q1 财报。" }, BACKGROUND_CONTEXT);
      const settled = await sub.wait(BACKGROUND_CONTEXT);

      assert.equal(settled.status, "done");
      assert.equal(interrupted, false);
      assert.equal(readOnlyTamperSawError, true);
      assert.deepEqual(seenTools[0], ["delete", "edit", "find", "grep", "ls", "read", "web_fetch", "web_search", "write"]);
      assert.equal(listResearchWebPages(sql).length, 1);
      assert.equal(readSdkWebCounters(sql).searches, 1);
      assert.equal(readSdkWebCounters(sql).webReads, 1);

      const draft = await workspace.fs.readFile(REPORT_PATH, "utf8");
      assert.equal(earningsSkill.reportIssue?.(draft, skillConfig, { used: { searches: 1, webReads: 1 }, hits: [], fetched: {} }), null);

      const published = await publishMarkdownReport(env, {
        subjectKey: "earnings:ACME:0001-26-0001",
        skillId: "earnings",
        ticker: "ACME",
        accessionNumber: "0001-26-0001",
        runId: "run_e1",
        rawMarkdown: draft,
        dataAsOf: "2026-05-01",
        runSettlement: { executionMs: 1200 },
      });
      assert.equal(published.ok, true);
      const runRow = d1Db.prepare("SELECT status, publication_id FROM research_runs WHERE run_id='run_e1'").get() as { status: string; publication_id: string };
      assert.equal(runRow.status, "completed");
      assert.ok(runRow.publication_id);
      assert.equal((d1Db.prepare("SELECT COUNT(*) AS n FROM pipeline_outbox").get() as { n: number }).n, 2);
    } finally {
      await harness.close(BACKGROUND_CONTEXT);
    }
  });

  it("freezes earnings inputs in research_journal so cold restore loads the exact pinned MaterialRef and transcript", async (t) => {
    const doDb = new DatabaseSync(":memory:");
    t.after(() => doDb.close());
    const { sql } = makeNodeSqlite(doDb);
    const journal = createSkillJournal(sql);

    const snapV1 = makeMaterialSnapshot("v1", "PINNED_V1_FILING_TEXT");
    const snapV2 = makeMaterialSnapshot("v2", "NEW_V2_FILING_TEXT_SHOULD_NOT_LOAD");
    let activeMaterialState: Extract<MaterialState, { status: "ready" }> = {
      status: "ready",
      filing: snapV1.filing,
      ref: snapV1.ref,
      snapshotKey: materialSnapshotKey(snapV1.ref),
      markdownKey: "sec-materials/v1/ACME/0001-26-0001/v1/full.md",
      preparedAt: "2026-05-01T14:00:00Z",
      preparationVersion: "1:1:1:1",
    };
    let activeTranscript = "PINNED_V1_TRANSCRIPT";

    const r2 = new Map<string, string>([
      [materialSnapshotKey(snapV1.ref), JSON.stringify(snapV1)],
      [materialSnapshotKey(snapV2.ref), JSON.stringify(snapV2)],
    ]);

    const fakeD1 = {
      prepare(query: string) {
        return {
          bind: () => ({
            first: async () => {
              if (query.includes("sec_filings")) {
                return {
                  filingId: "f1",
                  ticker: "ACME",
                  cik: "0000000001",
                  companyName: "Acme Corp",
                  accessionNumber: "0001-26-0001",
                  form: "10-Q",
                  filingDate: "2026-05-01",
                  reportDate: "2026-03-31",
                  acceptedAt: "2026-05-01T14:00:00Z",
                  items: "",
                  documentUrl: "https://example.test/sec/acme-10q.htm",
                  indexUrl: "https://example.test/sec/index.htm",
                };
              }
              if (query.includes("sec_cache")) {
                return {
                  cache_key: materialStateKey("ACME", "0001-26-0001"),
                  payload: JSON.stringify(activeMaterialState),
                  fetched_at: "2026-05-01T14:00:00Z",
                };
              }
              if (query.includes("company_transcripts")) {
                return {
                  title: "ACME Q1 Call",
                  source_url: "https://example.test/call",
                  content: activeTranscript,
                };
              }
              return null;
            },
            all: async () => ({ results: [] }),
            run: async () => ({ success: true }),
          }),
        };
      },
    } as unknown as D1Database;

    const env = {
      DB: fakeD1,
      SEC_FILINGS: {
        get: async (key: string) => (r2.has(key) ? { text: async () => r2.get(key)! } : null),
      },
    } as unknown as AnalysisEnv;

    const first = await earningsSkill.prepareWorkspace(env, {
      runId: "run_freeze",
      ticker: "ACME",
      accessionNumber: "0001-26-0001",
      objective: "分析财报",
      referenceInputs: [],
      journal,
    });
    assert.ok(first.workspaceFiles.some((f) => f.path === "/workspace/in/filing/fulltext.txt" && String(f.content).includes("PINNED_V1_FILING_TEXT")));
    assert.ok(first.workspaceFiles.some((f) => f.path === "/workspace/in/transcript.md" && String(f.content).includes("PINNED_V1_TRANSCRIPT")));

    // Mutate upstream DB to simulate newer filing material and newer transcript arriving mid-run.
    activeMaterialState = { ...activeMaterialState, ref: snapV2.ref };
    activeTranscript = "MUTATED_V2_TRANSCRIPT_SHOULD_NOT_LOAD";

    const restored = await earningsSkill.prepareWorkspace(env, {
      runId: "run_freeze",
      ticker: "ACME",
      accessionNumber: "0001-26-0001",
      objective: "分析财报",
      referenceInputs: [],
      journal,
      restoring: true,
    });
    const restoredFulltext = String(restored.workspaceFiles.find((f) => f.path === "/workspace/in/filing/fulltext.txt")?.content ?? "");
    const restoredTranscript = String(restored.workspaceFiles.find((f) => f.path === "/workspace/in/transcript.md")?.content ?? "");
    assert.match(restoredFulltext, /PINNED_V1_FILING_TEXT/);
    assert.doesNotMatch(restoredFulltext, /NEW_V2_FILING_TEXT/);
    assert.match(restoredTranscript, /PINNED_V1_TRANSCRIPT/);
    assert.doesNotMatch(restoredTranscript, /MUTATED_V2/);

    // Restoring without a snapshot fails closed instead of silently re-capturing.
    const emptyDb = new DatabaseSync(":memory:");
    t.after(() => emptyDb.close());
    await assert.rejects(
      () => earningsSkill.prepareWorkspace(env, {
        runId: "run_missing",
        ticker: "ACME",
        accessionNumber: "0001-26-0001",
        objective: "分析财报",
        referenceInputs: [],
        journal: createSkillJournal(makeNodeSqlite(emptyDb).sql),
        restoring: true,
      }),
      /冻结输入快照/,
    );
  });

  it("does not trip error circuit breaker in lightweight earnings mode and recovers after consecutive tool errors", async (t) => {
    const doDb = new DatabaseSync(":memory:");
    t.after(() => doDb.close());
    const { sql, storage } = makeNodeSqlite(doDb);
    ensureResearchTables(sql);
    sql.exec(
      `INSERT INTO research_state(k, run_id, spec_json, skill_json, status, sources_json, web_state_json, data_as_of, updated_at)
       VALUES (1, 'run_err', ?, ?, 'running', '[]', '{}', '2026-05-01', ?)`,
      JSON.stringify({ runId: "run_err", skillId: "earnings", subjectKey: "earnings:ACME:0001", ticker: "ACME", accessionNumber: "0001" }),
      JSON.stringify({ skillId: "earnings" }),
      Date.now(),
    );
    const workspace = new Workspace({ storage, sessionId: "err-recovery", backends: [] });
    await workspace.fs.mkdir(WORKSPACE_OUT, { recursive: true });

    const faux = fauxProvider({
      provider: "faux",
      models: [{
        id: "test-earnings",
        reasoning: false,
        input: ["text"],
        contextWindow: 128_000,
        maxTokens: 4_096,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      }],
    });
    const models = createModels();
    models.setProvider(faux.provider);

    // Trigger 6 consecutive ENOENT read errors on different paths, then recover and finish cleanly.
    faux.setResponses([
      ...Array.from({ length: 6 }, (_, i) => () =>
        fauxAssistantMessage([fauxToolCall("read", { path: `/workspace/missing-${i}.txt` }, { id: `e${i}` })], { stopReason: "toolUse" })),
      () => fauxAssistantMessage([fauxToolCall("write", { path: REPORT_PATH, content: "# Done\nRecovered." }, { id: "ok1" })], { stopReason: "toolUse" }),
      () => fauxAssistantMessage("Recovered cleanly."),
    ]);

    let interrupted = false;
    const registry = createRegistry();
    registry.install(defineExtension({ name: "workspace", tools: createResearchPiTools(workspace) }));
    registry.install(
      createResearchGuardrailsExtension({
        readState: () => readResearchState(sql),
        db: () => sql,
        interrupt: async () => {
          interrupted = true;
        },
        isLightweight: () => true,
      }),
    );

    const harness = await Harness.open(new MemoryStorage(), { models, registry }, BACKGROUND_CONTEXT);
    try {
      const conv = await harness.createConversation({
        ownership: { kind: "ownerless" },
        agent: { model: { provider: "faux", modelId: "test-earnings" }, maxTurns: 12 },
      }, BACKGROUND_CONTEXT);
      const sub = await conv.submit({ type: "input", content: "Run with transient misses" }, BACKGROUND_CONTEXT);
      const settled = await sub.wait(BACKGROUND_CONTEXT);
      assert.equal(settled.status, "done");
      assert.equal(interrupted, false);
      assert.equal(await workspace.fs.readFile(REPORT_PATH, "utf8"), "# Done\nRecovered.");
    } finally {
      await harness.close(BACKGROUND_CONTEXT);
    }
  });

  it("returns unanswered turn_limit from real Pi Harness even when a report draft already exists on disk", async (t) => {
    const doDb = new DatabaseSync(":memory:");
    t.after(() => doDb.close());
    const { storage } = makeNodeSqlite(doDb);
    const workspace = new Workspace({ storage, sessionId: "turn-limit-check", backends: [] });
    await workspace.fs.mkdir(WORKSPACE_OUT, { recursive: true });

    const faux = fauxProvider({
      provider: "faux",
      models: [{
        id: "test-earnings",
        reasoning: false,
        input: ["text"],
        contextWindow: 128_000,
        maxTokens: 4_096,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      }],
    });
    const models = createModels();
    models.setProvider(faux.provider);

    faux.setResponses([
      () => fauxAssistantMessage([
        fauxToolCall("write", { path: REPORT_PATH, content: "# Draft\n\nIncomplete draft written before turn_limit." }, { id: "w1" }),
      ], { stopReason: "toolUse" }),
    ]);

    const registry = createRegistry();
    registry.install(defineExtension({ name: "workspace", tools: createResearchPiTools(workspace) }));
    const harness = await Harness.open(new MemoryStorage(), { models, registry }, BACKGROUND_CONTEXT);
    try {
      const conv = await harness.createConversation({
        ownership: { kind: "ownerless" },
        agent: { model: { provider: "faux", modelId: "test-earnings" }, maxTurns: 1 },
      }, BACKGROUND_CONTEXT);
      const sub = await conv.submit({ type: "input", content: "Write draft then exhaust turn limit" }, BACKGROUND_CONTEXT);
      const settled = await sub.wait(BACKGROUND_CONTEXT);
      assert.equal(settled.status, "unanswered");
      assert.equal(settled.reason, "turn_limit");
      assert.match(await workspace.fs.readFile(REPORT_PATH, "utf8"), /Incomplete draft/);
    } finally {
      await harness.close(BACKGROUND_CONTEXT);
    }
  });

  it("gives earnings 45 turns headroom, steers wrap-up at turn 40, and deduplicates prior-filing read steps per file", (t) => {
    const adapter = getSkillAdapter("earnings");
    assert.equal(adapter.maxTurns, 45);

    const doDb = new DatabaseSync(":memory:");
    t.after(() => doDb.close());
    const { sql } = makeNodeSqlite(doDb);
    ensureResearchTables(sql);

    const skillConfig = {
      skillId: "earnings" as const,
      version: 1,
      isActive: true,
      displayName: "财报分析",
      providerId: null,
      modelId: "test-earnings",
      reasoningEffort: "high" as const,
      webSearchEnabled: true,
      maxWallMs: 25 * 60_000,
      maxTokens: 10_000_000,
      maxSearches: 12,
      maxFollowupRounds: 2,
      defaultObjective: "分析财报",
      instructionsMd: "输出中文报告",
      updatedBy: "test",
      createdAt: "2026-12-01T00:00:00Z",
      isDefault: true,
    };
    const stateRow = {
      k: 1,
      run_id: "run_dedup_1",
      spec_json: "{}",
      skill_json: JSON.stringify(skillConfig),
      status: "running" as const,
      plan_json: null,
      plan_revision: 0,
      followup_round: 0,
      progress_summary: null,
      sources_json: "[]",
      web_state_json: "{}",
      reading_json: null,
      guardrail_json: null,
      data_as_of: "2026-12-09",
      session_id: null,
      conversation_id: null,
      operation_id: null,
      model_calls: 0,
      tokens_used: 0,
      searches_used: 0,
      execution_started_at: Date.now(),
      stopped: 0,
      updated_at: Date.now(),
    };

    assert.equal(
      resolveBeforeRequestSteer({ row: stateRow, skill: skillConfig, sql, turn: 39, elapsedMs: 60_000, hasDraft: false }).steer,
      undefined,
    );
    assert.match(
      resolveBeforeRequestSteer({ row: stateRow, skill: skillConfig, sql, turn: 40, elapsedMs: 60_000, hasDraft: false }).steer ?? "",
      /收尾阶段/,
    );

    const journal = createSkillJournal(sql);
    const q2Path = `${WORKSPACE_IN}/prior-filings/2026-08-26_10-Q_0001045810-26-000075.txt`;
    const q1Path = `${WORKSPACE_IN}/prior-filings/2026-05-20_10-Q_0001045810-26-000052.txt`;
    assert.equal(claimPriorFilingReadStep(journal, "run_dedup_1", `${WORKSPACE_IN}/prior-filings/`), null);
    assert.equal(claimPriorFilingReadStep(journal, "run_dedup_1", `${WORKSPACE_IN}/filing/fulltext.txt`), null);
    assert.equal(claimPriorFilingReadStep(journal, "run_dedup_1", q2Path), "2026-08-26_10-Q_0001045810-26-000075.txt");
    assert.equal(claimPriorFilingReadStep(journal, "run_dedup_1", q2Path), null);
    assert.equal(claimPriorFilingReadStep(journal, "run_dedup_1", q2Path), null);
    assert.equal(claimPriorFilingReadStep(journal, "run_dedup_1", q1Path), "2026-05-20_10-Q_0001045810-26-000052.txt");
    assert.equal(claimPriorFilingReadStep(journal, "run_dedup_2", q2Path), "2026-08-26_10-Q_0001045810-26-000075.txt");
  });
});
