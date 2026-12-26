import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { sha256 } from "../../../lib/sha256.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { readMacroCompanyEvidence } from "./macro-evidence.ts";

const cutoff = "2026-11-05T15:00:00.000Z";
const before = "2026-11-05T14:20:00.000Z";
const after = "2026-11-05T15:01:00.000Z";
const ticker = "TEST";
const cik = "0000000042";
const quarter = "2026-09-30";
const accession = (n: number) => "0000000042-26-" + String(n).padStart(6, "0");
const url = (n: number) => "https://www.sec.gov/Archives/edgar/data/42/" + accession(n).replaceAll("-", "") + "/release.htm";

function fixture(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE sec_filings (ticker, cik, form, accession_number, filing_date, report_date,
    accepted_at, items, document_url, created_at);
    CREATE TABLE sec_cache (cache_key PRIMARY KEY, payload, fetched_at);
    CREATE TABLE research_publications (publication_id, subject_key, version_number, ticker,
      skill_id, accession_number, data_as_of, published_at, title, summary, body_r2_key, content_sha256);
    CREATE TABLE research_current_publications (subject_key PRIMARY KEY, version_number);`);
  const bodies = new Map<string, string>();
  const env = {
    DB: { prepare(sql: string) {
      assert.match(sql, /^\s*SELECT/i);
      return { bind: (...args: SQLInputValue[]) => ({
        first: async () => db.prepare(sql).get(...args) ?? null,
        all: async () => ({ results: db.prepare(sql).all(...args) }),
      }) };
    } },
    SEC_FILINGS: {
      async get(key: string, options: { range: { length: number } }) {
        assert.ok(options.range.length <= (key.startsWith("sec-materials/") ? 4 * 1024 * 1024 : 65_536));
        const body = bodies.get(key);
        return body ? { text: async () => body.slice(0, options.range.length) } : null;
      },
    },
  } as unknown as AnalysisEnv;
  function file(n: number, form = "10-Q", report = quarter, accepted: string | null = before, items = "") {
    db.prepare("INSERT INTO sec_filings VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(ticker, cik, form, accession(n), (accepted || cutoff).slice(0, 10), report, accepted, items, url(n), before);
  }
  function cache(key: string, data: unknown, at = before) {
    db.prepare("INSERT OR REPLACE INTO sec_cache VALUES (?,?,?)").run(key, JSON.stringify(data), at);
  }
  async function report(n: number | null, id: string, at: string, body: string, version = 1) {
    const skill = n === null ? "business" : "earnings";
    const subject = skill + ":" + ticker + ":" + n;
    const key = "research-v2/publications/" + subject + "/" + id + ".md";
    db.prepare("INSERT INTO research_publications VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(id, subject, version, ticker, skill, n === null ? null : accession(n), quarter, at,
        "公开研究", "已发布摘要 " + id, key, await sha256(body));
    db.prepare("INSERT OR REPLACE INTO research_current_publications VALUES (?,?)").run(subject, version);
    bodies.set(key, body);
    return key;
  }
  return { db, env, file, cache, report, bodies, read: () => readMacroCompanyEvidence(env, " test ", cutoff) };
}

test("uses the most recent report period, exact accession and version available at the trigger", async (t) => {
  const { file, report, read } = fixture(t);
  file(1, "10-Q", "2026-06-30", "2026-08-01T13:00:00Z");
  file(2);
  file(3, "10-Q/A", quarter, after);
  await report(1, "prior", cutoff, "旧季度迟发分析");
  await report(2, "v1", before, "# 报告\n## 结论\n利润有韧性\n## 风险\n融资成本和订单取消需核实");
  await report(2, "v2", after, "事后修订", 2);
  await report(null, "business", before, "业务基线与产品需求");
  const r = await read();
  assert.equal(r.status, "current");
  assert.equal(r.ticker, ticker);
  assert.equal(r.latestFiling?.accessionNumber, accession(2));
  assert.equal(r.latestFiling?.documentUrl, url(2));
  assert.equal(r.earnings?.publicationId, "v1");
  assert.match(r.earnings!.excerpt, /融资成本/);
  assert.equal(r.business?.publicationId, "business");
  assert.doesNotMatch(JSON.stringify(r), /事后修订|旧季度迟发分析/);
  file(4, "10-Q/A", quarter, null);
  const unknownTime = await read();
  assert.equal(unknownTime.status, "partial");
  assert.equal(unknownTime.latestFiling?.accessionNumber, accession(2));
  assert.match(unknownTime.gaps.join(" "), /无法确认披露时刻/);
});

test("a newly discovered 10-Q cannot inherit the indexed prior period's publication or its figures", async (t) => {
  const { file, report, cache, read } = fixture(t);
  file(1, "10-Q", "2026-06-30", "2026-08-01T13:00:00Z");
  await report(1, "late", cutoff, "旧季报告");
  cache("sec:discovery:v1:TEST", { cik, checkedAt: before, current: [
    { accession: accession(2), form: "10-Q", filingDate: before.slice(0, 10), reportDate: quarter,
      document: "release.htm", acceptedAt: before },
  ] });
  const r = await read();
  assert.equal(r.latestFiling?.accessionNumber, accession(2));
  assert.equal(r.status, "partial");
  assert.equal(r.earnings, null);
  assert.equal(r.latestFiling?.excerpt, null);
  assert.match(r.gaps.join(" "), /申报索引/);
});

test("filters XBRL by accession, annual vs quarterly scope, quality, period, unit and cache time", async (t) => {
  const { file, cache, read } = fixture(t);
  file(1, "20-F");
  const point = { basis: "gaap", currency: "USD", unit: "USD", qualityStatus: "validated_xbrl",
    sourceAccession: accession(1), sourceFiledAt: before.slice(0, 10), endDate: quarter, periodScope: "annual" };
  const facts = { series: [{ seriesId: "revenue", annual: [
    { ...point, value: "100", sourceAccession: accession(2) },
    { ...point, value: "200", endDate: "2025-09-30" },
    { ...point, value: "300", qualityStatus: "unknown" },
    { ...point, value: "400", currency: "EUR" },
    { ...point, value: "500", periodScope: "quarter" },
    { ...point, value: "600" },
  ], quarters: [{ ...point, value: "700", periodScope: "quarter" }] }] };
  cache("sec:fundamentals:TEST", facts);
  const r = await read();
  assert.equal(r.status, "current");
  assert.match(r.latestFiling!.excerpt!, /全年.*revenue 600 USD/);
  cache("sec:fundamentals:TEST", facts, after);
  assert.equal((await read()).latestFiling?.excerpt, null);
});

test("distinguishes a newer 8-K Item 2.02 and later routine disclosures from the periodic report", async (t) => {
  const { file, cache, report, read } = fixture(t);
  file(1, "10-K", "2026-06-30", "2026-08-01T13:00:00Z");
  await report(1, "annual", before, "年报");
  file(2, "8-K", "2026-11-05", before, "2.02,9.01");
  cache("sec:revenue-history:v1:" + cik, {
    schemaVersion: "revenue-history.v1", ticker, updatedAt: before, quarters: [{
      periodStart: "2026-07-01", periodEnd: quarter, revenue: "125", scale: 1e6, currency: "USD", basis: "reported",
      segments: [{ id: "one", name: "one", value: "125" }],
      source: { accession: accession(2), form: "8-K", url: url(2), filedAt: before.slice(0, 10) },
    }],
  });
  const r = await read();
  assert.equal(r.latestFiling?.form, "10-K");
  assert.equal(r.earnings?.publicationId, "annual");
  assert.equal(r.status, "partial");
  assert.match(r.latestUpdate!.excerpt!, /125000000 USD/);
  file(3, "8-K", "2026-11-05", "2026-11-05T14:47:00Z", "5.02");
  const revised = await read();
  assert.equal(revised.latestUpdate?.accessionNumber, accession(3));
  assert.match(revised.gaps.join(" "), /2\.02.*0000000042-26-000002/);
  assert.match(revised.earningsRelease!.excerpt!, /125000000 USD/);
});

test("does not treat an amendment for an older period or a 6-K alone as the latest annual statement", async (t) => {
  const { file, read } = fixture(t);
  file(1, "6-K");
  const updateOnly = await read();
  assert.equal(updateOnly.latestFiling, null);
  assert.equal(updateOnly.status, "partial");
  assert.doesNotMatch(updateOnly.gaps.join(" "), /2\.02/);
  file(2, "40-F", quarter, "2026-11-01T12:00:00Z");
  file(3, "40-F/A", "2025-09-30", cutoff);
  const r = await read();
  assert.equal(r.latestFiling?.form, "40-F");
  assert.equal(r.latestUpdate?.form, "40-F/A");
});

test("uses only bounded, verified published text, falls back to D1 summary and distinguishes absent sources from failures", async (t) => {
  const { file, report, bodies, read, db } = fixture(t);
  assert.equal((await read()).status, "missing");
  file(1);
  const key = await report(1, "now", before, "现金流增长。".repeat(5000));
  assert.ok((await read()).earnings!.excerpt.length <= 920);
  bodies.set(key, "错误对象");
  assert.equal((await read()).earnings?.excerpt, "已发布摘要 now");
  bodies.delete(key);
  assert.equal((await read()).earnings?.excerpt, "已发布摘要 now");
  db.exec("DROP TABLE sec_filings");
  assert.equal((await read()).status, "unavailable");
});

test("uses ready, matching primary MD&A text even without XBRL or a published earnings report", async (t) => {
  const { file, cache, bodies, read } = fixture(t);
  file(1);
  const ref = { ticker, accession: accession(1), version: "example" };
  const stateKey = "filing-material:state:v1:TEST:" + ref.accession;
  const indexKey = "sec-materials/v1/TEST/" + ref.accession + "/example/index.json";
  const state = { status: "ready", ref, preparedAt: before };
  cache(stateKey, state);
  const text = "Interest expense increased by 18% due to refinancing existing borrowings at higher interest rates.";
  const block = { kind: "paragraph", sourceUrl: url(1), title: "Management’s Discussion and Analysis",
    id: "b123", text, range: { sha256: await sha256(text) } };
  const snapshot = {
    ref, createdAt: before,
    filing: { ticker, accession: ref.accession, form: "10-Q", filedAt: before.slice(0, 10),
      reportDate: quarter, documentUrl: url(1), cik },
    documents: [{ url: url(1), type: "10-Q" }],
    blocks: [{ ...block, text: "Interest expense increased by 90% due to a major refinancing transaction." },
      { ...block, sourceUrl: url(2), id: "other" }, block],
  };
  bodies.set(indexKey, JSON.stringify(snapshot));
  const r = await read();
  assert.equal(r.status, "current");
  assert.equal(r.earnings, null);
  assert.equal(r.latestFiling?.excerpt, "SEC 原文摘录 [b123] " + text);
  bodies.set(indexKey, JSON.stringify({ ...snapshot, filing: { ...snapshot.filing, ticker: "OTHER" } }));
  assert.equal((await read()).latestFiling?.excerpt, null);
  bodies.set(indexKey, JSON.stringify(snapshot));
  cache(stateKey, { ...state, preparedAt: after });
  assert.equal((await read()).latestFiling?.excerpt, null);
});

test("returns a matching release analysis if only an 8-K is available, without implying a periodic report", async (t) => {
  const { file, report, read } = fixture(t);
  file(1, "8-K", "2026-11-05", before, "2.02");
  await report(1, "release", cutoff, "本期收入增长来自客户新订单。");
  const r = await read();
  assert.equal(r.latestFiling, null);
  assert.equal(r.earnings, null);
  assert.equal(r.status, "partial");
  assert.match(r.latestUpdate!.excerpt!, /release.*新订单/);
});

test("handles missing times and nullable legacy fields and ignores later ingestion", async (t) => {
  const { file, db, read } = fixture(t);
  file(1);
  db.exec("UPDATE sec_filings SET filing_date = '2026-11-04', accepted_at = NULL, created_at = NULL, items = NULL, document_url = NULL");
  file(2, "10-Q/A");
  db.prepare("UPDATE sec_filings SET created_at = ? WHERE accession_number = ?").run(after, accession(2));
  const r = await read();
  assert.equal(r.latestFiling?.accessionNumber, accession(1));
  assert.equal(r.latestFiling?.acceptedAt, null);
  assert.equal(r.latestFiling?.items, "");
  assert.match(r.latestFiling!.documentUrl, /-index\.htm$/);
  db.exec("UPDATE sec_filings SET filing_date = '2026-11-05'");
  assert.equal((await read()).latestFiling, null);
});

test("uses the canonical SEC symbol but returns the original broker symbol", async (t) => {
  const { file, env, db } = fixture(t);
  file(1);
  db.exec("UPDATE sec_filings SET ticker = 'TEST.B'");
  const r = await readMacroCompanyEvidence(env, "TEST-B", cutoff);
  assert.equal(r.ticker, "TEST-B");
  assert.equal(r.latestFiling?.accessionNumber, accession(1));
});
