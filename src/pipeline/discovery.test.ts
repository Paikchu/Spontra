import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import { earningsTarget, launchResearchRun } from "../agents/research/index.ts";
import { runHistoryStep } from "../foundation/financials/data/history.ts";
import { readFilingMaterialState } from "../foundation/filing-material/store.ts";
import { D1SecRepository, isEarningsFiling, readEventsResponse, refreshCompanyEvents } from "../foundation/sec-filings/index.ts";
import { secArchiveDocumentUrl, secArchiveRoot } from "../foundation/sec-archive/sec-sources.ts";
import { D1CacheStore } from "../foundation/storage/sec-cache.ts";
import { activeTranscriptTickers, syncTranscript } from "../foundation/sec-filings/transcripts/library.ts";
import { archiveFilingDisclosures, refreshStaleProjections } from "../foundation/financials/data/disclosure-audit.ts";
import { extractFilingDisclosures, type FilingDisclosures } from "../foundation/financials/runtime/disclosure-extraction.ts";
import { SUBSCRIPTIONS } from "./registry.ts";
import { routeEvents } from "./router.ts";
import { discoveryStateKey, runSecDiscovery, type DiscoveryState } from "./discovery.ts";

function migratedDatabase(sql: DatabaseSync): D1Database {
  const directory = new URL("../../migrations/", import.meta.url);
  for (const file of readdirSync(directory).filter(name => name.endsWith(".sql")).sort()) {
    sql.exec(readFileSync(new URL(file, directory), "utf8"));
  }

  function prepare(query: string, values: SQLInputValue[] = []) {
    return {
      bind: (...args: SQLInputValue[]) => prepare(query, args),
      first: async () => sql.prepare(query).get(...values) ?? null,
      all: async () => ({ results: sql.prepare(query).all(...values) }),
      run: async () => sql.prepare(query).run(...values),
    };
  }

  return {
    prepare,
    async batch(statements: ReturnType<typeof prepare>[]) {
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
}

test("SEC discovery on the migrated schema recovers interrupted filings without duplicate events", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const env = { DB: migratedDatabase(sql), SEC_FILINGS: {} as R2Bucket, SEC_USER_AGENT: "discovery-test" };
  const cache = new D1CacheStore(env.DB);
  const now = new Date("2026-12-26T12:00:00Z");
  const ticker = "TEST";
  const cik = "0000000011";
  sql.exec("DELETE FROM financial_company_settings");
  sql.prepare("INSERT INTO financial_company_settings (ticker, enabled, updated_at) VALUES (?, 1, ?)").run(ticker, now.toISOString());
  await cache.setCache("catalog:issuer-directory:v2", [[ticker, "Example", "Test", cik]], now.toISOString());
  await cache.setCache("catalog:listings:v1", [], now.toISOString());

  const baseline = "0000000011-26-000001";
  const release = "0000000011-26-000002";
  const quarterly = "0000000011-26-000003";
  const submissions = (accessions: string[], forms: string[]) => async () => Response.json({
    name: "Example",
    filings: { recent: {
      accessionNumber: accessions,
      form: forms,
      filingDate: accessions.map(() => "2026-12-26"),
      reportDate: accessions.map(() => "2026-11-30"),
      primaryDocument: accessions.map(() => "report.htm"),
    } },
  });
  const events = (type: string) => sql.prepare(
    "SELECT json_extract(detail, '$.accession') AS accession FROM pipeline_outbox WHERE type = ? ORDER BY rowid",
  ).all(type).map(row => row.accession);
  const state = async () => (await cache.getCache<DiscoveryState>(discoveryStateKey(ticker)))?.payload;

  const first = await runSecDiscovery(env, now, submissions([baseline], ["10-K"]));
  assert.deepEqual(first.baseline, [ticker]);
  assert.deepEqual(events("filing.discovered"), []);

  sql.exec(`CREATE TRIGGER interrupt_discovery BEFORE INSERT ON pipeline_outbox
    WHEN NEW.type = 'filing.discovered' BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
  const errorLog = t.mock.method(console, "error", () => {});
  await assert.rejects(runSecDiscovery(env, now, submissions([release, baseline], ["8-K", "10-K"])), /SEC discovery read no company/);
  errorLog.mock.restore();
  assert.match(String(errorLog.mock.calls[0]?.arguments[0]), /interrupted/);
  sql.exec("DROP TRIGGER interrupt_discovery");
  const existing = await readFilingMaterialState(env, ticker, release);
  assert.equal(existing?.status, "preparing");
  assert.deepEqual((await state())?.accessions, [baseline]);
  assert.deepEqual(events("filing.material.requested"), [release]);

  const latest = submissions([quarterly, release, baseline], ["10-Q", "8-K", "10-K"]);
  const rescan = () => runSecDiscovery(env, now, latest);
  const next = await rescan();
  assert.deepEqual(next.discovered, [`${ticker}:8-K:${release}`, `${ticker}:10-Q:${quarterly}`]);
  assert.deepEqual((await state())?.accessions, [quarterly, release, baseline]);
  assert.deepEqual(await readFilingMaterialState(env, ticker, release), existing);
  assert.equal((await readFilingMaterialState(env, ticker, quarterly))?.status, "preparing");

  assert.deepEqual((await rescan()).discovered, []);
  assert.deepEqual(events("filing.discovered"), [release, quarterly]);
  assert.deepEqual(events("filing.material.requested"), [release, quarterly]);

  await refreshCompanyEvents(env, ticker, latest, now);
  const indexed = sql.prepare("SELECT accession_number FROM sec_filings WHERE ticker = ? ORDER BY accession_number").all(ticker);
  assert.deepEqual(indexed.map(row => row.accession_number), [baseline, release, quarterly]);
  assert.equal(events("filings.indexed").length, 1);
});

test("earnings pins the actual accession, skips non-results events and requests missing materials once", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const DB = migratedDatabase(sql);
  const env = { DB, SEC_FILINGS: {} as R2Bucket, SEC_USER_AGENT: "test" };
  const repo = new D1SecRepository(DB);
  const ticker = "TEST", quarterly = "0000000011-26-000001";
  const add = async (number: number, form: string, filingDate: string, items = "") => {
    const accessionNumber = "0000000011-26-" + String(number).padStart(6, "0");
    const root = secArchiveRoot(11, accessionNumber);
    await repo.upsertFilingIndex({
      ticker, form, filingDate, accessionNumber, items, cik: "0000000011", cikNumber: 11,
      reportDate: "2026-09-30", description: form, primaryDocument: "main.htm", companyName: ticker,
      documentUrl: secArchiveDocumentUrl(root, "main.htm"), indexUrl: secArchiveDocumentUrl(root, "index.htm"),
    });
  };
  await add(1, "10-Q", "2026-10-22");
  await add(2, "8-K", "2026-10-22", "2.02,9.01");
  for (let i = 3; i < 24; i++) await add(i, "8-K", "2026-11-01", "8.01,9.01");
  assert.equal(isEarningsFiling({ form: "8-K", items: "12.02,2.020" }), false);
  const spec = { ticker, skillId: "earnings", triggerMode: "admin" } as const;
  await assert.rejects(launchResearchRun(env, { ...spec, accessionNumber: "0000000011-26-000091" }), /指定/);
  await assert.rejects(launchResearchRun(env, spec), /准备财报原文/);
  await assert.rejects(launchResearchRun(env, spec), /准备财报原文/);
  assert.equal(sql.prepare("SELECT count(*) n FROM research_runs WHERE ticker = ?").get(ticker)?.n, 0);
  assert.equal(sql.prepare("SELECT count(*) n FROM pipeline_outbox WHERE type = 'filing.material.requested'").get()?.n, 1);
  const state = await readFilingMaterialState(env, ticker, quarterly);
  assert.equal(state?.status, "preparing");
  sql.prepare(`UPDATE sec_cache SET payload=json_set(payload,'$.status','ready','$.ref',json(?))
      WHERE cache_key LIKE 'filing-material:state:%'`).run(JSON.stringify({ ticker, accession: quarterly, version: "v1" }));
  const key = "earnings:" + ticker + ":" + quarterly;
  sql.prepare(`INSERT INTO research_runs(run_id,skill_id,skill_version,trigger_mode,subject_key,ticker,
    accession_number,objective,status,created_at,updated_at) VALUES('existing','earnings',1,'auto',?,?,?,'test','running',?,?)`)
    .run(key, ticker, quarterly, new Date().toISOString(), new Date().toISOString());
  const resolved = await launchResearchRun(env, spec);
  assert.equal(resolved.reused, true);
  assert.equal(resolved.run.subjectKey, key);
  assert.equal(resolved.run.accessionNumber, quarterly);
  const original = await earningsTarget(DB, ticker, quarterly);
  assert.ok(original?.fingerprint);
  await add(24, "8-K/A", "2026-12-01", "8.01, 2.02,9.01");
  assert.equal((await repo.latestEarningsReport(ticker))?.accessionNumber, "0000000011-26-000024");
  assert.deepEqual(await earningsTarget(DB, ticker, quarterly), original);
  sql.prepare(`INSERT INTO company_transcripts (id,ticker,period_end,accession,form,filing_url,filed_at,raw_key,
    status,content,next_attempt_at,updated_at) VALUES ('call',?,'2026-09-30',?,'10-Q','url','2026-10-22','key',
    'ready','first edition','2026-10-22','2026-10-22')`).run(ticker, quarterly);
  const first = await earningsTarget(DB, ticker, quarterly);
  assert.notEqual(first?.fingerprint, original.fingerprint);
  sql.exec("UPDATE company_transcripts SET updated_at='2026-11-01' WHERE id='call'");
  assert.deepEqual(await earningsTarget(DB, ticker, quarterly), first);
  sql.exec("UPDATE company_transcripts SET content='corrected edition' WHERE id='call'");
  assert.notEqual((await earningsTarget(DB, ticker, quarterly))?.fingerprint, first?.fingerprint);
});

test("archived exhibits use only the registered primary document's resources and retain both source locations", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const DB = migratedDatabase(sql);
  const objects = new Map<string, string>();
  const SEC_FILINGS = {
    get: async (key: string) => objects.has(key) ? { text: async () => objects.get(key)! } : null,
    put: async (key: string, value: string) => objects.set(key, value),
  };
  const env = { DB, SEC_FILINGS };
  const ticker = "TEST", cik = "0000000011", accession = "0000000011-26-000048";
  const root = secArchiveRoot(11, accession);
  const url = secArchiveDocumentUrl(root, "results.htm"), parent = secArchiveDocumentUrl(root, "main.htm");
  const filedAt = "2026-11-04", period = { form: "8-K", reportDate: "2026-09-30" };
  await new D1SecRepository(DB).upsertFilingIndex({
    ticker, ...period, filingDate: filedAt, accessionNumber: accession, items: "2.02", cik, cikNumber: 11,
    description: "Results", primaryDocument: "main.htm", companyName: ticker,
    documentUrl: parent, indexUrl: secArchiveDocumentUrl(root, "index.htm"),
  });
  const start = '<html xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:iso4217="http://www.xbrl.org/2003/iso4217" ' +
    'xmlns:ix="http://www.xbrl.org/2013/inlineXBRL" xmlns:us-gaap="http://fasb.org/us-gaap/2026">';
  const main = start + '<xbrli:context id="end"><xbrli:entity><xbrli:identifier scheme="CIK">11</xbrli:identifier>' +
    '</xbrli:entity><xbrli:period><xbrli:instant>2026-09-30</xbrli:instant></xbrli:period></xbrli:context>' +
    '<xbrli:unit id="usd"><xbrli:measure>iso4217:USD</xbrli:measure></xbrli:unit></html>';
  const filing = start + '<ix:nonFraction name="us-gaap:Assets" contextRef="end" unitRef="usd" scale="6">175</ix:nonFraction></html>';
  const doc = { accession, url, filedAt, cik, industry: "standard" as const };
  const source = { ticker, accessionNumber: accession, documentUrl: url, ...period, filedAt };
  const primary = extractFilingDisclosures(main, { ...source, documentUrl: parent });
  assert.equal(extractFilingDisclosures(filing, source).coverage.unsupportedNumeric, 1);
  assert.equal(extractFilingDisclosures(filing, { ...source, accessionNumber: "different" }, undefined, primary).coverage.unsupportedNumeric, 1);
  const duplicate = { ...primary, contexts: [...primary.contexts, ...primary.contexts] };
  assert.equal(extractFilingDisclosures(filing, source, undefined, duplicate).coverage.unsupportedNumeric, 1);
  await archiveFilingDisclosures(env, ticker, { ...doc, url: parent }, main, period);
  const audit = await archiveFilingDisclosures(env, ticker, doc, filing, period);
  assert.equal(audit.coverage.unsupportedNumeric, 0);
  const result = [...objects].filter(([key]) => key.endsWith("/inventory.json")).map(([,v]) => JSON.parse(v) as FilingDisclosures)
    .find(d => d.source.documentUrl === url)!;
  const fact = result.facts[0]!;
  assert.equal(fact.numericValue, "175000000");
  assert.equal(fact.context?.resourceDocumentUrl, parent);
  assert.equal(fact.unit?.resourceDocumentUrl, parent);
  assert.equal(fact.source.documentUrl, url);
  assert.equal(filing.slice(fact.source.locator.start, fact.source.locator.end), fact.rawHtml);
  sql.prepare(`UPDATE sec_cache SET payload=json_set(payload,'$.parserVersion','old','$.coverage.unsupportedNumeric',1)
    WHERE json_extract(payload,'$.source.documentUrl')=?`).run(url);
  assert.deepEqual(await refreshStaleProjections(env, "OTHER"), []);
  assert.deepEqual(await refreshStaleProjections(env, ticker), [{ ticker, accession }]);
  assert.deepEqual(await refreshStaleProjections(env, ticker), []);
});

test("a past transcript cannot trigger research for a different reporting period", () => {
  const trigger = SUBSCRIPTIONS["transcript.stored"]!.find(s => s.task === "research-earnings")!;
  for (const historical of [true, false, undefined]) {
    assert.equal(trigger.when!({ type: "transcript.stored", ticker: "TEST", detail: { historical } }), !historical);
  }
});

test("transcript repair distinguishes legacy news recaps, respects paused tickers and the provider budget", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const DB = migratedDatabase(sql);
  const at = "2026-11-05T00:00:00Z";
  const env = { DB, TRANSCRIPTS_ENABLED: "true", ALPHA_VANTAGE_API_KEY: "test" };
  sql.exec("INSERT OR REPLACE INTO feature_budget(day, feature, units) VALUES('2026-11-05','transcript',25)");
  sql.prepare("INSERT OR REPLACE INTO scheduled_analysis_setting(id,enabled,updated_at) VALUES ('global',0,?)").run(at);
  sql.prepare("INSERT INTO scheduled_analysis_company(ticker,enabled,updated_at) VALUES ('TEST',1,?)").run(at);
  const add = sql.prepare(`INSERT INTO company_transcripts (id,ticker,period_end,accession,form,filing_url,filed_at,raw_key,
    status,content,source_url,next_attempt_at,updated_at) VALUES (?,?,?,'a','10-Q','url','2026-10-22','key',
    'ready',?,'https://example.org/earnings-call-highlights',?,?)`);
  add.run("recap","TEST","2026-09-30","Q3 Earnings Call Highlights",at,at);
  add.run("transcript","TEST","2026-06-30","Full transcript. This concludes our conference call.",at,at);
  add.run("preview","TEST","2026-03-31","Operator: Welcome to the earnings conference call.",at,at);
  const remarks = "Operator: The presentation will be followed by Q&A.\n" + "Prepared remarks. ".repeat(1100);
  add.run("cutoff", "TEST", "2025-12-31", remarks, at, at);
  add.run("full", "TEST", "2025-09-30", remarks + " This concludes our call.", at, at);
  add.run("questions", "TEST", "2025-06-30", remarks + " How has pricing changed? Costs fell.", at, at);
  add.run("paused","OTHER","2026-09-30","Q3 Earnings Call Highlights",at,at);
  for (const ticker of ["TEST","OTHER"]) {
    const result = await syncTranscript(env as never, new Date(at), async () => assert.fail("no quota"), null, { ticker });
    assert.equal(result.status, ticker === "TEST" ? "daily_budget" : "idle");
  }
  const status = (id: string) => sql.prepare("SELECT status FROM company_transcripts WHERE id=?").get(id)?.status;
  assert.equal(status("recap"), "queued");
  assert.equal(status("preview"), "queued");
  assert.equal(status("cutoff"), "queued");
  assert.equal(status("full"), "ready");
  assert.equal(status("questions"), "ready");
  assert.equal(status("transcript"), "ready");
  assert.equal(status("paused"), "ready");
});

test("waiting for the filing archive does not use up the history reader's failure attempts", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const db = migratedDatabase(sql);
  const target = { ticker: "TEST", cik: "0000000011" }, accession = "0000000011-26-000002";
  const now = new Date("2026-12-22T00:00:00Z");
  let pending = true;
  const reader = {
    read: async () => assert.fail("no unarchived document"),
    issuerDirectory: async () => [],
    submissions: async () => ({ cik: target.cik, filings: { recent: {
      accessionNumber: [accession], form: ["10-Q"], filingDate: ["2026-10-26"],
      reportDate: ["2026-09-30"], primaryDocument: ["main.htm"],
    } } }),
    material: async () => { throw new Error(pending ? "FILING_MATERIAL_PENDING" : "source unavailable"); },
  };
  for (let i = 0; i < 4; i++) {
    const step = await runHistoryStep(db, reader, target, now);
    assert.equal(step.pendingMaterial, accession);
    assert.equal(step.finished, false);
    assert.deepEqual(step.issues, []);
    assert.equal(step.retry, undefined);
  }
  pending = false;
  assert.equal((await runHistoryStep(db, reader, target, now)).retry?.attempts, 1);
  assert.equal((await runHistoryStep(db, reader, target, now)).retry?.attempts, 2);
  assert.deepEqual((await runHistoryStep(db, reader, target, now)).issues, [accession + ":SOURCE_RETRY_EXHAUSTED"]);
});

test("a transient Form 4 read failure cools down and recovers without replaying a successful filing", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const env = { DB: migratedDatabase(sql), SEC_USER_AGENT: "events-test" };
  const ticker = "TEST", cik = "0000000011", acc = "0000000012-26-000001";
  const now = new Date("2026-12-10T12:00:00Z");
  await new D1CacheStore(env.DB).setCache(discoveryStateKey(ticker), { cik }, now.toISOString());
  const xml = '<ownershipDocument><issuer><issuerCik>11</issuerCik></issuer>' +
    '<reportingOwner><rptOwnerCik>12</rptOwnerCik><rptOwnerName>Test Owner</rptOwnerName></reportingOwner></ownershipDocument>';
  let reads = 0;
  const fetcher: typeof fetch = async url => {
    if (String(url).endsWith(".json")) return Response.json({ cik, filings: { recent: {
      form: ["4"], accessionNumber: [acc], filingDate: ["2026-12-08"], reportDate: ["2026-12-07"],
      primaryDocument: ["xslF345X06/ownership.xml"],
    } } });
    assert.equal(String(url), secArchiveDocumentUrl(secArchiveRoot(11, acc), "ownership.xml"));
    return ++reads === 1 ? new Response("", { status: 503 }) : new Response(xml);
  };
  const refresh = (minutes: number) => refreshCompanyEvents(env, ticker, fetcher, new Date(+now + minutes * 60_000));
  assert.equal((await refresh(0)).pending, 1);
  assert.equal((await refresh(5)).pending, 1);
  assert.equal(reads, 1);
  assert.equal((await refresh(361)).pending, 0);
  assert.equal((await readEventsResponse(env.DB, ticker)).events?.events[0]?.id, acc);
  assert.equal((await refresh(800)).pending, 0);
  assert.equal(reads, 2);
});

test("a shared transcript update wakes only when a company can run, leaving other global tasks on hold", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const DB = migratedDatabase(sql);
  const at = "2026-11-05T04:00:00Z", sent: string[] = [];
  const env = { DB, PIPELINE_TASKS: { sendBatch: async (items: { body: { task: string } }[]) => {
    sent.push(...items.map(x => x.body.task));
  } } } as unknown as Parameters<typeof routeEvents>[0];
  sql.prepare("INSERT OR REPLACE INTO scheduled_analysis_setting(id,enabled,updated_at) VALUES ('global',0,?)").run(at);
  const event = { v: 1, kind: "event", id: "refresh", ticker: "*", type: "task.version_changed",
    task: "transcript", at, causeId: null, detail: null, cik: null } as const;
  await routeEvents(env, [event], Date.parse(at));
  assert.deepEqual(sent, []);
  sql.prepare("INSERT INTO scheduled_analysis_company(ticker,enabled,updated_at) VALUES ('TEST',1,?)").run(at);
  const policy = { ...env, FEATURE_RESOLVED: JSON.stringify({
    enabled: { filings: true, tree: false, valuation: false },
    tickers: { filings: ["TEST", "OTHER"], tree: [], valuation: [] },
  }), SEC_DATA_TICKERS: "TEST,OTHER" };
  assert.deepEqual(await activeTranscriptTickers(policy), ["TEST"]);
  await routeEvents(env, [event, { ...event, id: "other", task: "storage-sweep" }], Date.parse(at));
  assert.deepEqual(sent, ["transcript"]);
  assert.equal(sql.prepare("SELECT held_at FROM pipeline_due WHERE task='transcript'").get()?.held_at, null);
  assert.ok(sql.prepare("SELECT held_at FROM pipeline_due WHERE task='storage-sweep'").get()?.held_at);
});

test("event traffic cannot hide archived annual or quarterly filings beyond the recent page", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const DB = migratedDatabase(sql);
  const env = { DB, SEC_USER_AGENT: "discovery-test" };
  const ticker = "TEST", cik = "0000000011", stamp = "2026-12-01T00:00:00Z";
  const cache = new D1CacheStore(DB);
  await cache.setCache("sec:filings:" + ticker, { company: { cik }, filings: [] }, stamp);
  const id = (n: number) => cik + "-23-" + String(n).padStart(6, "0");
  const row = (n: number, form: string, day: string) => ({
    accessionNumber: id(n), primaryDocument: "report.htm", filingDate: day, reportDate: day, form,
  });
  const columns = (items: ReturnType<typeof row>[]) =>
    Object.fromEntries(Object.keys(items[0]!).map(k => [k, items.map(x => x[k as keyof typeof x])]));
  const quarter = row(41, "10-Q", "2023-09-30"), annual = row(42, "10-K", "2022-12-31");
  const recent = columns([...Array.from({ length: 40 }, (_, i) => row(i+1, "8-K", "2023-11-01")), quarter]);
  for (const r of [quarter, annual]) {
    const source = { ticker, accessionNumber: r.accessionNumber, filedAt: r.filingDate, form: r.form, reportDate: r.reportDate,
      documentUrl: secArchiveDocumentUrl(secArchiveRoot(Number(cik), r.accessionNumber), r.primaryDocument) };
    await cache.setCache("sec:disclosure-audit:v1:" + ticker + ":" + r.accessionNumber, { ticker, source, rawKey: "raw" }, stamp);
  }
  const page = "CIK" + cik + "-submissions-001.json";
  let reads = 0;
  const get = async (request: RequestInfo | URL) => {
    if (String(request).endsWith(page)) {
      reads++;
      return Response.json(columns([annual, row(43, "10-Q", "2022-09-30")]));
    }
    return Response.json({ cik, filings: { recent, files: [{ name: page, filingFrom: "2022-01-01", filingTo: "2022-12-31" }] } });
  };
  for (let i = 0; i < 2; i++) await refreshCompanyEvents(env, ticker, get, new Date(stamp), { forceList: true });
  const pageRows = await new D1SecRepository(DB).listPublicFilings(ticker, null, 50);
  assert.equal(pageRows.filings.length, 42);
  assert.deepEqual(pageRows.filings.slice(-2).map(f => f.accessionNumber), [id(41), id(42)]);
  assert.equal(reads, 1);
  assert.equal(sql.prepare("SELECT count(*) n FROM pipeline_outbox WHERE type='filings.indexed'").get()?.n, 1);
  assert.equal(sql.prepare("SELECT count(*) n FROM pipeline_outbox WHERE type='filing.discovered'").get()?.n, 0);
});
