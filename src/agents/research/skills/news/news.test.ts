import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type { AnalysisEnv } from "../../../../operations.ts";
import { emptyWorkspaceWebState } from "../../../../ai/computer/index.ts";
import { readEventMessage } from "../../../../pipeline/messages.ts";
import { createResearchRunRow, syncResearchRunProjection } from "../../store/runs.ts";
import { getNewsRunResult, readNewsResult, reusableNewsRun, saveNewsFinding } from "../../store/news.ts";
import type { ResearchRunLaunchSpec } from "../../contract.ts";
import { newsSkill, parseNewsLead, type NewsContext } from "./index.ts";
import { newsFinding } from "./result.ts";

const lead = {
  ticker: "DEMO",
  title: "Factory expansion",
  summary: "Opening moved to January",
  url: "https://press.example.org/story",
  publishedAt: "2025-01-05T12:00:00.000Z",
};
const ref = { kind: "text" as const, label: "news", content: JSON.stringify(lead) };
const fingerprint = "a".repeat(64);
const spec: ResearchRunLaunchSpec = {
  runId: "res_news_DEMO_aabbcc",
  skillId: "news",
  skillVersion: 1,
  triggerMode: "auto",
  pauseForPlanApproval: false,
  subjectKey: newsSkill.subjectKey({ ticker: lead.ticker, sourceFingerprint: fingerprint }),
  ticker: lead.ticker,
  accessionNumber: null,
  sourceFingerprint: fingerprint,
  objective: "评估事件",
  referenceInputs: [ref],
  parentRunId: null,
};
const indexed: NewsContext = {
  lead,
  asOf: "2025-01-05T13:00:00.000Z",
  prior: [],
  issuers: [],
  index: [],
  passages: [
    {
      id: "filing-1",
      title: "Filing",
      url: "https://archive.example.org/demo",
      publishedAt: "2024-08-01",
      text: "A new facility in January.",
    },
  ],
};
const output = (overrides = {}) =>
  newsFinding(
    JSON.stringify({
      verdict: "confirmed",
      summary: "公司调整了投产日期。",
      sources: ["filing-1"],
      ...overrides,
    }),
    fingerprint,
    indexed,
    emptyWorkspaceWebState(),
    [],
  );

function fixture(t: TestContext) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const directory = new URL("../../../../../migrations/", import.meta.url);
  for (const file of readdirSync(directory)
    .filter((n) => n.endsWith(".sql"))
    .sort()) {
    sql.exec(readFileSync(new URL(file, directory), "utf8"));
  }
  const prepare = (q: string, args: SQLInputValue[] = []) => ({
    bind: (...values: SQLInputValue[]) => prepare(q, values),
    first: async () => sql.prepare(q).get(...args) ?? null,
    all: async () => ({ results: sql.prepare(q).all(...args) }),
    run: async () => ({ meta: sql.prepare(q).run(...args) }),
  });
  const db = {
    prepare,
    async batch(statements: { run(): Promise<unknown> }[]) {
      sql.exec("BEGIN");
      try {
        for (const statement of statements) await statement.run();
        sql.exec("COMMIT");
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
  return { sql, db };
}

test("news uses only public article fields and may finish without any evidence tool calls", () => {
  assert.deepEqual(parseNewsLead(lead.ticker, { ...lead, owner: "private", positions: [1, 2] }), lead);
  assert.deepEqual(parseNewsLead(lead.ticker, undefined, [ref]), lead);
  assert.throws(() => parseNewsLead(lead.ticker, { ...lead, url: "http://localhost" }));
  assert.throws(() => parseNewsLead("OTHER", lead));
  assert.equal(output({ verdict: "unchanged", sources: [] }).research.verdict, "unchanged");
  assert.equal(output({ verdict: "unverified", sources: [] }).research.verdict, "unverified");
  assert.equal(output({ verdict: "reported", sources: [] }).research.verdict, "reported");
  assert.equal(output().research.verdict, "confirmed");
  assert.equal(output().research.sources[0].quote, "");
  const paraphrase = output({ sources: [{ id: "filing-1", quote: "not a literal quotation" }] });
  assert.equal(paraphrase.research.verdict, "confirmed");
  assert.equal(paraphrase.research.sources[0].quote, "");
  const invented = output({
    ticker: "OTHER",
    sourceUrl: "https://unread.example.org",
    sources: ["https://unread.example.org"],
  });
  assert.equal(invented.ticker, lead.ticker);
  assert.equal(invented.sourceUrl, lead.url);
  assert.equal(invented.research.verdict, "reported");
  assert.deepEqual(invented.research.sources, []);
});

test("notification copy is optional, public, and never required to settle an event", () => {
  const preview = { title: "新工厂提前投产", body: "公司预计首批产品将在一月交付。" };
  const finding = output({ preview: { ...preview, account: "private" } });
  assert.deepEqual(finding.preview, preview);
  assert.equal(output({ preview: { title: "incomplete" } }).preview, undefined);
  assert.equal(output({ preview, verdict: "unchanged" }).preview, undefined);
  assert.equal(output({ preview, verdict: "unverified" }).preview, undefined);
  assert.equal(output({ preview, sources: [] }).research.verdict, "reported");
});

test("a redirect or provider without a known final URL cannot confirm a company announcement", () => {
  const context = { ...indexed, issuers: [{ host: "ir.example.org", path_prefix: "/press/", company_name: "Demo" }] };
  const official = "https://ir.example.org/press/item";
  const read = (finalUrl?: string) => {
    const web = emptyWorkspaceWebState();
    web.fetched.test = {
      id: "test",
      url: official,
      title: "Demo",
      publishedAt: null,
      text: "Announcement",
      sha256: "",
      finalUrl,
    };
    return newsFinding(
      JSON.stringify({ verdict: "confirmed", summary: "新进展", sources: ["test"] }),
      fingerprint,
      context,
      web,
      [],
    ).research;
  };
  assert.equal(read(official).verdict, "confirmed");
  assert.equal(read().verdict, "reported");
  assert.equal(read(lead.url).verdict, "reported");
  assert.equal(read(lead.url).sources[0].url, lead.url);
});

test("automatic news commits once, isolates manual context and restores its pinned input", async (t) => {
  const { sql, db } = fixture(t);
  await createResearchRunRow(db, spec, 0);
  const story = { subject: "工厂扩建", milestone: "投产日调整为一月" };
  const result = output({ story });
  assert.deepEqual(result.story, story);
  assert.equal(output({ story: { subject: "缺少进展" } }).story, undefined);
  assert.equal(output({ story, verdict: "unchanged" }).story, undefined);
  await saveNewsFinding(db, spec, result, 10);
  await saveNewsFinding(db, spec, output({ summary: "no replacement" }), 20);
  assert.deepEqual(await getNewsRunResult(db, spec.runId), { status: "completed", result });
  assert.equal((await reusableNewsRun(db, spec.subjectKey))?.runId, spec.runId);
  assert.equal(await reusableNewsRun(db, "manual:" + spec.subjectKey), null);
  const manual = {
    ...spec,
    runId: "res_news_DEMO_admin",
    subjectKey: "manual:" + spec.subjectKey,
    triggerMode: "admin" as const,
  };
  await createResearchRunRow(db, manual, 0);
  await saveNewsFinding(db, manual, output({ summary: "private operator example" }), 15);
  const events = sql.prepare("SELECT type,detail FROM pipeline_outbox").all();
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "news.researched");
  assert.deepEqual(JSON.parse(String(events[0].detail)), { runId: spec.runId });
  const pinned = new Map<string, string>();
  const journal = {
    get: (k: string) => pinned.get(k) ?? null,
    putOnce: (k: string, v: string) => {
      pinned.set(k, v);
      return v;
    },
  };
  const input = { ...spec, journal, researchDate: new Date(Date.now() + 1000).toISOString() };
  const workspace = await newsSkill.prepareWorkspace({ DB: db } as AnalysisEnv, input);
  assert.deepEqual(JSON.parse(workspace.contextSummary).recent[0].story, story);
  assert.deepEqual(
    JSON.parse(workspace.contextSummary).recent.map((r: { summary: string }) => r.summary),
    [result.summary],
  );
  const manualInput = await newsSkill.prepareWorkspace({ DB: db } as AnalysisEnv, {
    ...manual,
    researchDate: input.researchDate,
  });
  assert.deepEqual(JSON.parse(manualInput.contextSummary).recent, []);
  const cold = await newsSkill.prepareWorkspace({} as AnalysisEnv, { ...input, restoring: true });
  assert.equal(cold.contextSummary, workspace.contextSummary);
  assert.equal((await readNewsResult(db, manual.runId))?.summary, "private operator example");
});

test("event persistence is atomic, and cancelled or abandoned authors cannot send late results", async (t) => {
  const { sql, db } = fixture(t);
  await createResearchRunRow(db, spec, 0, "2020-01-01T00:00:00Z");
  sql.exec("CREATE TRIGGER stop_news BEFORE INSERT ON pipeline_outbox BEGIN SELECT RAISE(ABORT,'interrupted'); END");
  await assert.rejects(saveNewsFinding(db, spec, output(), 55), /interrupted/);
  assert.equal(await readNewsResult(db, spec.runId), null);
  sql.exec("DROP TRIGGER stop_news");
  assert.equal((await getNewsRunResult(db, spec.runId))?.status, "failed");
  await syncResearchRunProjection(db, spec.runId, { status: "running" });
  assert.equal((await getNewsRunResult(db, spec.runId))?.status, "failed");
  await saveNewsFinding(db, spec, output(), 55);
  assert.equal(await readNewsResult(db, spec.runId), null);
  const retry = { ...spec, runId: "res_news_DEMO_retry" };
  await createResearchRunRow(db, retry, 0);
  sql.exec("UPDATE research_runs SET status='cancelled' WHERE status='planning'");
  await saveNewsFinding(db, retry, output(), 55);
  assert.equal((await getNewsRunResult(db, retry.runId))?.status, "cancelled");
  assert.equal(sql.prepare("SELECT count(*) AS n FROM pipeline_outbox").get()?.n, 0);
});

test("news events support international symbols but require a news run ID", () => {
  const message = {
    v: 1,
    kind: "event",
    id: "event",
    type: "news.researched",
    ticker: "0700.HK",
    task: null,
    detail: { runId: "res_news_0700.HK_abc-123" },
  };
  assert.ok(readEventMessage(message));
  assert.equal(readEventMessage({ ...message, detail: { runId: "res_business_TEST_ab" } }), null);
  assert.equal(readEventMessage({ ...message, type: "research.published" }), null);
});
