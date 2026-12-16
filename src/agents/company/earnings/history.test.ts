import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { sha256 } from "../../../lib/sha256.ts";
import { materialSnapshotKey, materialStateKey } from "../../../foundation/filing-material/store.ts";
import type { MaterialSnapshot, MaterialState } from "../../../foundation/filing-material/contract.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { SecFiling } from "./sec/sec.ts";
import { licensingConditions, licensingIssues, precisionIssues } from "./research-review.ts";
import { freezeFilingExpectations } from "./expectations.ts";
import {
  earlierHistoryMaterial,
  priorPeriods,
  buildHistorySeries,
  readPriorJudgments,
  disclosureCutoff,
} from "./history.ts";

const current: SecFiling = {
  ticker: "TEST",
  companyName: "Example",
  filingDate: "2026-12-09",
  reportDate: "2026-10-25",
  accessionNumber: "target",
  cik: "0000001234",
  cikNumber: 1234,
  description: "",
  items: "",
  form: "10-Q",
  primaryDocument: "report.htm",
  documentUrl: "https://example.test/report",
  indexUrl: "https://example.test/index",
};
type Ready = Extract<MaterialState, { status: "ready" }>;
function ready(accession: string, reportDate: string, form = "10-Q", filedAt = reportDate): Ready {
  const ref = { ticker: current.ticker, accession, version: "version-" + accession };
  return {
    status: "ready",
    ref,
    filing: {
      ticker: current.ticker,
      accession,
      companyName: current.companyName,
      form,
      reportDate,
      filedAt,
      cik: "1234",
      primaryDocument: "report.htm",
      documentUrl: current.documentUrl,
      indexUrl: current.indexUrl,
    },
    preparedAt: "2026-12-16",
    preparationVersion: "sample",
    snapshotKey: materialSnapshotKey(ref),
    markdownKey: "",
  };
}
function snapshot(state: Ready, text?: string): MaterialSnapshot {
  const { filing, ref } = state;
  return {
    format: "filing-material.index.v2",
    ref,
    filing,
    createdAt: state.preparedAt,
    documents: [
      {
        id: "d",
        type: filing.form,
        filename: filing.primaryDocument,
        url: filing.documentUrl,
        contentType: "text/html",
        rawKey: "raw",
        bytes: 10,
        sha256: "abc",
        container: null,
      },
    ],
    blocks: text
      ? [
          {
            id: "p",
            kind: "paragraph",
            filename: filing.primaryDocument,
            title: "Results",
            sourceUrl: filing.documentUrl,
            path: [],
            documentId: "d",
            tableId: null,
            locator: { start: 0, end: 0, page: null },
            text,
            storage: "inline",
            range: null,
          },
        ]
      : [],
    facts: [],
    tables: [],
    markdown: { key: "", bytes: 0, chars: 0 },
    toc: [],
    coverage: {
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
    },
  };
}
const quarterEnds = ["2026-07-26", "2026-04-26", "2026-01-25", "2025-10-26"];
function histories() {
  return quarterEnds.map((date, i) => ready("quarter" + i, date, i === 2 ? "10-K" : "10-Q"));
}

test("as-of excludes future and unproved same-day disclosures but admits a known earlier acceptance and immutable archival copies", () => {
  const previous = ready("old", "2026-07-26", "10-Q", "2026-08-19");
  const sibling = ready("same", "2026-07-26", "10-Q/A", current.filingDate);
  const filing = { ...current, acceptedAt: "2026-12-09T13:25:00-05:00" };
  assert.equal(disclosureCutoff(current), "2026-12-09T00:00:00.000Z");
  assert.equal(earlierHistoryMaterial(previous, current), true);
  assert.equal(earlierHistoryMaterial(sibling, filing), false);
  sibling.filing.acceptedAt = "2026-12-09T18:24:59Z";
  assert.equal(earlierHistoryMaterial(sibling, filing), true);
  assert.equal(earlierHistoryMaterial(sibling, current), false);
  sibling.filing.acceptedAt = "2026-12-09T18:25:00Z";
  assert.equal(earlierHistoryMaterial(sibling, filing), false);
  previous.filing.acceptedAt = "2026-12-10T06:00:00Z";
  assert.equal(earlierHistoryMaterial(previous, filing), false);
  previous.filing.acceptedAt = undefined;
  previous.filing.cik = "8765";
  assert.equal(earlierHistoryMaterial(previous, current), false);
  previous.filing.cik = current.cik;
  previous.ref.ticker = "OTHER";
  assert.equal(earlierHistoryMaterial(previous, current), false);
});

test("select the latest four distinct fiscal periods with no event dates or partial amendments substituting for full statements", () => {
  const releases = new Map([["results", "2026-07-26"]]);
  const candidates = [
    ready("notice", "2026-10-24", "8-K"),
    ready("future-period", "2027-01-20"),
    ready("past", "2025-07-30"),
    ready("results", "2026-08-31", "8-K"),
    ready("same", "2026-10-25", "10-Q"),
    ready("correction", "2026-07-26", "10-Q/A", "2026-10-02"),
    ...histories(),
  ];
  const periods = priorPeriods(candidates, current.reportDate, releases);
  assert.deepEqual(
    periods.map((p) => p.periodEnd),
    quarterEnds,
  );
  assert.equal(periods[0]!.ref.accession, "quarter0");
  assert.equal(periods[2]!.form, "10-K");
  assert.deepEqual(priorPeriods(candidates, null, releases), []);
  assert.deepEqual(
    priorPeriods([candidates[3]!], current.reportDate, releases).map((p) => p.periodEnd),
    ["2026-07-26"],
  );
});

test("typed temporal facts preserve periods and units, suppress conflicting versions, and never treat annual values as Q4", () => {
  const now = snapshot(ready(current.accessionNumber, current.reportDate));
  const prior = snapshot(histories()[0]!);
  const fact = {
    factId: "current-revenue",
    passageId: "b",
    ordinal: 0,
    row: 1,
    col: 1,
    label: "Revenue",
    concept: "us-gaap:Revenues",
    dimensions: "",
    periodStart: null,
    periodEnd: current.reportDate,
    periodMonths: 3,
    value: 120,
    shown: "120",
    unit: "USD_millions",
    tagged: true,
  };
  now.facts = [
    fact,
    { ...fact, factId: "conflictA", periodEnd: quarterEnds[1]!, value: 80 },
    { ...fact, factId: "otherDivision", dimensions: "Axis=Other", periodEnd: quarterEnds[3]! },
  ];
  prior.facts = [
    { ...fact, factId: "p", periodEnd: quarterEnds[0]!, value: 100e6, unit: "USD" },
    { ...fact, factId: "duplicate", periodEnd: quarterEnds[0]!, value: 100e6, unit: "USD" },
    { ...fact, factId: "conflictB", periodEnd: quarterEnds[1]!, value: 90 },
    { ...fact, factId: "annual", periodEnd: quarterEnds[2]!, value: 101, periodMonths: 12 },
    { ...fact, factId: "foreign", periodEnd: quarterEnds[3]!, unit: "EUR" },
    { ...fact, factId: "ambiguous", periodEnd: quarterEnds[3]!, periodMonths: null },
    { ...fact, factId: "ungrounded", periodEnd: quarterEnds[3]!, tagged: false },
    { ...fact, factId: "future", periodEnd: "2027-01-30" },
  ];
  const lines = buildHistorySeries([now, prior], current.reportDate);
  assert.equal(lines.length, 1);
  assert.equal(lines[0]!.months, 3);
  assert.deepEqual(
    lines[0]!.points.map((p) => [p.ref, p.accession, p.end, p.valueBase, p.display]),
    [
      ["p", "quarter0", quarterEnds[0], 100e6, "$100M"],
      ["current-revenue", "target", current.reportDate, 120e6, "$120M"],
    ],
  );
  assert.deepEqual(lines[0]!.conflicts, [quarterEnds[1]]);
  assert.deepEqual(buildHistorySeries([now, prior], null), []);
  const release = snapshot(ready("release", "2026-11-09", "8-K"));
  prior.facts.push({ ...fact, factId: "prev2", periodEnd: quarterEnds[3]!, value: 91 });
  const older = buildHistorySeries([release, prior], current.reportDate);
  assert.equal(older.length, 1);
  assert.equal(older[0]?.priorOnly, true);
  assert.ok(older[0]?.points.every((p) => p.end < current.reportDate));
});

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
 CREATE TABLE sec_cache(cache_key TEXT PRIMARY KEY,payload TEXT,fetched_at TEXT);
 CREATE TABLE sec_filings(ticker TEXT,accession_number TEXT,document_url TEXT,form TEXT,filing_date TEXT,report_date TEXT);
 CREATE TABLE sec_filing_summaries(ticker TEXT,accession_number TEXT,payload TEXT);
 CREATE TABLE analysis_artifacts(artifact_id TEXT PRIMARY KEY,ticker TEXT,kind TEXT,subject TEXT,published_version INTEGER,published_hash TEXT,published_at TEXT);
 CREATE TABLE analysis_artifact_versions(artifact_id TEXT,version INTEGER,status TEXT,r2_key TEXT,hash TEXT,created_at TEXT);
 CREATE TABLE analysis_artifact_checks(artifact_id TEXT,version INTEGER,stage TEXT,created_at TEXT,result TEXT);
 CREATE TABLE sec_company_memory_threads(ticker TEXT,updated_at TEXT,summary TEXT);
 CREATE TABLE sec_memory_items(memory_id TEXT,ticker TEXT,memory_type TEXT,topic_key TEXT,statement TEXT,confidence TEXT,first_seen_period TEXT,last_confirmed_period TEXT,horizon TEXT,next_test TEXT,falsifier TEXT,due_period TEXT,status TEXT,updated_at TEXT,materiality_score INTEGER);
 CREATE TABLE valuation_versions(ticker TEXT,version_id TEXT,generated_at TEXT,research_as_of TEXT,report_status TEXT);
 CREATE TABLE sec_business_tags(ticker TEXT,sector TEXT,updated_at TEXT,status TEXT);
 `);
  const objects = new Map<string, string>();
  const env = {
    ANALYSIS_REVIEW_ENABLED: "true",
    DB: {
      prepare: (sql: string) => ({
        bind: (...args: SQLInputValue[]) => ({
          all: async () => ({ results: db.prepare(sql).all(...args) }),
          first: async () => db.prepare(sql).get(...args) ?? null,
        }),
      }),
    },
    SEC_FILINGS: { get: async (key: string) => (objects.has(key) ? { text: async () => objects.get(key)! } : null) },
  } as unknown as AnalysisEnv;
  function addState(m: Ready, text?: string) {
    db.prepare("INSERT INTO sec_cache VALUES(?,?,?)").run(
      materialStateKey("TEST", m.ref.accession),
      JSON.stringify(m),
      m.preparedAt,
    );
    objects.set(materialSnapshotKey(m.ref), JSON.stringify(snapshot(m, text)));
  }
  async function addReport(
    period: string,
    version: number,
    at: string,
    status: "superseded" | "published" | "draft",
    proof: boolean,
    memory?: string,
  ) {
    const subject = "earnings:" + period,
      id = "filing-report:TEST:" + subject,
      html = "<p>Demand test " + period + " v" + version + "</p>",
      hash = await sha256(html + "\n"),
      key = id + "/" + version;
    const item = {
      id: "orders",
      statement: memory,
      test: "Inspect orders",
      falsifier: "Orders decline",
      refs: ["doc"],
      duePeriod: null,
    };
    db.prepare("INSERT OR IGNORE INTO analysis_artifacts VALUES(?, 'TEST', 'filing-report', ?, null, null, null)").run(
      id,
      subject,
    );
    db.prepare("INSERT INTO analysis_artifact_versions VALUES(?,?,?,?,?,?)").run(id, version, status, key, hash, at);
    if (proof)
      db.prepare("INSERT INTO analysis_artifact_checks VALUES(?,?,'publication',?,?)").run(
        id,
        version,
        at,
        JSON.stringify({ hash }),
      );
    if (status === "published")
      db.prepare(
        "UPDATE analysis_artifacts SET published_version=?,published_hash=?,published_at=? WHERE artifact_id=?",
      ).run(version, hash, at, id);
    objects.set(
      key,
      JSON.stringify({
        html,
        css: "",
        hash,
        document: {
          kind: "filing-report",
          ticker: "TEST",
          subject,
          version,
          title: "A prior thesis",
          blocks: [{ id: "what-to-watch", html }],
          researchMemory: memory ? [item] : undefined,
        },
      }),
    );
  }
  return { db, env, objects, addState, addReport };
}

test("only immutable, published editions visible at cutoff can supply past hypotheses; a reissue and an unpublished draft cannot leak", async (t) => {
  const { db, env, addReport } = fixture();
  t.after(() => db.close());
  await addReport(quarterEnds[0]!, 1, "2026-08-02T00:00:00Z", "superseded", true, "Historical thesis");
  await addReport(quarterEnds[0]!, 2, "2026-12-09 09:40:00", "published", true, "Later thesis");
  await addReport(quarterEnds[1]!, 1, "2026-05-03T00:00:00Z", "published", false);
  await addReport(quarterEnds[1]!, 2, "2026-06-02T00:00:00Z", "draft", false, "Never published");
  await addReport(quarterEnds[2]!, 1, "2026-02-02T00:00:00Z", "superseded", false, "Unproven edition");
  await addReport(current.reportDate, 1, "2026-12-01T00:00:00Z", "published", true, "Same period");
  const result = await readPriorJudgments(env, current, current.reportDate, disclosureCutoff(current));
  assert.equal(result.watch?.version, 1);
  assert.deepEqual(
    result.judgments.map((j) => j.source),
    ["report", "watch"],
  );
  assert.equal(result.judgments[0]!.statement, "Historical thesis");
  assert.deepEqual(result.judgments[0]!.refs, ["doc"]);
  assert.equal(result.judgments[1]!.test, "Demand test 2026-04-26 v1");
});

test("freeze a 10-Q with four earlier periods, strict memory cutoff, no fabricated watches, and an opt-out preserving the old path", async (t) => {
  const { db, env, addState } = fixture();
  t.after(() => db.close());
  for (const m of histories()) addState(m);
  const amendment = ready("late", "2026-07-26", "10-Q/A", "2026-12-10");
  addState(amendment);
  const memory = (id: string, updated: string, end: string) =>
    db
      .prepare(
        `INSERT INTO sec_memory_items VALUES(?, 'TEST', 'judgment','topic','Adoption will rise','medium',?,?,null,'Track unit growth','Lower volume',null,'active',?,7)`,
      )
      .run(id, "TEST:" + end + ":quarter", "TEST:" + end + ":quarter", updated);
  memory("kept", "2026-09-01T04:00:00Z", quarterEnds[0]!);
  memory("later", "2026-12-09 21:00:00", quarterEnds[0]!);
  memory("samePeriod", "2026-11-20T04:00:00Z", current.reportDate);
  const input = snapshot(ready(current.accessionNumber, current.reportDate));
  const result = await freezeFilingExpectations(env, current, input);
  assert.deepEqual(
    result.history?.periods.map((p) => p.periodEnd),
    quarterEnds,
  );
  assert.equal(result.history?.materials.length, 4);
  assert.equal(result.watch, null);
  assert.deepEqual(
    result.history?.judgments.map((j) => j.id),
    ["memory-kept"],
  );
  assert.equal(result.comparison?.accession, "quarter0");
  const original = await freezeFilingExpectations({ ...env, ANALYSIS_REVIEW_ENABLED: "false" }, current, input);
  assert.equal(original.history, undefined);
});

test("a quarter release uses its disclosed period and ignores its own period and a later event-only cover", async (t) => {
  const { db, env, addState } = fixture();
  t.after(() => db.close());
  const issue = ready("release", "2026-11-17", "8-K", "2026-11-17");
  const filing = {
    ...current,
    filingDate: issue.filing.filedAt,
    form: issue.filing.form,
    reportDate: issue.filing.reportDate,
    accessionNumber: issue.filing.accession,
    items: "2.02",
  };
  addState(ready("same", current.reportDate, "10-Q", "2026-11-15"));
  addState(ready("event", "2026-10-12", "8-K", "2026-10-12"), "A routine board meeting.");
  addState(
    ready("old", "2026-08-19", "8-K", "2026-08-19"),
    "Results for the quarter ended July 26, 2026. Business outlook.",
  );
  const res = await freezeFilingExpectations(
    env,
    filing,
    snapshot(issue, "Results for the quarter ended October 25, 2026."),
  );
  assert.equal(res.history?.periodEnd, current.reportDate);
  assert.deepEqual(
    res.history?.materials.map((r) => r.accession),
    ["old"],
  );
  assert.deepEqual(res.history?.judgments, []);
  assert.ok(res.history?.warnings.length);
  const noDate = await freezeFilingExpectations(env, filing, snapshot(issue, "CEO transition."));
  assert.deepEqual(noDate.history?.materials, []);
  assert.equal(noDate.comparison, null);
  const unrelated = await freezeFilingExpectations(
    env,
    { ...filing, items: "5.02" },
    snapshot(issue, "A comment on the prior quarter ended October 25, 2026."),
  );
  assert.equal(unrelated.history?.periodEnd, null);
  assert.deepEqual(unrelated.history?.materials, []);
});

test("rounded prose amounts yield to a unique, more precise table match in the same filing", () => {
  const url = "https://www.sec.gov/Archives/edgar/data/1234/000000123426000001/";
  const prose = {
    origin: "source" as const,
    ref: "n_cfo_6",
    unit: "USD",
    valueBase: 48300000000,
    label: "Cash flow from operating activities was $48.3 billion.",
    shown: "$48.3 billion",
    url: url + "remarks.htm",
  };
  const fact = {
    ...prose,
    ref: "f1",
    valueBase: 48253000000,
    shown: "48,253",
    period: "3 months to 2026-10-25",
    label: "Net cash provided by operating activities",
    url: url + "table.htm",
  };
  const issues = (cell: typeof fact, extra = {}) =>
    precisionIssues({ n_cfo_6: prose, f1: cell, ...extra }, ["n_cfo_6", "n_cfo_6"]);
  const findings = issues(fact, { f2: { ...fact, ref: "f2" } });
  assert.equal(findings.length, 1);
  assert.match(findings[0]!, /3 months to 2026-10-25/);
  assert.deepEqual(issues({ ...fact, url: fact.url.replace("26000001", "26000002") }), []);
  assert.deepEqual(issues({ ...fact, label: "Cash used in financing activities" }), []);
  assert.deepEqual(issues(fact, { f2: { ...fact, ref: "f2", period: "3 months to 2025-10-26" } }), []);
  assert.deepEqual(issues({ ...fact, valueBase: 48300000000 }), []);
  assert.deepEqual(precisionIssues({ n_cfo_6: prose, f1: fact }, ["f1"]), []);
});

test("specific licensing claims preserve covered products and explicit exclusions in the disclosed rule", () => {
  const source = snapshot(
    ready("primary", current.reportDate),
    "A license is required for exports to Ireland, France and Spain of covered industrial products unless a specified exclusion applies.",
  );
  const terms = licensingConditions(source);
  const check = (line: string) => licensingIssues(line, terms);
  assert.equal(check("New requirements add licensing for sales to Ireland, France and Spain.").length, 1);
  assert.equal(check("Exports to Ireland, France and Spain require a license, subject to exceptions.").length, 1);
  assert.deepEqual(
    check("A license is required for covered industrial products to Ireland, France and Spain unless exempt."),
    [],
  );
  assert.deepEqual(check("A license was granted in Sweden, Denmark and Finland."), []);
  assert.deepEqual(check("Ireland, France and Spain accounted for most growth."), []);
});
