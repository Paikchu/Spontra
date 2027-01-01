import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { sha256 } from "../../../../lib/sha256.ts";
import { launchResearchRun } from "../../binding.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import {
  createDeepSeekWebFetchSource,
  createDeepSeekWebSearchSource,
  emptySdkWebCounters,
  type StoredSdkWebPage,
} from "../../../../ai/pi/web-sources.ts";
import { readEventMessage } from "../../../../pipeline/messages.ts";
import { createResearchRunRow, syncResearchRunProjection } from "../../store/runs.ts";
import { getNewsRunResult, readNewsResult, reusableNewsRun, saveNewsFinding } from "../../store/news.ts";
import type { ResearchRunLaunchSpec } from "../../contract.ts";
import { emptyResearchWebSnapshot } from "../types.ts";
import { newsSkill, parseNewsLead, type NewsContext } from "./index.ts";
import { newsFinding } from "./result.ts";
import { isFreshNews, isFreshPublication, newsArticleFingerprint } from "../../news-contract.ts";

const emptyWorkspaceWebState = () => ({ ...emptyResearchWebSnapshot(), fetched: {} as Record<string, { id: string; url: string; finalUrl?: string; title: string; publishedAt?: string | null; text: string; sha256?: string }> });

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
    subjectKey: "manual:news:" + spec.ticker + ":" + fingerprint,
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

test("one public article is reserved across ticker feeds and completed results are reused", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(indexed.asOf) });
  const { sql, db } = fixture(t);
  const starts: ResearchRunLaunchSpec[] = [];
  const stub = "data:text/javascript," + encodeURIComponent("export const getAgentByName = async (ns, key) => ns.get(key)");
  const hooks = registerHooks({
    resolve(id, context, next) {
      return id === "agents" ? { shortCircuit: true, url: stub } : next(id, context);
    },
  });
  t.after(() => hooks.deregister());
  const env = {
    DB: db, AI_PROVIDERS: "[]",
    RESEARCH_AGENTS: { get: () => ({
      async startRun(input: ResearchRunLaunchSpec) {
        starts.push(input);
        return { ok: true, status: "planning" };
      },
    }) },
  } as unknown as AnalysisEnv;
  const launch = (ticker: string, triggerMode: "auto" | "admin" = "auto") =>
    launchResearchRun(env, {
      skillId: "news", news: { ...lead, ticker, url: lead.url + "#" + ticker }, ticker, triggerMode,
    });
  const [first, duplicate] = await Promise.all([launch("DEMO"), launch("XBUY")]);
  assert.equal(first.run.runId, duplicate.run.runId);
  assert.equal(starts.length, 1);
  const started = starts[0];
  const hash = await sha256(lead.url);
  assert.equal(started.subjectKey, "news:article:" + hash);
  assert.deepEqual(JSON.parse(started.referenceInputs[0].content), { ...lead, ticker: started.ticker });
  const other = { ticker: "OTHER", sourceFingerprint: hash };
  assert.equal((await getNewsRunResult(db, started.runId, other))?.status, "planning");
  const finding = { ...output(), ticker: started.ticker, eventKey: "portfolio-news:" + hash };
  await saveNewsFinding(db, started, finding, 10);
  const third = await launch(other.ticker);
  assert.equal(third.run.runId, first.run.runId);
  assert.equal(third.run.status, "completed");
  assert.deepEqual((await getNewsRunResult(db, started.runId, other))?.result, finding);
  assert.equal(starts.length, 1);
  const manual = await launch("DEMO", "admin");
  assert.equal(starts.length, 2);
  assert.equal(manual.run.subjectKey, "manual:news:DEMO:" + hash);
  assert.notEqual(manual.run.runId, first.run.runId);
  assert.equal(await getNewsRunResult(db, manual.run.runId, other), null);
  assert.equal(sql.prepare("SELECT count(*) n FROM pipeline_outbox").get()?.n, 1);
  const update = { ...lead, ticker: started.ticker, previous: { runId: started.runId }, revision: "e".repeat(64) };
  const revised = await launchResearchRun(env, { skillId: "news", news: update, ticker: started.ticker, triggerMode: "auto" });
  assert.notEqual(revised.run.runId, started.runId);
  assert.equal(revised.run.sourceFingerprint, await sha256(lead.url + "\n" + update.revision));
  const again = await launchResearchRun(env, { skillId: "news", news: update, ticker: started.ticker, triggerMode: "auto" });
  assert.equal(again.run.runId, revised.run.runId);
  assert.equal(starts.length, 3);
  await assert.rejects(launchResearchRun(env, {
    skillId:"news", triggerMode:"auto", ticker:lead.ticker,
    news: { ...lead, url: lead.url + "/past", publishedAt: "2024-12-01T10:00:00Z" },
  }), /时效窗口/);
  assert.equal(starts.length, 3);
});

test("automatic delivery binds the anchor and URL to the actual stored research, legacy jobs remain issuer-specific", async t => {
  const { sql, db } = fixture(t);
  const expected = { ticker: spec.ticker, sourceFingerprint: fingerprint };
  const other = { ...expected, ticker: "OTHER" };
  const legacy = { ...spec, runId: "res_news_DEMO_legacy", subjectKey: "news:DEMO:" + fingerprint };
  await createResearchRunRow(db, legacy, 0);
  assert.equal((await getNewsRunResult(db, legacy.runId, expected))?.status, "planning");
  assert.equal(await getNewsRunResult(db, legacy.runId, other), null);
  await saveNewsFinding(db, legacy, output(), 2);
  assert.deepEqual((await getNewsRunResult(db, legacy.runId, expected))?.result, output());
  assert.equal(await getNewsRunResult(db, legacy.runId, other), null);

  await createResearchRunRow(db, spec, 0);
  await saveNewsFinding(db, spec, output(), 3);
  assert.equal(await getNewsRunResult(db, spec.runId, { ...other, sourceFingerprint: "f".repeat(64) }), null);
  for (const [table, field] of [
    ["research_runs", "trigger_mode='admin'"],
    ["research_runs", "ticker='WRONG'"],
    ["research_runs", "source_fingerprint='wrong'"],
    ["research_runs", "subject_key='manual:news:DEMO:wrong'"],
    ["research_news_results", "subject_key='mismatched'"],
    ["research_news_results", "result_json=json_set(result_json,'$.ticker','WRONG')"],
    ["research_news_results", "result_json=json_set(result_json,'$.eventKey','portfolio-news:wrong')"],
  ]) {
    sql.exec("SAVEPOINT unsafe");
    sql.prepare(`UPDATE ${table} SET ${field} WHERE run_id=?`).run(spec.runId);
    assert.equal(await getNewsRunResult(db, spec.runId, other), null, field);
    sql.exec("ROLLBACK TO unsafe; RELEASE unsafe");
  }
});

test("participant roles use public context, are compact and do not inherit account fields", async t => {
  const { sql, db } = fixture(t);
  sql.exec(`INSERT INTO portfolio_news_domains VALUES ('DEMO','Demo','ir.example.org','/releases/'),
    ('BUY','Acquirer|Buyer','buyer.example.org','/press/'), ('OTHER','Unaffiliated','other.example.org','/')`);
  const workspace = await newsSkill.prepareWorkspace({ DB: db } as AnalysisEnv, {
    ...spec, referenceInputs: [{...ref, content: JSON.stringify({ ...lead, title: "Acquirer signs contract", owner: "private" })}],
  });
  assert.deepEqual(JSON.parse(workspace.contextSummary).officialSites.map((s: { ticker: string }) => s.ticker), ["DEMO", "BUY"]);
  assert.doesNotMatch(workspace.contextSummary, /private|Unaffiliated|other\.example\.org/);
  const participants = [
    { ticker: "buy", role: "  采购方\n采购设备", personal: "private" },
    { ticker: "BUY", role: "duplicate" }, { ticker: "", role: "none" }, { ticker: "DEMO", role: "" },
  ];
  assert.deepEqual(output({ participants }).participants, [{ ticker: "BUY", role: "采购方 采购设备" }]);
  assert.equal(output({ participants, verdict: "unchanged" }).participants, undefined);
  assert.equal(output({ participants: "malformed" }).participants, undefined);
});

test("publication and first public development each need a strict, non-future time in the rolling window", () => {
  const now = Date.parse("2026-03-01T12:30:00.000Z");
  const publishedAt = "2026-03-01T08:00:00Z";
  assert.ok(isFreshPublication("2026-02-28T20:30:00+08:00", now));
  assert.ok(!isFreshPublication("2026-02-28T20:29:59.999+08:00", now));
  assert.ok(isFreshNews({publishedAt, developmentAt:"2026-03-01"}, now));
  assert.ok(!isFreshNews({publishedAt, developmentAt:"2026-02-28"}, now));
  assert.ok(!isFreshNews({publishedAt}, now));
  assert.ok(!isFreshPublication("2026-03-01", now));
  for (const invalid of ["2026-02-29T15:30:00Z", "2026-02-29", "2026-03-01T08:00:00", "bad", "2026-03-01T12:30:00.001Z"]) {
    assert.ok(!isFreshPublication(invalid, now), invalid);
    assert.ok(!isFreshNews({publishedAt, developmentAt:invalid}, now), invalid);
  }
  assert.ok(!isFreshNews({publishedAt:"2026-01-01T00:00:00Z", developmentAt:publishedAt},now));
});

test("an automatic update must cite an actually read, current disclosure; recent reposts cannot refresh old facts", () => {
  const raw = { verdict: "confirmed", summary: "公司宣布获得许可。", sources:["filing-1"],
    freshness: { sourceId:"filing-1", basis:"disclosure" } };
  const assess = (publishedAt: string, changes = {}) => newsFinding(
    JSON.stringify({...raw, ...changes}), fingerprint,
    {...indexed, passages:[{...indexed.passages[0],publishedAt}]}, emptyWorkspaceWebState(), [], true,
  );
  const current = assess(lead.publishedAt);
  assert.equal(current.developmentAt, lead.publishedAt);
  assert.equal(current.developmentSource, indexed.passages[0].url);
  assert.equal(current.research.verdict, "confirmed");
  assert.equal(assess("2025-01-04T12:59:59Z").research.verdict,"unchanged");
  assert.equal(assess("2025-01-04T13:00:00Z").research.verdict,"confirmed");
  for (const stamp of ["", "2025-01-05T13:00:01Z", "2025-02-31", "invalid"]) {
    assert.equal(assess(stamp).research.verdict,"unverified");
  }
  for (const changes of [
    {sources:[]}, {freshness:{sourceId:"h1",basis:"disclosure"}}, {freshness:undefined},
    {freshness:{sourceId:"article",basis:"disclosure"}}, {developmentAt:lead.publishedAt, freshness:"fake"},
  ]) assert.equal(assess(lead.publishedAt,changes).research.verdict,"unverified");
});

test("a genuine first report may use the lead excerpt; a headline, old recap, or future delivery cannot establish timing", () => {
  const assess = (summary: string, excerpt = summary) => newsFinding(JSON.stringify({
    verdict:"confirmed",summary:"报道说公司将投产。", sources:["filing-1"],
    freshness:{sourceId:"article",basis:"first_report",excerpt},
  }),fingerprint,{...indexed,lead:{...lead,summary}},emptyWorkspaceWebState(),[],true);
  const first = assess("The company announced today that deliveries begin in 2027.");
  assert.equal(first.research.verdict,"reported");
  assert.equal(first.developmentAt,lead.publishedAt);
  assert.equal(first.developmentSource,lead.url);
  for (const text of [
    "", "Factory expansion", "Deliveries will begin on 2027-06-01.", "Today we recap expansion announced last year.",
    "First reported on Friday, the contract remains unsigned.", "The companies have an exclusive distribution agreement.",
    "Exclusive: The factory opened on August 7, 2024.", "独家报道：工厂于2024年9月20日正式开工。",
  ]) assert.equal(assess(text).research.verdict,"unverified",text);
  assert.equal(assess("Opening tomorrow", "Company just announced a new order").research.verdict, "unverified");
});

test("supplemental verification pins only completed public findings, rejects stale stages and isolates operator input", async t => {
  const {sql, db} = fixture(t);
  await createResearchRunRow(db,spec,0);
  const previous = {runId:spec.runId};
  const revision = "f".repeat(64);
  const updated = {...lead,previous,revision};
  const refs = [{...ref,content:JSON.stringify(updated)}];
  assert.deepEqual(parseNewsLead(lead.ticker, updated), lead);
  assert.deepEqual(parseNewsLead(lead.ticker,null,refs,true),updated);
  assert.throws(() => parseNewsLead(lead.ticker,{...lead,revision},[],true));
  assert.throws(() => parseNewsLead(lead.ticker,{...updated,revision:"invalid"},[],true));
  assert.equal(await newsArticleFingerprint(lead),await sha256(lead.url));
  assert.equal(await newsArticleFingerprint({...lead,previous}),await sha256(lead.url));
  const story = {subject:"甲厂扩建",milestone:"申请许可"};
  const result = {...output({story}),developmentAt:"2025-01-05T10:00:00Z"};
  const workspace = () => newsSkill.prepareWorkspace({ DB:db } as AnalysisEnv,{
    ...spec,runId:"res_news_DEMO_next",referenceInputs:refs,researchDate:new Date(Date.now()+5000).toISOString(),
  });
  await assert.rejects(workspace(),/前次自动/);
  await saveNewsFinding(db,spec,result,10);
  const content = (await workspace()).contextSummary;
  assert.deepEqual(JSON.parse(content).previous.story,story);
  assert.deepEqual(JSON.parse(content).recent,[]);
  assert.ok(!content.includes(spec.runId));
  assert.ok(!content.includes(revision));
  sql.exec("UPDATE research_runs SET trigger_mode='admin'");
  await assert.rejects(workspace(),/前次自动/);

  const assess = (change: string, milestone: string, publishedAt = lead.publishedAt) => newsFinding(JSON.stringify({
    verdict:"confirmed",story:{...story,milestone},change,summary:"公司取得施工许可。",sources:["filing-1"],
    freshness:{sourceId:"filing-1",basis:"disclosure"},
  }), fingerprint, {...indexed,previous:result,lead:updated,passages:[{...indexed.passages[0],publishedAt}]},
    emptyWorkspaceWebState(), [], true);
  assert.equal(assess("","取得许可").research.verdict,"unchanged");
  assert.equal(assess("没有实质性变化","取得许可").research.verdict,"unchanged");
  assert.equal(assess("新媒体再报道","申请许可").research.verdict,"unchanged");
  assert.equal(assess("已获得正式许可","取得许可",result.developmentAt).research.verdict,"unchanged");
  assert.equal(assess("已获得正式许可","取得许可").change,"已获得正式许可");
});

test("news SDK web search and fetch preserve instants and reject future hits without breaking date-only skills", async () => {
  const stamp = "2025-01-05T20:15:00+08:00";
  const ir = "https://ir.example.org/press/item";
  for (const asOf of [indexed.asOf, indexed.asOf.slice(0, 10)]) {
    const hasTime = asOf.includes("T");
    let counters = emptySdkWebCounters();
    let stored: StoredSdkWebPage | null = null;
    const search = createDeepSeekWebSearchSource({
      env: {} as AnalysisEnv,
      runId: "run",
      ticker: "DEMO",
      asOf,
      maxSearches: 1,
      getCounters: () => counters,
      saveCounters: (next) => {
        counters = next;
      },
      searchFn: async () => ({
        kind: "search",
        results: [
          { title: "News", url: ir, snippet: "News", publishedAt: stamp, score: null },
          { title: "Future", url: ir + "2", snippet: "Future", publishedAt: "2025-01-05T16:00:00Z", score: null },
        ],
      }),
    });
    const fetch = createDeepSeekWebFetchSource({
      env: {} as AnalysisEnv,
      runId: "run",
      ticker: "DEMO",
      asOf,
      maxReads: 1,
      getCounters: () => counters,
      saveCounters: (next) => {
        counters = next;
      },
      onPageStored: (page, next) => {
        stored = page;
        counters = next;
      },
      directSource: {
        async fetch(req) {
          const text = "company disclosure ".repeat(10);
          return {
            url: req.url,
            finalUrl: req.url,
            status: 200,
            contentType: "text/plain",
            via: "raw",
            content: text,
            totalChars: text.length,
            headers: {},
            bytes: text.length,
            redirects: [],
          };
        },
      },
    });
    const res = await search.search({ query: "new factory" });
    assert.equal(res.items.length, hasTime ? 1 : 2);
    await fetch.fetch({ url: ir });
    assert.equal((stored as StoredSdkWebPage | null)?.publishedAt, hasTime ? "2025-01-05T12:15:00.000Z" : "2025-01-05");
  }
});
