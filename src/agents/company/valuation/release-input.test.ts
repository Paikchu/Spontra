import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";
import type { BusinessFlowQuarter, FlowAmount } from "../../../foundation/financials/business-flow-contract.ts";
import type { CapitalQuarter } from "../../../foundation/financials/capital-structure-contract.ts";
import type { ReleaseSnapshot } from "../../../foundation/financials/fundamentals/release.ts";
import type { SecHistorySnapshot } from "../../../foundation/financials/fundamentals/sec-history-types.ts";
import { disclosedWholeCompany } from "../../../foundation/financials/runtime/completeness.ts";
import type { FindingData } from "../../../lib/findings-runtime.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { executeValuationWorkflow, runFingerprint } from "./workflow.ts";
import { buildFacts, readValuationData } from "./input.ts";

const periodEnd = "2026-11-30", accession = "0001193125-26-495937", currency = "USD";
const url = "https://www.sec.gov/Archives/edgar/data/1341439/000119312526495937/orcl-ex99_1.htm";
const dates = [
  ["2026-09-01", periodEnd], ["2026-06-01", "2026-08-31"], ["2026-03-01", "2026-05-31"], ["2025-12-01", "2026-02-28"],
] as const;

function dataForRelease(): FindingData & { release: ReleaseSnapshot } {
  const quarters = dates.map(([start, end], i): BusinessFlowQuarter => {
    const id = i === 0 ? accession : "prior-" + i;
    const amount = (value: number): FlowAmount => ({
      value: String(value), basis: "reported", definition: "", comparabilityKey: "basis", sourceIds: [id],
      lineage: [{ accession: id, url, concept: "Test", contextId: "duration", periodStart: start, periodEnd: end, dimensions: {}, parserVersion: "test" }],
    });
    return disclosedWholeCompany({
      id, periodStart: start, periodEnd: end, incomeModel: "direct_operating", currency, scale: 1, periodType: "3M",
      sources: [{ id, title: i === 0 ? "Earnings release (Form 8-K)" : "SEC filing", url }],
      figures: { revenue: amount(100), operatingExpenses: amount(80), operating: amount(20), other: amount(0), pretax: amount(20), tax: amount(10), net: amount(10) },
      expenseComponents: [{ id: "expenses", name: "Expenses", group: "direct", amount: amount(80) }],
      otherComponents: [{ id: "other", name: "Other", amount: amount(0) }],
      label: end, basisLabel: "", reportedAt: null,
      segmentsComplete: true, segments: [],
    });
  });
  const prior = dates.slice(1).map(([start, end], i): CapitalQuarter => ({
    periodEnd: end, balanceSheet: null, yearToDate: null,
    cashFlow: {
      periodStart: start, periodEnd: end, basis: "reported", currency,
      operating: { total: "20", lines: null }, financing: { total: "0", lines: null },
      investing: { total: "-3", lines: [{ id: "capex", label: "CapEx", concept: "CapEx", group: "capex", value: "-3" }] },
      supplemental: [], netChange: "17", fxEffect: null, sources: [{ accession: "prior-" + (i + 1), filedAt: end, form: "10-Q", url }],
    },
  }));
  const fact = (value: number, unit = currency) => ({ value, currency, periodEnd, unit, label: "item", table: 1, row: 2, column: 3, start: 0, end: 5 });
  return {
    quarters, history: null, fundamentals: null, capital: { schemaVersion: "capital-structure.v1", ticker: "ORCL", quarters: prior },
    release: {
      periodStart: dates[0][0], periodEnd, filedAt: "2026-12-14", form: "8-K", ticker: "ORCL", accession, currency, url,
      facts: { cash: fact(91), debt: fact(31), operating_cash_flow: fact(35), capex: fact(10), diluted_shares: fact(3092e6, "shares") },
    },
  };
}

function shares(current: boolean): SecHistorySnapshot {
  const [startDate, endDate] = dates[current ? 0 : 1];
  return { registryVersion: "test", series: [{ seriesId: "shares", annual: [], quarters: [{
    observationId: "shares", seriesId: "shares", metricKey: "shares", value: "3100000000", unit: "shares", basis: "gaap",
    periodScope: "quarter", startDate, endDate, sourceAccession: "official", sourceFiledAt: endDate, sourceVersion: "test",
    qualityStatus: "validated_xbrl", xbrlConcept: "us-gaap:WeightedAverageNumberOfDilutedSharesOutstanding",
  }] }] };
}

test("release balances, diluted shares and three prior quarters form a complete valuation base", () => {
  const data = dataForRelease();
  const { facts, releaseMissing } = buildFacts(data, shares(false), periodEnd, currency);
  const by = (id: string) => facts.find(f => f.id === id);
  assert.equal(releaseMissing, undefined);
  assert.equal(by("cash")?.value, 91);
  assert.equal(by("debt")?.value, 31);
  assert.equal(by("cfo_ttm")?.value, 95);
  assert.equal(by("capex_ttm")?.value, 19);
  assert.equal(by("fcf_ttm")?.value, 76);
  assert.ok(by("cfo_ttm")?.sourceRefs.includes(accession));
  assert.equal(by("shares_diluted_weighted")?.value, 3092e6);
  assert.equal(by("shares_diluted_weighted")?.periodEnd, periodEnd);
  assert.ok(by("shares_diluted_weighted")?.sourceRefs.includes(accession));
  const official = buildFacts(data, shares(true), periodEnd, currency).facts.filter(f => f.id === "shares_diluted_weighted");
  assert.deepEqual(official.map(f => f.value), [3100e6]);
});

test("missing, stale or mismatched inputs hold only the applicable provisional valuation", () => {
  const data = dataForRelease();
  delete data.release.facts.capex;
  delete data.release.facts.cash;
  delete data.release.facts.diluted_shares;
  const gaps = () => buildFacts(data, shares(false), periodEnd, currency).releaseMissing;
  assert.deepEqual(gaps(), ["capex_ttm", "cash", "shares_diluted_weighted"]);
  data.quarters[0]!.incomeModel = "insurance";
  assert.equal(gaps(), undefined);
  data.quarters[0]!.incomeModel = "standard";
  data.quarters[0]!.sources[0]!.title = "SEC filing";
  assert.equal(gaps(), undefined);
  const mismatch = dataForRelease();
  mismatch.release.accession = "different-release";
  assert.ok(buildFacts(mismatch, null, periodEnd, currency).releaseMissing?.includes("shares_diluted_weighted"));
});

function database(sql: DatabaseSync): D1Database {
  return {
    prepare: (query: string) => ({ bind: (...args: SQLInputValue[]) => ({
      first: async () => sql.prepare(query).get(...args) ?? null,
      run: async () => sql.prepare(query).run(...args),
    }) }),
    batch: async (statements: { run(): Promise<unknown> }[]) => Promise.all(statements.map(s => s.run())),
  } as unknown as D1Database;
}

test("an incomplete release records its gaps without starting research or replacing the previous report", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(`
    CREATE TABLE valuation_current (ticker TEXT PRIMARY KEY, version_id TEXT, latest_attempt_json TEXT, request_generation INTEGER, last_fingerprint TEXT, updated_at TEXT);
    CREATE TABLE publication_revisions (ticker TEXT, resource TEXT, revision TEXT, PRIMARY KEY(ticker,resource));
    INSERT INTO valuation_current VALUES ('ORCL', 'previous', NULL, 3, 'prior', '2026-09-15');
  `);
  const env = { DB: database(sql), FEATURE_RESOLVED: JSON.stringify({
    enabled: { filings: true, tree: true, valuation: true }, tickers: { filings: ["ORCL"], tree: ["ORCL"], valuation: ["ORCL"] },
  }) } as AnalysisEnv;
  const fingerprint = await runFingerprint("release");
  const result = await executeValuationWorkflow({ ticker: "ORCL", fingerprint }, {
    do: async <T>(name: string, callback: () => Promise<T>) => {
      if (name === "valuation-input") return { fingerprint: "release", releaseMissing: ["capex_ttm"], financialPeriodEnd: periodEnd } as T;
      assert.notEqual(name, "valuation-quote");
      return callback();
    },
  }, env, async () => assert.fail("unexpected network request"));
  const row = sql.prepare("SELECT * FROM valuation_current").get()!;
  assert.equal(result.status, "empty");
  assert.equal(row.version_id, "previous");
  assert.equal(row.last_fingerprint, fingerprint);
  const attempt = JSON.parse(String(row.latest_attempt_json));
  assert.equal(attempt.reportStatus, "insufficient");
  assert.equal(attempt.gaps[0].field, "capex_ttm");
  assert.equal(attempt.gaps[0].period, periodEnd);
});

test("a cached extract cannot outlive the published period or a same-quarter replacement filing", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(`
    CREATE TABLE sec_cache (cache_key TEXT PRIMARY KEY, payload TEXT, fetched_at TEXT);
    CREATE TABLE financial_collection_jobs (ticker TEXT, cik TEXT, generation INTEGER, status TEXT, reasons_json TEXT, updated_at TEXT);
    CREATE TABLE financial_complete_current (cik TEXT, version_id TEXT);
    CREATE TABLE financial_complete_versions (cik TEXT, version_id TEXT, ticker TEXT, generation INTEGER, payload_json TEXT);
    CREATE TABLE sec_filings (cik TEXT, ticker TEXT);
    INSERT INTO financial_collection_jobs VALUES ('ORCL', '0001341439', 1, 'succeeded', '[]', '');
    INSERT INTO financial_complete_current VALUES ('0001341439', 'latest');
  `);
  const env = { DB: database(sql) } as AnalysisEnv;
  const data = dataForRelease();
  const extract = { schemaVersion: "period-extract.v1", ticker: "ORCL", periodEnd, data };
  const payload = { schemaVersion: "business-flow.v1", ticker: "ORCL", fetchedAt: null, quarters: data.quarters.slice(0, 2) };
  sql.prepare("INSERT INTO financial_complete_versions VALUES ('0001341439', 'latest', 'ORCL', 1, ?)").run(JSON.stringify(payload));
  const cache = () => sql.prepare("INSERT OR REPLACE INTO sec_cache VALUES ('period-extract:v1:ORCL', ?, '')").run(JSON.stringify(extract));
  cache();
  assert.equal((await readValuationData(env, "ORCL"))?.data.release?.accession, accession);
  data.quarters[0]!.sources[0]!.id = "older-filing";
  cache();
  assert.equal(await readValuationData(env, "ORCL"), null);
  data.quarters.shift();
  extract.periodEnd = data.quarters[0]!.periodEnd;
  cache();
  assert.equal(await readValuationData(env, "ORCL"), null);
});

test("independent SEC cash flow points fill individual holes and reject stale or mixed-currency fallback", async () => {
  const data = dataForRelease();
  delete data.release.facts.cash;
  delete data.release.facts.capex;
  data.capital!.quarters[0].cashFlow!.investing.lines = null;
  const points = [{ periodEnd, valueDecimal: "9", sourceAccession: "official" },
    { periodEnd: dates[1][1], valueDecimal: "4", sourceAccession: "prior" }];
  data.fundamentals = { series: [
    { metricKey: "cash_and_cash_equivalents", currency, unitFamily: "currency", available: true, category: "balance_sheet", label: "Cash", points: [points[0]] },
    { metricKey: "capital_expenditure", currency, unitFamily: "currency", available: true, category: "cash_flow", label: "CapEx", points },
  ] };
  const base = () => buildFacts(data, null, periodEnd, currency);
  assert.equal(base().facts.find(f => f.id === "cash")?.value, 9);
  assert.equal(base().facts.find(f => f.id === "capex_ttm")?.value, 9 + 4 + 3 + 3);
  assert.equal(base().releaseMissing, undefined);
  data.fundamentals.series[0].currency = "EUR";
  points[1].periodEnd = "2026-07-31";
  assert.deepEqual(base().releaseMissing, ["capex_ttm", "cash"]);
});

test("tagged financing uses only consolidated balances in the selected filing and respects the as-of cutoff", async () => {
  const { financingFromFiling } = await import("./statement-fallback.ts");
  const query = { ticker: "TEST", periodEnd, currency, cik: "1341439", researchAsOf: "2026-12-15T00:00:00Z" };
  const material = {
    createdAt: "2026-12-14T12:00:00Z", ref: { ticker: query.ticker, accession },
    filing: { ...query, form: "10-Q", accession, reportDate: periodEnd, filedAt: "2026-12-14", documentUrl: url },
    facts: [["DebtCurrent", 0], ["LongTermDebtNoncurrent", 120], ["FinanceLeaseLiabilityCurrent", 4], ["FinanceLeaseLiabilityNoncurrent", 9]]
      .map(([name, value]) => ({ concept: "us-gaap:" + name, value, unit: currency, periodMonths: 0, periodStart: null, periodEnd,
        factId: String(name), sourceLocator: {start: 0, end: 1}, tagged: true, dimensions: "" })),
  } as unknown as import("../../../foundation/filing-material/contract.ts").MaterialSnapshot;
  const read = () => financingFromFiling(material, query);
  assert.deepEqual(read().map(f => [f.id, f.value]), [["debt", 120], ["finance_leases", 13]]);
  material.facts[0].dimensions = "segment=Europe";
  assert.ok(!read().some(f => f.id === "debt"));
  material.facts[0].dimensions = "";
  material.facts.push({ ...material.facts[1], value: 121 });
  assert.ok(!read().some(f => f.id === "debt"));
  assert.deepEqual(financingFromFiling(material, { ...query, researchAsOf: "2026-12-13T15:00:00Z" }), []);
  assert.deepEqual(financingFromFiling(material, { ...query, ticker: "OTHER" }), []);
});
