import { nextReading, finishReadingRequest } from "../../../ai/pi/reading.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { createInMemoryWorkspace, mountWorkspaceFiles } from "../../../ai/computer/index.ts";
import { createReviewAgent } from "../../../ai/analysis/index.ts";
import { readFilingImpact } from "./impact-publication.ts";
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
import { filingBlocks, filingPiLoader } from "./pi-pipeline.ts";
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
    SEC_FILINGS: {
      get: async (key: string) => (files.has(key) ? new Response(files.get(key)) : null),
      put: async (key: string, value: string) => files.set(key, value),
    },
  } as unknown as AnalysisEnv;
  const repo = new D1SecRepository(DB);
  const add = (f: SecFiling, report?: string) => {
    const row = filingIndexInsert(f);
    sql.prepare(row.sql).run(...(row.values as SQLInputValue[]));
    if (report)
      sql.prepare("INSERT INTO sec_filing_summaries(ticker,accession_number,payload) VALUES(?,?,?)").run(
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
    sql.prepare("INSERT OR REPLACE INTO sec_cache(cache_key,payload) VALUES(?,?)").run(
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
  return { sql, env, repo, DB, add, cutover, topic, files };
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
    assert.deepEqual(b.companionMaterials, f === amendment ? [snapshot(r).ref] : []);
    assert.deepEqual(b.meta.sources.map(source => source.accessionNumber), [f.accessionNumber]);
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

test("the publication path stores distinct reviewed editions, fiscal periods, release questions and memory for a pair", async (t) => {
  const { env, sql, repo, cutover, add, files } = fixture(t);
  // Workers import themes as text. Use the real stylesheet files and compiler.
  const hook = registerHooks({
    load(url, context, next) {
      if (!url.endsWith(".css")) return next(url, context);
      return {
        format: "module",
        shortCircuit: true,
        source: "export default " + JSON.stringify(readFileSync(new URL(url), "utf8")),
      };
    },
  });
  t.after(() => hook.deregister());
  cutover();
  const r = filing(19),
    q = filing(20, "10-Q", "2026-10-16");
  const specs: FilingSpec[] = [];
  for (const f of [r, q]) {
    add(f);
    const doc = snapshot(f);
    doc.facts = [
      {
        factId: "sales",
        passageId: "p",
        ordinal: 1,
        row: null,
        col: null,
        label: "Revenue",
        concept: "Revenues",
        dimensions: "",
        periodEnd: end,
        periodStart: "2026-07-01",
        periodMonths: 3,
        value: 1234,
        unit: "USD_millions",
        shown: "1,234",
        tagged: true,
      },
    ];
    doc.blocks[0]!.text += " Revenue was $1,234 million.";
    files.set(materialSnapshotKey(doc.ref), JSON.stringify(doc));
  }
  const started = await startFilingRuns(
    env,
    ticker,
    { requestedBy: "scheduled" },
    {
      operations: {
        discover: async () => ({ feed: {}, filings: [q, r] }),
        publishFeed: async () => {},
      },
      sessions: {
        start: async (_id, _kind, s) => {
          specs.push(s as FilingSpec);
        },
      },
    },
  );
  assert.equal(started.started.length, 2);
  const ids: string[] = [];
  for (const spec of specs) {
    const release = spec.filing.form === "8-K";
    const ws = createInMemoryWorkspace();
    const loader = await filingPiLoader(spec, env, (e, opt) =>
      createReviewAgent(e, opt, async (call) => ({
        usage: { input: 300, output: 70, cached: 0 },
        result: call.stage.startsWith("analysis-search")
          ? { queries: ["Revenue"] }
          : {
              tested: [{ claim: "Revenue agrees with the filing", refs: ["sales"] }],
              issues: [],
              resolutions: [],
              verdict: "approve",
            },
      })),
    );
    const title = release ? "Announcement details demand" : "Footnotes explain order quality";
    const key = spec.filing.accessionNumber;
    const meta = {
      title,
      category: "earnings_update",
      reportCard: {
        overallSignal: null,
        highlights: [{ signal: "positive", text: "Sales reached {{sales}}", sourceIds: ["sales"] }],
      },
      investmentChains: [
        {
          id: "demand",
          priorAssumption: "Steady demand",
          newEvidence: "Sales reached {{sales}}",
          revisedAssumption: "Demand may persist",
          financialEffect: "Supports cash generation",
          valuationEffect: "Limits downside",
          quantificationStatus: "not_quantifiable",
          sourceIds: ["sales", "p"],
          computationRefs: [],
          missingInputs: ["Volume"],
          counterEvidence: "A delayed order could reverse this",
          verification: "Check the backlog",
          window: "Next release",
        },
      ],
      ...(release
        ? {
            earningsQuestions: [
              { question: "What drove new orders?", disclosure: "Sales reached {{sales}}", source: "p" },
            ],
          }
        : {}),
    };
    const filesToMount = [
      { path: "meta.json", content: JSON.stringify(meta) },
      { path: "metrics.json", content: "[]" },
      ...PERIODIC_BLOCKS.map((id) => ({
        path: "blocks/" + id + ".html",
        content:
          id === "summary"
            ? "<h2>" + title + "</h2><p>Sales reached {{sales}}.</p>"
            : "<h2>" +
              id.replaceAll("-", " ") +
              '</h2><p>The <a data-source="p">reported sales</a> warrant tracking shipment timing and order conversion.</p>',
      })),
    ];
    await mountWorkspaceFiles(
      ws.fs,
      filesToMount.map((x) => ({ ...x, path: "/workspace/out/" + x.path })),
    );
    const reading = loader.hostState!.reading!;
    while (nextReading(reading)) finishReadingRequest(reading, "toolUse");
    const result = await loader.validateBeforeFinish!(ws as Parameters<typeof loader.finalize>[0]["workspace"]);
    assert.equal(result.ok, true, result.feedback);
    const now = new Date().toISOString();
    const status = await loader.finalize({
      status: "done",
      reason: "stop",
      workspace: ws,
      capped: false,
      sessionTrace: { steps: [], startedAt: now, endedAt: now, turns: 1, effort: "low", model: "test" },
    } as unknown as Parameters<typeof loader.finalize>[0]);
    assert.equal(status.ok, true, JSON.stringify(status.state));
    const id = "filing-report:" + ticker + ":" + key;
    ids.push(id);
    const row = sql
      .prepare(
        "SELECT v.r2_key k,v.version,v.hash FROM analysis_artifact_versions v WHERE artifact_id=? AND status='published'",
      )
      .get(id)!;
    const saved = JSON.parse(files.get(String(row.k))!);
    assert.equal(saved.document.blocks.length, 6);
    assert.equal(saved.document.researchMemory[0].test, "Check the backlog");
    assert.equal(saved.document.subject, key);
    assert.equal(saved.document.title, title);
    const impact = await readFilingImpact(env, id, Number(row.version), String(row.hash));
    assert.equal(impact?.financialPeriodEnd, end);
    assert.equal(impact?.artifact.accession, key);
    const proof = JSON.parse(files.get(impact!.validation.semanticReceipt)!);
    assert.equal(proof.reading.completed, proof.reading.total);
    assert.ok(proof.reading.deliveredChars > 0);
    assert.equal(proof.reading.inputs[0].version, spec.material.version);
    assert.deepEqual(proof.materials[0], spec.material);
    assert.equal(proof.independentSemanticReview, true);
    assert.equal(proof.review.verdict, "approve");
    const entry = await getPublicFiling(repo, ticker, key);
    assert.equal(entry?.filing.reportBundle?.artifactSubject, key);
    assert.equal(entry?.filing.summary?.headline, title);
  }
  assert.notEqual(ids[0], ids[1]);
  assert.equal(
    sql.prepare("SELECT COUNT(*) n FROM sec_cache WHERE cache_key GLOB 'filing-earnings-questions:v1:*'").get()!.n,
    1,
  );
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM sec_memory_jobs").get()!.n, 1);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM filing_analyses WHERE status='published'").get()!.n, 2);
});

test("release periods require a real date from results, including a combined annual release, with no guidance or calendar rollover", async () => {
  const { disclosedPeriodEnd } = await import("./expectations.ts");
  const filed = "2026-02-14";
  for (const text of [
    "Fiscal year ended December 31, 2025",
    "Quarter and fiscal year ended Dec. 31, 2025",
    "Three months ended 2025-12-31",
    "13 weeks ended December 31 2025",
    "Fourth quarter and year ended December 31, 2025",
    "Quarter ended December 31, 2024 and quarter ended December 31, 2025",
  ]) {
    assert.equal(disclosedPeriodEnd(text, filed), "2025-12-31", text);
  }
  for (const text of [
    "Year ending December 31, 2025",
    "Quarter ended February 30, 2026",
    "Quarter ended November 31, 2025",
    "Item 2.02 announced February 14, 2026",
    "Quarter ended October 1, 2025",
    "First quarter ended March 31, 2026",
  ])
    assert.equal(disclosedPeriodEnd(text, filed), undefined, text);
});

test("filing identity must agree across the pinned snapshot, original filing and ticker", async (t) => {
  const { env } = fixture(t);
  const r = filing(40);
  for (const change of [
    { ticker: "OTHER" },
    { cik: "1235" },
    { form: "10-K" },
    { accession: filing(41).accessionNumber },
  ]) {
    const input = snapshot(r);
    Object.assign(input.filing, change);
    await assert.rejects(buildQuarterBundle(env, ticker, r, input), /does not belong/);
  }
});

test("auto-read only the earlier same-issuer, same-period release without attaching its article", async t => {
  const {env, add, cutover, files, sql} = fixture(t);
  cutover();
  const q = filing(10, "10-Q");
  const eligible = { ...filing(1), acceptedAt:"2026-10-15T15:30:00Z" };
  const wrongPeriod = { ...filing(2), acceptedAt:"2026-10-15T16:30:00Z" };
  add({...filing(3), acceptedAt:"2026-10-15T18:01:00Z"});
  add({...filing(4), acceptedAt:undefined});
  add({...filing(5), acceptedAt:"2026-10-15T17:00:00Z", cik:"10101", cikNumber:10101});
  add({...filing(6), acceptedAt:"2026-10-15T17:30:00Z", items:"5.02,9.01"});
  add(wrongPeriod);
  const data = snapshot(wrongPeriod);
  data.blocks[0]!.text = "Reported results for the quarter ended August 31, 2026.";
  files.set(materialSnapshotKey(data.ref), JSON.stringify(data));
  assert.deepEqual((await buildQuarterBundle(env, ticker, q, snapshot(q)))?.companionMaterials, []);
  add(eligible);
  const bundle = await buildQuarterBundle(env, ticker, q, snapshot(q));
  assert.deepEqual(bundle?.companionMaterials,[snapshot(eligible).ref]);
  assert.deepEqual(bundle?.incomingSourceIds,[q.accessionNumber]);
  assert.equal(bundle?.meta.artifactSubject,q.accessionNumber);
  assert.deepEqual(bundle?.meta.sources.map(s=>s.accessionNumber),[q.accessionNumber]);
  sql.prepare("INSERT INTO sec_cache(cache_key,payload,fetched_at) VALUES(?,?,?)")
    .run("filing-material:pilot:v1:"+ticker+":"+eligible.accessionNumber,"{}",eligible.filingDate);
  assert.deepEqual((await buildQuarterBundle(env, ticker, q, snapshot(q)))?.companionMaterials, []);

});
