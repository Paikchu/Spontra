import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { buildQuarterBundle, buildEventTopicBundle, filingTopicId, topicRecordStatements } from "./quarter-bundle.ts";
import { getPublicFiling, getPublicFilingPage, getMergedEarningsContext } from "./sec/public-api.ts";
import { D1SecRepository, filingIndexInsert } from "./sec/d1.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import type { SecFiling } from "./sec/sec.ts";
import type { MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";
import {
  MATERIAL_PREPARATION_VERSION,
  materialSnapshotKey,
  materialStateKey,
} from "../../../foundation/filing-material/store.ts";
import { filingMaterialMeta } from "../../../foundation/filing-material/read.ts";
import { latestEarningsHandoff, releaseQuestions } from "./earnings-handoff.ts";
import { startFilingRuns } from "./start.ts";
import { filingBlocks } from "./pi-pipeline.ts";
import { PERIODIC_BLOCKS, type FilingSpec } from "./filing-spec.ts";
import { routeIncomingSource } from "./topic-router.ts";

const ticker = "TEST";
const end = "2026-09-30";
function filing(n: number, form = "8-K", day = "2026-10-15", items = "2.02,9.01"): SecFiling {
  const acc = "0000001234-26-" + String(n).padStart(6, "0");
  const event = /^(?:8-K|6-K)/.test(form);
  const base = "https://www.sec.gov/Archives/edgar/data/1234/" + acc.replaceAll("-", "") + "/";
  return {
    ticker,
    form,
    filingDate: day,
    acceptedAt: day + "T18:00:00Z",
    reportDate: event ? day : end,
    accessionNumber: acc,
    primaryDocument: "primary.htm",
    documentUrl: base + "primary.htm",
    indexUrl: base + acc + "-index.html",
    cik: "0000001234",
    cikNumber: 1234,
    description: form,
    companyName: "Example",
    items: event ? items : "",
  };
}
function snapshot(f: SecFiling): MaterialSnapshot {
  const ref = { ticker, accession: f.accessionNumber, version: "frozen-" + f.form };
  const file = filingMaterialMeta(f);
  return {
    ref,
    format: "filing-material.index.v2",
    filing: file,
    createdAt: f.filingDate,
    blocks: [
      {
        id: "p",
        kind: "paragraph",
        documentId: "d",
        filename: f.primaryDocument,
        title: "Results",
        sourceUrl: f.documentUrl,
        path: [],
        tableId: null,
        locator: { start: 0, end: 71, page: null },
        storage: "inline",
        range: null,
        text: "The company reported results for the quarter ended September 30, 2026.",
      },
    ],
    documents: [
      {
        id: "d",
        type: f.form,
        filename: f.primaryDocument,
        url: f.documentUrl,
        contentType: "text/html",
        rawKey: "raw",
        bytes: 99,
        sha256: "a",
        container: null,
      },
    ],
    facts: [],
    tables: [],
    markdown: { key: "unused", bytes: 0, chars: 0 },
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

function fixture(t: { after(fn: () => void): void }) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const migration = "0085_per_filing_reports.sql";
  for (const name of readdirSync("migrations")
    .filter((n) => n.endsWith(".sql") && n < migration)
    .sort())
    sql.exec(readFileSync("migrations/" + name, "utf8"));
  function statement(query: string, values: SQLInputValue[] = []) {
    return {
      bind: (...args: SQLInputValue[]) => statement(query, args),
      first: async () => sql.prepare(query).get(...values) ?? null,
      all: async () => ({ results: sql.prepare(query).all(...values) }),
      run: async () => ({ meta: sql.prepare(query).run(...values) }),
    };
  }
  const DB = {
    prepare: statement,
    batch: (ops: { run(): unknown }[]) => Promise.all(ops.map((o) => o.run())),
  } as unknown as D1Database;
  const files = new Map<string, string>();
  const env = {
    DB,
    ANALYSIS_REVIEW_ENABLED: "true",
    SEC_FILINGS: { get: async (key: string) => (files.has(key) ? new Response(files.get(key)) : null) },
  } as unknown as AnalysisEnv;
  const repo = new D1SecRepository(DB);
  const add = (f: SecFiling, report?: string) => {
    const row = filingIndexInsert(f);
    sql.prepare(row.sql).run(...(row.values as SQLInputValue[]));
    if (report)
      sql
        .prepare("INSERT INTO sec_filing_summaries(ticker,accession_number,payload) VALUES(?,?,?)")
        .run(
          ticker,
          f.accessionNumber,
          JSON.stringify({
            ...f,
            headline: report,
            report,
            generatedAt: f.filingDate,
            bullets: [],
            analystView: "",
            source: "external",
          }),
        );
    const doc = snapshot(f),
      key = materialSnapshotKey(doc.ref);
    files.set(key, JSON.stringify(doc));
    sql
      .prepare("INSERT OR REPLACE INTO sec_cache(cache_key,payload) VALUES(?,?)")
      .run(
        materialStateKey(ticker, f.accessionNumber),
        JSON.stringify({
          status: "ready",
          ref: doc.ref,
          filing: doc.filing,
          snapshotKey: key,
          preparedAt: f.filingDate,
          markdownKey: "unused",
          preparationVersion: MATERIAL_PREPARATION_VERSION,
        }),
      );
  };
  const cutover = () => sql.exec(readFileSync("migrations/" + migration, "utf8"));
  const topic = async (f: SecFiling, body: string) => {
    const b = await buildQuarterBundle(env, ticker, f, snapshot(f));
    assert(b);
    await DB.batch(
      topicRecordStatements(DB, ticker, { ...b.meta, version: 1, reportText: body, headline: body }, f.filingDate),
    );
    return b;
  };
  return { sql, env, repo, DB, add, cutover, topic };
}

test("a frozen annual pair keeps the original filing, date and link on each page and shares only the publication", async (t) => {
  const { sql, repo, add, cutover } = fixture(t);
  const release = filing(1),
    formal = filing(2, "10-K", "2026-10-16"),
    event = filing(3, "8-K", "2026-10-16", "5.02"),
    prelim = filing(4, "8-K", "2026-10-03");
  add(release, "old announcement");
  add(formal, "annual");
  add(event, "officer");
  add(prelim);
  cutover();
  const first = await getPublicFilingPage(repo, ticker, null, "1");
  const second = await getPublicFilingPage(repo, ticker, first.nextCursor, "1");
  const third = await getPublicFilingPage(repo, ticker, second.nextCursor, "1");
  assert.equal(first.filings[0]?.accessionNumber, formal.accessionNumber);
  assert.equal(second.filings[0]?.accessionNumber, event.accessionNumber);
  assert.equal(third.filings[0]?.accessionNumber, release.accessionNumber);
  for (const f of [release, formal]) {
    const row = (await getPublicFiling(repo, ticker, f.accessionNumber))!.filing;
    assert.equal(row.accessionNumber, f.accessionNumber);
    assert.equal(row.edgarUrl, f.indexUrl);
    assert.equal(row.form, f.form);
    assert.equal(row.filingDate, f.filingDate);
    assert.equal(row.summary?.report, "annual");
    assert.equal(row.reportBundle?.periodEnd, end);
    assert.equal(row.reportBundle?.artifactSubject, formal.accessionNumber);
  }
  assert.equal((await getPublicFiling(repo, ticker, "earnings:" + end))?.filing.summary?.report, "annual");
  assert.equal((await getPublicFiling(repo, ticker, event.accessionNumber))?.filing.isEarningsReport, false);
  assert.equal((await getPublicFiling(repo, ticker, prelim.accessionNumber))?.filing.reportBundle ?? null, null);
  assert.equal(
    (await getMergedEarningsContext(repo, ticker)).filings.filter((x) => x.filing.summary?.report === "annual").length,
    1,
  );
  assert.equal(sql.prepare("SELECT count(*) n FROM sec_analysis_jobs").get()!.n, 0);
});

test("new SEC filings never select or evolve the old shared report for the same period", async (t) => {
  const { repo, DB, env, add, cutover, topic } = fixture(t);
  const r = filing(1),
    q = filing(2, "10-Q");
  add(r);
  add(q, "old");
  await DB.batch(
    topicRecordStatements(
      DB,
      ticker,
      {
        topicId: "earnings:" + end,
        artifactSubject: "earnings:" + end,
        version: 5,
        periodEnd: end,
        fiscalPeriod: null,
        topicKind: "earnings",
        canonicalAccession: q.accessionNumber,
        reportText: "approved",
        sources: [
          {
            form: q.form,
            filingDate: q.filingDate,
            accessionNumber: q.accessionNumber,
            disclosureKind: "periodic-report",
          },
        ],
      },
      q.filingDate,
    ),
  );
  cutover();
  const amendment = filing(3, "10-Q/A", "2026-10-17"),
    late = filing(4, "8-K", "2026-10-17");
  for (const f of [amendment, late]) {
    add(f);
    assert.equal((await getPublicFiling(repo, ticker, f.accessionNumber))?.filing.summary, null);
    const b = await topic(f, f.form);
    assert.equal(b.meta.artifactSubject, f.accessionNumber);
    assert.equal(b.priorArtifactSubject, null);
    assert.deepEqual(b.incomingSourceIds, [f.accessionNumber]);
    assert.deepEqual(b.companionMaterials, []);
    assert.throws(
      () =>
        topicRecordStatements(
          DB,
          ticker,
          {
            ...b.meta,
            sources: [
              ...b.meta.sources,
              { form: "10-Q", filingDate: end, accessionNumber: q.accessionNumber, disclosureKind: "periodic-report" },
            ],
          },
          end,
        ),
      /multiple SEC/,
    );
  }
  for (const f of [r, q, amendment, late]) {
    const result = (await getPublicFiling(repo, ticker, f.accessionNumber))!.filing;
    assert.equal(result.summary?.report, f === r || f === q ? "approved" : f.form);
  }
  await assert.rejects(
    buildEventTopicBundle(env, { ticker, topicKind: "earnings", topicId: "earnings:" + end, incomingSources: [] }),
    /frozen/,
  );
  const decision = await routeIncomingSource(env, {
    ticker,
    companyName: "Example",
    sourceId: amendment.accessionNumber,
    form: amendment.form,
    reportDate: end,
    filingDate: amendment.filingDate,
    excerpt: "",
  });
  assert.equal(decision.action === "attach_earnings" && decision.topicId, filingTopicId(amendment.accessionNumber));
});

test("release questions become available only after a verified publication and never from the future", async (t) => {
  const { DB, sql, env } = fixture(t);
  const r = filing(8),
    q = filing(9, "10-Q", "2026-10-16");
  const id = "filing-report:" + ticker + ":" + r.accessionNumber;
  const d = {
    accession: r.accessionNumber,
    material: snapshot(r).ref,
    version: 2,
    hash: "proof",
    period: end,
    questions: [{ question: "Were customer advances recognized?", disclosure: "Contract balances rose.", source: "p" }],
  };
  await DB.batch(releaseQuestions(DB, r, d, "2026-10-15T19:00:00Z"));
  assert.equal(await latestEarningsHandoff(env, q), null);
  sql
    .prepare(
      "INSERT INTO analysis_artifacts(artifact_id,kind,ticker,subject,title,published_version,published_hash,published_at,updated_at) VALUES(?,'filing-report',?,?,'Release',2,'proof',?,?)",
    )
    .run(id, ticker, d.accession, "2026-10-15T19:00:00Z", q.filingDate);
  assert.deepEqual(await latestEarningsHandoff(env, q), d);
  assert.equal(
    await latestEarningsHandoff(env, { ...q, acceptedAt: "2026-10-15T18:30:00Z", filingDate: r.filingDate }),
    null,
  );
  assert.equal(await latestEarningsHandoff(env, { ...q, filingDate: r.filingDate, acceptedAt: undefined }), null);
  sql.exec("UPDATE analysis_artifacts SET published_hash='other'");
  assert.equal(await latestEarningsHandoff(env, q), null);
});

test("the real scheduled starter skips the historical pair, starts both new files once and uses independent review", async (t) => {
  const { add, cutover, env, sql } = fixture(t);
  const old = [filing(1), filing(2, "10-K")];
  add(old[0]!);
  add(old[1]!, "archive");
  cutover();
  const fresh = [filing(3, "8-K", "2026-10-17"), filing(4, "10-Q", "2026-10-17")];
  fresh.forEach((f) => add(f));
  const specs: FilingSpec[] = [];
  const deps = {
    operations: { discover: async () => ({ feed: {}, filings: [...fresh, ...old] }), publishFeed: async () => {} },
    sessions: {
      start: async (_id: string, _kind: string, s: unknown) => {
        specs.push(s as FilingSpec);
      },
    },
  };
  await startFilingRuns(env, ticker, { requestedBy: "scheduled" }, deps);
  await startFilingRuns(env, ticker, { requestedBy: "scheduled" }, deps);
  assert.equal(specs.length, 2, JSON.stringify(sql.prepare("SELECT status,reason FROM filing_analyses").all()));
  for (const spec of specs) {
    assert.equal(spec.analysisReview, true);
    assert.equal(spec.filing.accessionNumber, spec.artifactSubject);
    assert.equal(spec.quarterBundle?.meta.sources.length, 1);
    assert.equal(spec.quarterBundle?.meta.periodEnd, end);
    assert.deepEqual(filingBlocks(spec), PERIODIC_BLOCKS);
    assert.equal(spec.priorArtifactSubject, null);
  }
  assert.notEqual(specs[0]!.artifactSubject, specs[1]!.artifactSubject);
  assert.equal(sql.prepare("SELECT count(*) n FROM sec_analysis_jobs").get()!.n, 2);
});

test("a queued manual job may start itself, while unrelated 8-K items stay outside earnings", async (t) => {
  const { add, cutover, env, sql } = fixture(t);
  cutover();
  const r = filing(5),
    event = filing(6, "8-K", r.filingDate, "5.02");
  add(r);
  add(event);
  assert.equal(await buildQuarterBundle(env, ticker, event, snapshot(event)), null);
  const runId = "job-manual";
  sql
    .prepare(
      "INSERT INTO sec_analysis_jobs(job_id,ticker,accession_number,analysis_version,status,current_stage,requested_by,workflow_instance_id,updated_at) VALUES('manual',?,?,'v1','queued','manual-material','manual',?,?)",
    )
    .run(ticker, r.accessionNumber, runId, new Date().toISOString());
  const res = await startFilingRuns(
    env,
    ticker,
    { requestedBy: "manual", accession: r.accessionNumber, runId, mode: "evolve" },
    {
      operations: {
        discover: async () => assert.fail(),
        publishFeed: async () => assert.fail(),
        loadFiling: async () => r,
      },
      sessions: { start: async () => {} },
    },
  );
  assert.deepEqual(
    res.started,
    [r.accessionNumber],
    JSON.stringify(sql.prepare("SELECT status,reason FROM filing_analyses").all()),
  );
});

test("foreign releases, annual reports and amendments share a period but have independent heads", async (t) => {
  const { topic, add, cutover, repo } = fixture(t);
  cutover();
  const docs = [filing(9, "6-K", undefined, ""), filing(10, "20-F"), filing(11, "40-F"), filing(12, "20-F/A")];
  for (const f of docs) {
    add(f);
    const bundle = await topic(f, f.form);
    assert.equal(bundle.meta.topicId, filingTopicId(f.accessionNumber));
    assert.equal(bundle.meta.periodEnd, end);
  }
  const rows = (await getPublicFilingPage(repo, ticker, null, "6")).filings;
  assert.equal(rows.length, 4);
  for (const row of rows) {
    assert.equal(row.summary?.report, row.form);
    assert.equal(row.reportBundle?.canonicalAccession, row.accessionNumber);
  }
});

test("a delayed transcript may only update its own publication and never select a statutory report by date", async (t) => {
  const { topic, add, cutover, env } = fixture(t);
  cutover();
  const r = filing(13),
    q = filing(14, "10-Q");
  add(r);
  add(q);
  const release = await topic(r, "release");
  await topic(q, "formal");
  const input = {
    ticker,
    topicId: release.meta.topicId,
    topicKind: "earnings" as const,
    periodEnd: end,
    incomingSources: [
      {
        sourceId: "call-test",
        form: "TRANSCRIPT",
        filingDate: "2026-10-18",
        disclosureKind: "transcript" as const,
        text: "Follow-up",
      },
    ],
  };
  const update = await buildEventTopicBundle(env, input);
  assert.equal(update.meta.artifactSubject, r.accessionNumber);
  assert.equal(update.meta.canonicalAccession, r.accessionNumber);
  assert.deepEqual(
    update.meta.sources.map((s) => s.form),
    ["8-K", "TRANSCRIPT"],
  );
  await assert.rejects(
    buildEventTopicBundle(env, {
      ...input,
      incomingSources: [{ ...input.incomingSources[0]!, material: snapshot(q).ref }],
    }),
    /specific existing/,
  );
});

test("same-day 8-K results and an unrelated 8-K preserve separate identities across filings and events", async (t) => {
  const { add, cutover, repo, topic } = fixture(t);
  cutover();
  const results = filing(15),
    board = filing(16, "8-K", results.filingDate, "5.02");
  add(results);
  add(board, "Director elected");
  await topic(results, "results");
  const [r, b] = await Promise.all([results, board].map((f) => getPublicFiling(repo, ticker, f.accessionNumber)));
  assert.equal(r?.filing.reportBundle?.periodEnd, end);
  assert.equal(b?.filing.summary?.headline, "Director elected");
  assert.equal(b?.filing.isEarningsReport, false);
  assert.notEqual(r?.filing.summary?.report, b?.filing.summary?.report);
});
