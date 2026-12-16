import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { BusinessFlowQuarter } from "../business-flow-contract.ts";
import type { DisclosureArchiveEnv } from "../data/disclosure-audit.ts";
import { normalizeCompanyFacts } from "./sec-history.ts";
import { getSecFundamentals, secFundamentalsKey } from "./sec-fundamentals.ts";
import { readReleaseSnapshot } from "./release.ts";
import { readFindingFundamentals, resolveRef } from "../../../lib/findings-runtime.ts";

const ticker = "TEST", accession = "0000000042-26-000001", periodEnd = "2026-11-30";
const url = "https://www.sec.gov/Archives/edgar/data/42/000000004226000001/earnings.htm";
const quarter = {
  periodType: "3M", periodStart: "2026-09-01", periodEnd, scale: 1e6, currency: "USD",
  figures: { revenue: { value: "250" } },
  sources: [{ title: "Earnings release (Form 8-K)", id: accession, url }],
} as BusinessFlowQuarter;
const html = `<h2>Statements of Operations ($ in millions)</h2>
  <table><tr><th></th><th>Three months ended November 30, 2026</th></tr>
  <tr><td>Revenue</td><td>250</td></tr></table>
  <h2>Statements of Cash Flows ($ in millions)</h2>
  <table><tr><th></th><th>Three months ended November 30, 2026</th></tr>
  <tr><td>Operating cash flow</td><td>90</td></tr>
  <tr><td>Capital expenditures</td><td>(21)</td></tr></table>`;

function archive(db: DatabaseSync) {
  db.exec(`CREATE TABLE sec_cache(cache_key TEXT PRIMARY KEY, payload TEXT, fetched_at TEXT);
    CREATE TABLE sec_filings(ticker TEXT, cik TEXT, filing_date TEXT);
    INSERT INTO sec_filings VALUES ('TEST','0000000042','2026-12-14')`);
  const ref = { ticker, accession, version: "v1" };
  db.prepare("INSERT INTO sec_cache VALUES (?, ?, '')").run("filing-material:state:v1:" + ticker + ":" + accession,
    JSON.stringify({ status: "ready", ref }));
  const manifest = { ref, filing: { ticker, accession, cik: "0000000042", form: "8-K", filedAt: "2026-12-14" },
    documents: [{ type: "EX-99.1", contentType: "text/html", url, bytes: html.length, rawKey: "raw" }] };
  return {
    DB: { prepare: (sql: string) => ({ bind: (...args: SQLInputValue[]) => ({
      first: async () => db.prepare(sql).get(...args) ?? null,
    }) }) },
    SEC_FILINGS: { get: async (key: string) => ({ text: async () => key === "raw" ? html : JSON.stringify(manifest) }) },
  } as unknown as DisclosureArchiveEnv;
}

test("a release fills current gaps without advancing the official snapshot or replacing later XBRL", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const env = archive(db);
  const release = await readReleaseSnapshot(env, ticker, quarter, null);
  assert.equal(release?.facts.capex?.value, 21e6);
  const read = () => getSecFundamentals(env.DB, { ticker, release, metricKeys: ["operating_cash_flow", "capital_expenditure"] });
  const early = await read();
  assert.equal(early.source, "sec_filings");
  assert.equal(early.series[0].points.at(-1)?.releaseUrl, url);
  assert.equal(early.series[0].points.at(-1)?.sourceAccession, accession);
  const data = { quarters: [quarter], capital: null, fundamentals: readFindingFundamentals(early, ticker), history: null, release };
  assert.equal(resolveRef(data, { capital: "operatingCashFlow" }, periodEnd, "quarter")?.value, 90e6);
  assert.equal(resolveRef(data, { fundamental: "capital_expenditure" }, periodEnd, "quarter")?.value, 21e6);
  assert.equal(resolveRef(data, { capital: "capex" }, periodEnd, "fiscal_year"), null);
  assert.equal((await getSecFundamentals(env.DB, { ticker })).status, "pending");
  const official = "0000000042-26-000002";
  const history = normalizeCompanyFacts(ticker, { facts: { "us-gaap": {
    NetCashProvidedByUsedInOperatingActivities: { units: { USD: [
      { form: "10-Q", accn: official, filed: "2026-12-16", start: quarter.periodStart, end: periodEnd, val: 91e6 },
    ] } },
  } } });
  db.prepare("INSERT INTO sec_cache VALUES (?,?,?)").run(secFundamentalsKey(ticker), JSON.stringify(history), "2026-12-16");
  const later = await read();
  assert.equal(later.series[0].points.at(-1)?.valueDecimal, "91000000");
  assert.equal(later.series[0].points.at(-1)?.sourceAccession, official);
  assert.equal(later.series[1].points.at(-1)?.sourceAccession, accession);
  assert.notEqual(early.dataVersion, later.dataVersion);
});

test("reject a release for the wrong filing, currency or conflicting verified income", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const env = archive(db);
  for (const q of [
    { ...quarter, currency: "CAD" },
    { ...quarter, sources: [{ ...quarter.sources[0], title: "SEC filing" }] },
    { ...quarter, sources: [{ ...quarter.sources[0], id: "0000000042-26-000003" }] },
    { ...quarter, scale: 1 },
  ]) assert.equal(await readReleaseSnapshot(env, ticker, q, null), undefined);
});
