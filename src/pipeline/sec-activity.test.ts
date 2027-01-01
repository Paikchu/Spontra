import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { indexMaterialBlocks } from "../foundation/filing-material/markdown.ts";
import { parseMaterialText } from "../foundation/filing-material/runtime.ts";
import { sha256 } from "../lib/sha256.ts";
import { migratedDatabase } from "./migrated-database.test-fixture.ts";
import { runSecDiscovery } from "./discovery.ts";
import { D1CacheStore } from "../foundation/storage/sec-cache.ts";
import { readEventsResponse } from "../foundation/sec-filings/index.ts";
import { analyzeActivity, checkedActivity, matchesActivityDocument, ownershipActivity } from "./sec-activity.ts";
import type { AnalysisEnv } from "../operations.ts";
import { materialStateKey } from "../foundation/filing-material/index.ts";
import { dispatchPipelineEventsToUserAgents } from "../agents/user/chat/events.ts";
import type { UserAgentRpcStub } from "../agents/user/chat/binding.ts";
import type { UserProactiveEventInput } from "../agents/user/chat/contract.ts";
import { checkScheduledTask } from "../agents/user/chat/scheduled/check.ts";

const report = {
  headline: "公司披露测试环境安全事件",
  facts: "公司报告发现外部访问。",
  impact: "后续修复可能增加开支。",
  watch: "未披露具体损失，关注调查结果。",
  evidence: ["external access"],
};

test("SEC notice checks the original evidence and discloses partial reads", () => {
  assert.throws(() => checkedActivity(report, "no matching source", false, "now"));
  assert.match(checkedActivity(report, "external access", true, "now").analystView, /部分原文/);
});

test("all new SEC forms reach activity independently, and scheduled checks reuse a verified notice", async (t) => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const DB = migratedDatabase(sql);
  const cache = new D1CacheStore(DB);
  const ticker = "TEST",
    cik = "0000000011",
    now = new Date("2026-12-29T16:00:00Z");
  const at = now.toISOString();
  sql.exec("DELETE FROM financial_company_settings");
  sql.prepare("INSERT INTO financial_company_settings(ticker,enabled,updated_at) VALUES (?,1,?)").run(ticker, at);
  sql
    .prepare(
      "INSERT OR REPLACE INTO business_feature_settings(ticker,feature,generate,display,updated_at) VALUES (?,'filings',1,1,?)",
    )
    .run(ticker, at);
  await cache.setCache("catalog:issuer-directory:v2", [[ticker, "Example", "Test", cik]], at);
  await cache.setCache("catalog:listings:v1", [], at);
  const objects = new Map<string, string>();
  const env = {
    DB,
    SEC_USER_AGENT: "test",
    DEEPSEEK_API_KEY: "fixture",
    SEC_FILINGS: {
      put: async () => ({}),
      get: async (key: string) => (objects.has(key) ? new Response(objects.get(key)) : null),
    },
  } as unknown as AnalysisEnv;
  const id = (n: number) => cik + "-26-" + String(n).padStart(6, "0");
  const submissions = (forms: string[]) => async (url: RequestInfo | URL) =>
    String(url).includes("company_tickers")
      ? Response.json({ fields: ["ticker", "name", "cik"], data: [[ticker, "Example", 11]] })
      : Response.json({
          name: "Example",
          cik,
          tickers: [ticker],
          filings: {
            recent: {
              accessionNumber: forms.map((_, i) => id(forms.length - i)),
              form: forms,
              primaryDocument: forms.map((f) => (f === "4" ? "xslF345X05/ownership.xml" : "primary.htm")),
              filingDate: forms.map(() => "2026-12-29"),
              items: forms.map((_, i) => (i === 0 ? "1.05" : "")),
              acceptanceDateTime: forms.map(() => "2026-12-29T14:24:27Z"),
            },
          },
        });
  await runSecDiscovery(env, now, submissions(["10-K"]));
  const fetcher = submissions(["8-K", "4", "144", "SCHEDULE 13G/A", "FUTURE FORM", "10-Q", "10-K"]);
  const quick = await runSecDiscovery(env, now, fetcher, { activityOnly: true });
  assert.equal(quick.discovered.length, 6);
  assert.deepEqual((await runSecDiscovery(env, now, fetcher, { activityOnly: true })).discovered, []);
  await runSecDiscovery(env, now, fetcher);
  const recent = async () => (await readEventsResponse(DB, ticker)).events!.events;
  const events = await recent();
  assert.equal(events.length, 6);
  assert.equal(events[0]?.analysisStatus, "pending");
  assert.ok(events[1]?.documentUrl.endsWith("/ownership.xml"));
  assert.equal(events[5]?.financial, true);
  const accession = id(7);
  const filing = JSON.parse(
    String(sql.prepare("SELECT filing FROM sec_activity WHERE accession=?").get(accession)?.filing),
  );
  const ref = { ticker, accession, version: "one" };
  await cache.setCache(materialStateKey(ticker, accession), { status: "ready", ref, filing }, at);
  const source = {
    id: "d1",
    filename: "primary.htm",
    type: "8-K",
    url: filing.documentUrl,
    bytes: 15,
    sha256: "x",
    rawKey: "key",
    contentType: "text/plain",
    container: null,
  };
  const { blocks } = parseMaterialText(filing, source, "external access");
  const coverage = {
    expectedDocuments: 1,
    archivedDocuments: 1,
    documents: [],
    sourceBlocks: 1,
    retainedBlocks: 1,
    duplicates: [],
    excluded: [],
    tableCells: 0,
    checkedCells: 0,
    issues: [],
  };
  const index = await indexMaterialBlocks(
    "text",
    filing,
    [source],
    [],
    blocks,
    blocks.map((block) => ({ block, section: "main" })),
    coverage,
    new Map(),
  );
  const exhibit = "the access was terminated";
  objects.set("exhibit", exhibit);
  await cache.setCache(
    "filing-material:attachment-raw:v1:" + ticker + ":" + accession + ":doc2",
    { rawKey: "exhibit", sha256: await sha256(exhibit) },
    at,
  );
  objects.set(
    "sec-materials/v1/" + ticker + "/" + accession + "/one/index.json",
    JSON.stringify({
      ref,
      filing,
      ...index,
      documents: [source],
      attachments: [
        {
          id: "doc2",
          filename: "letter.txt",
          type: "EX-99.1",
          contentType: "text/plain",
          tier: "lazy-exhibit",
          url: filing.documentUrl.replace("primary.htm", "letter.txt"),
        },
      ],
      tables: [],
      coverage,
    }),
  );
  const watch = (previous: { seen?: string[]; pendingSEC?: string[] }) =>
    checkScheduledTask(
      env,
      {
        plan: {
          source: { kind: "sec", ticker, forms: ["8-K"] },
          notify: "on_change",
          timezone: "UTC",
          schedule: { kind: "interval", minutes: 60 },
          stopAfterMatch: false,
          until: null,
        },
        startedAt: now.getTime() - 7200000,
        now: now.getTime(),
        previous,
        runId: "test",
      },
      "test",
      fetcher,
    );

  const early = await watch({});
  assert.equal(early.matched, true);
  assert.deepEqual(early.observation.pendingSEC, [accession]);
  t.mock.method(console, "warn", () => {});
  await analyzeActivity(env, ticker, async () => ({ ...report, evidence: ["missing evidence"] }));
  assert.equal((await recent())[0]?.summary, null);
  assert.equal(sql.prepare("SELECT attempts FROM sec_activity WHERE accession=?").get(accession)?.attempts, 1);
  assert.equal(sql.prepare("SELECT count(*) n FROM pipeline_outbox WHERE type='activity.published'").get()?.n, 0);
  sql.prepare("UPDATE sec_activity SET retry_at=0 WHERE accession=?").run(accession);
  let calls = 0;
  const run = () =>
    analyzeActivity(env, ticker, async () => {
      calls++;
      return { ...report, type: "other", reason: "安全风险需要进一步核实。", importance: "key", evidenceIds: [1] };
    });
  await Promise.all([run(), run()]);
  assert.equal(calls, 1);
  const ready = (await recent())[0]!;
  assert.equal(ready.summary?.headline, report.headline);
  assert.equal(sql.prepare("SELECT count(*) n FROM pipeline_outbox WHERE type='activity.published'").get()?.n, 1);
  sql.exec(`INSERT INTO app_profiles(id,email,created_at) VALUES ('watch','watch@example.com','now');
    INSERT INTO app_profile_watchlist(profile_id,ticker,added_at) VALUES ('watch','TEST','now');
    INSERT INTO user_agent_subscribers(user_sub,email,last_seen_at) VALUES ('watch','watch@example.com','now'),('other','other@example.com','now')`);
  const received: UserProactiveEventInput[] = [];
  const deliver = () =>
    dispatchPipelineEventsToUserAgents(
      { ...env, USER_AGENTS: {} as NonNullable<AnalysisEnv["USER_AGENTS"]> },
      [{ type: "activity.published", ticker, detail: { accession } }],
      async (_, sub) => {
        assert.equal(sub, "watch");
        return {
          ingestProactiveEvent: async (_caller, ev) => {
            received.push(ev);
            return { accepted: true };
          },
        } as UserAgentRpcStub;
      },
    );
  assert.equal((await deliver()).triggered, 1);
  const alert = received[0];
  assert.ok(alert?.kind === "filing_published");
  assert.equal(alert.accessionNumber, accession);
  assert.equal(alert.summary, ready.summary?.analystView);
  assert.equal(ready.reviewStatus, "pending");
  await analyzeActivity(env, ticker, async () => {
    throw new Error("review timeout");
  });
  assert.equal((await recent())[0].summary?.headline, report.headline);
  assert.equal(
    sql.prepare("SELECT review_attempts FROM sec_activity WHERE accession=?").get(accession)?.review_attempts,
    1,
  );
  sql.prepare("UPDATE sec_activity SET retry_at=0 WHERE accession=?").run(accession);
  await analyzeActivity(env, ticker, async () => ({ ...report, evidence: [...report.evidence, exhibit] }));
  assert.equal((await recent())[0].reviewStatus, "ready");
  assert.match((await recent())[0].summary!.analystView, /影响分析/);
  assert.equal(
    sql
      .prepare(
        "SELECT COUNT(*) n FROM pipeline_outbox WHERE type='activity.published' AND json_extract(detail,'$.mode') IS NULL",
      )
      .get()?.n,
    1,
  );
  sql.exec("UPDATE sec_activity SET notify=0");
  assert.equal((await deliver()).dispatched, 0);
  const task = await watch(early.observation);
  assert.ok(task.summary.includes(ready.summary!.analystView));
  assert.equal((await watch(task.observation)).matched, false);
  const quarterly = id(2);
  assert.equal(sql.prepare("SELECT fallback FROM sec_activity WHERE accession=?").get(quarterly)?.fallback, 0);
  sql
    .prepare(
      `INSERT INTO research_runs(run_id,skill_id,skill_version,trigger_mode,subject_key,ticker,accession_number,objective,status,created_at,updated_at)
      VALUES ('r1','earnings',1,'auto',?,?,?,'test','failed','now','now')`,
    )
    .run("earnings:TEST:" + quarterly, ticker, quarterly);
  await runSecDiscovery(env, now, fetcher);
  assert.equal(sql.prepare("SELECT fallback FROM sec_activity WHERE accession=?").get(quarterly)?.fallback, 1);
  sql.exec("UPDATE business_feature_settings SET display=0 WHERE ticker='TEST'");
  assert.equal((await readEventsResponse(DB, ticker)).events, null);
});

test("SEC stylesheet aliases require the original XML block from the exact accession", () => {
  const root = "https://www.sec.gov/Archives/edgar/data/11/000000001126000009/";
  const f = {
    ticker: "TEST",
    cik: "11",
    accession: "0000000011-26-000009",
    companyName: "Example",
    form: "4",
    primaryDocument: "filing.xml",
    documentUrl: root + "filing.xml",
    filedAt: "2026-12-29",
    reportDate: "",
    indexUrl: root,
  };
  const view = "xslF345X06/filing.xml";
  const snap = {
    filing: { ...f, primaryDocument: view, documentUrl: root + view },
    documents: [{ id: "xml", filename: "filing.xml", url: f.documentUrl, container: null }],
    blocks: [{ documentId: "xml", filename: "filing.xml", sourceUrl: f.documentUrl }],
  } as Parameters<typeof matchesActivityDocument>[1];
  assert.ok(matchesActivityDocument(f, snap));
  assert.ok(!matchesActivityDocument(f, { ...snap, blocks: [] }));
  assert.ok(!matchesActivityDocument({ ...f, cik: "12" }, snap));
  assert.ok(!matchesActivityDocument({ ...f, accession: "0000000011-26-000010" }, snap));
  assert.ok(!matchesActivityDocument(f, { ...snap, filing: { ...snap.filing, documentUrl: root + "other.xml" } }));
});

test("verified Form 4 gifts remain transfers and ambiguous ownership never gets a computed narrative", () => {
  const f = { form: "4", cik: "0000000011" };
  const xml = `<ownershipDocument><issuer><issuerCik>11</issuerCik></issuer>
    <reportingOwner><rptOwnerCik>12</rptOwnerCik><rptOwnerName>Example Director</rptOwnerName></reportingOwner>
    <nonDerivativeTransaction><securityTitle><value>Common Stock</value></securityTitle>
    <transactionDate><value>2026-12-22</value></transactionDate><transactionCode>G</transactionCode>
    <transactionShares><value>1234</value></transactionShares>
    <transactionAcquiredDisposedCode><value>D</value></transactionAcquiredDisposedCode>
    <sharesOwnedFollowingTransaction><value>5000</value></sharesOwnedFollowingTransaction>
    <directOrIndirectOwnership><value>I</value></directOrIndirectOwnership></nonDerivativeTransaction></ownershipDocument>`;
  const report = ownershipActivity(f, xml, "today");
  assert.match(report!.headline, /赠出 1,234/);
  assert.match(report!.analystView, /间接持股为5,000/);
  assert.equal(ownershipActivity({ ...f, cik: "13" }, xml, "today"), null);
  assert.equal(ownershipActivity(f, xml + "<derivativeTransaction>", "today"), null);
  assert.equal(ownershipActivity(f, xml.replace(">G<", ">M<"), "today"), null);
});

test("opt-in historical batches are bounded, idempotent and never start fresh alerts", async (t) => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const DB = migratedDatabase(sql);
  const cache = new D1CacheStore(DB);
  const ticker = "TEST",
    cik = "0000000011",
    now = new Date("2026-12-28T00:00:00Z");
  sql.exec(
    "DELETE FROM financial_company_settings; INSERT INTO financial_company_settings (ticker,enabled,updated_at) VALUES ('TEST',1,'now')",
  );
  await cache.setCache("catalog:issuer-directory:v2", [[ticker, "Example", "Test", cik]], now.toISOString());
  await cache.setCache("catalog:listings:v1", [], now.toISOString());
  const ids = [5, 4, 3, 2, 1].map((n) => cik + "-26-00000" + n);
  const fetcher = async () =>
    Response.json({
      name: "Example",
      filings: {
        recent: {
          accessionNumber: ids,
          form: ["6-K", "4", "4", "8-K", "10-Q"],
          primaryDocument: ids.map(() => "filing.htm"),
          filingDate: ids.map(() => "2026-11-01"),
        },
      },
    });
  const env = { DB, SEC_USER_AGENT: "test", SEC_BRIEF_BACKFILL: "" } as AnalysisEnv;
  await runSecDiscovery(env, now, fetcher);
  const rows = () => sql.prepare("SELECT notify,historical FROM sec_activity").all();
  assert.equal(rows().length, 0);
  env.SEC_BRIEF_BACKFILL = ticker;
  await runSecDiscovery(env, now, fetcher);
  assert.equal(rows().length, 3);
  await runSecDiscovery(env, now, fetcher);
  await runSecDiscovery(env, now, fetcher);
  assert.equal(rows().length, 5);
  assert.ok(rows().every((r) => r.notify === 0 && r.historical === 1));
  assert.equal(sql.prepare("SELECT count(*) n FROM pipeline_outbox WHERE type='filing.discovered'").get()?.n, 0);
});
