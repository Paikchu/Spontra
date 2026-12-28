import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { parseCsv } from "../../../../foundation/filing-material/runtime.ts";
import type { BusinessFlowQuarter, FlowAmount, PublicBusinessFlow } from "../../../../foundation/financials/business-flow-contract.ts";
import { secArchiveDocumentUrl, secArchiveRoot } from "../../../../foundation/sec-archive/sec-sources.ts";
import { sha256 } from "../../../../lib/sha256.ts";
import type { AnalysisEnv } from "../../../../operations.ts";
import { captureSnapshot, latestResearch } from "./snapshot.ts";
import { sourceState } from "../valuation/view.ts";

const ticker = "TEST.B";
const now = new Date("2026-12-09T16:00:00Z");
const cik = "0000000042";
const accession = (n: number) => cik + "-26-" + String(n).padStart(6, "0");
const document = (id: string) => secArchiveDocumentUrl(secArchiveRoot(42, id), "test.htm");

function quarter(start: string, end: string, reportedAt: string, index: number): BusinessFlowQuarter {
  const id = accession(index), url = document(id);
  const entry = (concept: string, value: number): FlowAmount => ({
    value: String(value), basis: "reported", definition: concept, comparabilityKey: concept, sourceIds: [id],
    lineage: [{ accession: id, url, concept, contextId: end, periodStart: start, periodEnd: end, dimensions: {}, parserVersion: "test" }],
  });
  const values = { revenue: 125.5, cost: 65.5, gross: 60, operatingExpenses: 50, operating: 10, other: 0, pretax: 10, tax: 12, net: -2 };
  return {
    id: end, label: end, incomeModel: "standard", periodType: "3M", periodStart: start, periodEnd: end,
    currency: "USD", scale: 1e6, reportedAt, basisLabel: "quarter", sources: [{ id, title: "SEC filing", url, publishedAt: reportedAt }],
    figures: Object.fromEntries(Object.entries(values).map(([name, value]) => [name, entry(name, value)])),
    segmentsComplete: true, segments: [{
      id: "test", name: 'Support, "A"', revenue: entry("revenue", 125.5), sourceIds: [id],
      description: "", products: [], customers: null, monetization: null, disclosure: "",
    }],
  };
}

function fixture(t: TestContext) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(`
    CREATE TABLE sec_cache(cache_key TEXT PRIMARY KEY, payload TEXT, fetched_at TEXT);
    CREATE TABLE financial_collection_jobs(cik TEXT, ticker TEXT, generation INTEGER, status TEXT, reasons_json TEXT, updated_at TEXT);
    CREATE TABLE financial_complete_current(cik TEXT, version_id TEXT);
    CREATE TABLE financial_complete_versions(cik TEXT, version_id TEXT, ticker TEXT, generation INTEGER, payload_json TEXT);
    CREATE TABLE sec_filings(filing_id TEXT, ticker TEXT, accession_number TEXT, cik TEXT, form TEXT, filing_date TEXT,
      accepted_at TEXT, items TEXT, report_date TEXT, document_url TEXT, index_url TEXT);
    CREATE TABLE research_publications(publication_id TEXT PRIMARY KEY, subject_key TEXT, skill_id TEXT, ticker TEXT, accession_number TEXT,
      version_number INTEGER, run_id TEXT, title TEXT, summary TEXT, toc_json TEXT, body_r2_key TEXT, content_sha256 TEXT,
      data_as_of TEXT, published_at TEXT);
    CREATE TABLE research_current_publications(subject_key TEXT PRIMARY KEY, publication_id TEXT);
    CREATE TABLE research_runs(subject_key TEXT, skill_id TEXT, status TEXT, created_at TEXT, trigger_mode TEXT, source_fingerprint TEXT);
  `);
  for (const migration of ["0098_research_valuation", "0102_earnings_filing_order"]) {
    sql.exec(readFileSync(new URL(`../../../../../migrations/${migration}.sql`, import.meta.url), "utf8"));
  }
  const bodies = new Map<string, string>();
  const env = {
    DB: {
      prepare: (query: string) => ({ bind: (...values: SQLInputValue[]) => ({
        first: async () => sql.prepare(query).get(...values) ?? null,
        all: async () => ({ results: sql.prepare(query).all(...values) }),
      }) }),
    },
    SEC_FILINGS: { get: async (id: string) => bodies.has(id) ? { text: async () => bodies.get(id) } : null },
  } as unknown as AnalysisEnv;
  const cache = (key: string, data: unknown) => sql.prepare("INSERT INTO sec_cache VALUES(?,?,?)").run(key, JSON.stringify(data), now.toISOString());
  cache("sec:discovery:v1:" + ticker, { name: "Example Corp" });
  const latest = quarter("2026-07-01", "2026-09-30", "2026-11-12", 2);
  const flow: PublicBusinessFlow = {
    ticker, schemaVersion: "business-flow.v1", fetchedAt: "2026-11-13T00:00:00Z",
    quarters: [latest, quarter("2026-04-01", "2026-06-30", "2026-08-01", 1)],
  };
  sql.prepare("INSERT INTO financial_complete_current VALUES(?, 'one')").run(cik);
  sql.prepare("INSERT INTO financial_complete_versions VALUES(?, 'one', ?, 1, ?)").run(cik, ticker, JSON.stringify(flow));
  const addReport = async (id: string, skill: string, date: string, body: string, symbol = ticker) => {
    const subject = skill + ":" + symbol;
    bodies.set(id, body);
    sql.prepare("INSERT INTO research_publications VALUES(?,?,?,?,NULL,1,'run','Title',?,'[]',?,?,?,?)")
      .run(id, subject, skill, symbol, id + " summary", id, await sha256(body), date, date);
  };
  return { env, sql, cache, flow, latest, addReport, bodies };
}

function chart(days: string[], closes: number[], symbol = "TEST-B", currency = "USD"): typeof fetch {
  return async () => Response.json({ chart: { result: [{
    meta: {
      symbol, currency, exchangeTimezoneName: "America/New_York",
      currentTradingPeriod: { regular: { end: Date.parse("2026-12-09T21:00:00Z") / 1000 } },
    },
    timestamp: days.map(d => Date.parse(d + "T14:30:00Z") / 1000),
    indicators: { quote: [{ close: closes }] },
  }] } });
}

test("statement CSV uses original quarter scale, base currency cash flows, dated SEC sources and no quote", async t => {
  const { env, cache, latest, flow } = fixture(t);
  const source = { accession: accession(2), url: document(accession(2)), filedAt: latest.reportedAt! };
  const cashFlow = {
    periodStart: latest.periodStart, periodEnd: latest.periodEnd, currency: "USD", basis: "reported", sources: [source],
    operating: { total: "9876543" }, investing: { lines: [{ group: "capex", value: "-500000" }] },
  };
  cache("sec:map-derived:v1:" + ticker, {
    ticker, builtAt: "2026-11-14", flowKey: JSON.stringify([ticker, flow.fetchedAt, flow.quarters.map(q => q.periodEnd)]),
    reports: { ...flow, quarters: [latest, quarter("2026-01-01", "2026-03-31", "2026-05-10", 3)] },
    capital: { ticker, quarters: [{ periodEnd: latest.periodEnd, cashFlow }, { periodEnd: "2026-06-30", cashFlow }] },
  });
  const data = await captureSnapshot(env, " test.b ", now, chart(["2026-12-08"], [321.23]));
  assert.equal(data.ticker, ticker);
  assert.match(data.name, /Example/i);
  assert.equal(data.currency, "USD");
  assert.equal(data.asOf, now.toISOString());
  assert.equal(data.quote?.price, 321.23);
  const [header, ...rows] = parseCsv(data.financials);
  assert.equal(rows.length, 3);
  const first = Object.fromEntries(header!.map((column, i) => [column, rows[0]![i]]));
  assert.deepEqual(rows.map(row => row[1]), ["2026-09-30", "2026-06-30", "2026-03-31"]);
  assert.equal(first.revenue, "125500000");
  assert.equal(first.grossProfit, "60000000");
  assert.equal(first.operatingIncome, "10000000");
  assert.equal(first.netIncome, "-2000000");
  assert.equal(first.segmentsRevenue, 'Support, "A"=125500000');
  assert.equal(first.operatingCashFlow, "9876543");
  assert.equal(first.capexOutflow, "500000");
  assert.equal(rows[1]![header!.indexOf("operatingCashFlow")], "NA");
  assert.ok(first.statementSources.includes(source.url));
  assert.ok(first.statementSources.includes(source.filedAt));
  assert.doesNotMatch(data.financials + data.context, /321\.23|Yahoo/);
});

test("expectations uses the verified share count on the balance sheet date, with no later cover count", async t => {
  const { env, latest, cache, bodies } = fixture(t);
  const source = { ticker, accessionNumber: accession(2), reportDate: latest.periodEnd, form: "10-Q",
    documentUrl: document(accession(2)), filedAt: "2026-11-12" };
  cache("sec:disclosure-audit:v1:" + ticker + ":test", {
    ticker, source, inventoryKey: "inventory", archivedAt: "2026-11-13T00:00:00Z",
  });
  const fact = (end: string, amount: number) => ({
    kind: "numeric", status: "parsed", taxonomy: "standard", numericValue: String(amount),
    unit: { denominator: [], numerator: [{ name: "xbrli:shares" }] },
    concept: { name: "us-gaap:CommonStockSharesOutstanding" },
    context: { entity: { identifier: cik }, period: { kind: "instant", end }, dimensions: [] },
  });
  const debt = (key: string, amount: number, currency = "USD") => ({
    ...fact(latest.periodEnd, amount), concept: { name: "us-gaap:" + key },
    unit: { denominator: [], numerator: [{ name: "iso4217:" + currency, namespaceUri: "http://www.xbrl.org/2003/iso4217" }] },
  });
  bodies.set("inventory", JSON.stringify({ source, facts: [
    fact("2026-11-01", 7738), fact(latest.periodEnd, 7100),
    debt("ShortTermBorrowings", 54), debt("ShortTermBorrowings", 54), debt("CommercialPaper", 0),
    debt("FinanceLeaseLiability", 135), debt("LongTermDebtCurrent", 23),
    debt("NotesPayableCurrent", 15, "EUR"), debt("DebtCurrent", 5), debt("DebtCurrent", 7),
  ] }));
  const capture = () => captureSnapshot(env, ticker, now, chart([], []));
  const snapshot = await capture();
  assert.match(snapshot.capital!, /期末在外普通股 .*7100 股/);
  assert.doesNotMatch(snapshot.capital!, /7738/);
  assert.equal(snapshot.capital!.match(/ShortTermBorrowings/g)?.length, 1);
  assert.match(snapshot.capital!, /LongTermDebtCurrent \| 23 \| USD/);
  assert.match(snapshot.capital!, /FinanceLeaseLiability \| 135 \| USD/);
  assert.match(snapshot.capital!, /CommercialPaper \| 0 \| USD/);
  assert.doesNotMatch(snapshot.capital!, /NotesPayableCurrent|us-gaap:DebtCurrent/);
  bodies.delete("inventory");
  const missing = await capture();
  assert.equal(missing.capital, undefined);
  assert.equal(missing.financials, snapshot.financials);
});

test("only completed exchange sessions count, newest twenty closes and exact seven-day cutoff", async t => {
  const { env } = fixture(t);
  const days = Array.from({ length: 111 }, (_, i) => new Date(now.getTime() - (110 - i) * 86400000))
    .filter(d => d.getUTCDay() % 6).map(d => d.toISOString().slice(0, 10));
  const prices = days.map((_, i) => i === 0 ? 999 : i === days.length - 1 ? 9999 : 100 + i);
  const result = await captureSnapshot(env, ticker, now, chart(days, prices));
  const quote = result.quote!;
  assert.equal(result.closes.length, 70);
  assert.deepEqual(result.closes[0], { date: days.at(-71), close: prices.at(-71) });
  assert.deepEqual(result.closes.at(-1), { date: quote.day, close: quote.price });
  assert.ok(result.closes.every((point, i) => !i || point.date > result.closes[i - 1]!.date));
  assert.equal(quote.symbol, "TEST-B");
  assert.equal(quote.count, 20);
  assert.equal(quote.startDay, days.at(-21));
  assert.equal(quote.low, prices.at(-21));
  assert.equal(quote.high, prices.at(-2));
  assert.equal(quote.price, prices.at(-2));
  assert.equal(quote.simulated, false);
  assert.equal(quote.day, "2026-12-08");
  assert.equal(new URL(quote.url).searchParams.get("range"), "3mo");
  assert.equal(new URL(quote.url).searchParams.get("interval"), "1d");
  const closed = await captureSnapshot(env, ticker, new Date("2026-12-09T21:05:00Z"), chart(days, prices));
  assert.equal(closed.quote?.day, "2026-12-09");
  assert.ok((await captureSnapshot(env, ticker, now, chart(["2026-12-02"], [100]))).quote);
  for (const invalid of [
    chart(["2026-12-01"], [100]), chart(["2026-12-08"], [100], "OTHER"),
    chart(["2026-12-08"], [100], "TEST-B", ""), chart(["2026-12-09"], [100]),
    chart(["2026-12-08"], [0]), async () => { throw new Error("Unavailable"); },
  ]) {
    const unavailable = await captureSnapshot(env, ticker, now, invalid);
    assert.equal(unavailable.quote, null);
    assert.deepEqual(unavailable.closes, []);
  }
});

test("the filing index excludes future acceptances and other issuers, and is limited to twenty dated reports", async t => {
  const { env, sql } = fixture(t);
  const insert = (i: number, symbol: string, date: string, accepted: string | null = null) => {
    sql.prepare("INSERT INTO sec_filings VALUES(?,?,?,?,?,?,?,'','',?,'')")
      .run(accession(i), symbol, accession(i), cik, "8-K", date, accepted, document(accession(i)));
  };
  for (let i = 1; i <= 22; i++) insert(i, ticker, "2026-12-08");
  insert(23, ticker, "2026-12-09", "2026-12-09T18:30:00Z");
  insert(24, ticker, "2026-12-10");
  insert(25, "OTHER", "2026-12-09");
  const { filings } = await captureSnapshot(env, ticker, now, chart([], []));
  assert.equal(filings.length, 20);
  assert.equal(filings[0]!.accessionNumber, accession(22));
  assert.equal(filings.at(-1)!.accessionNumber, accession(3));
  assert.equal(filings[0]!.documentUrl, document(accession(22)));
});

test("prior watch is isolated from the memo and auxiliary reports are same-ticker, latest and known at cutoff", async t => {
  const { env, addReport, bodies } = fixture(t);
  const body = "# Original report\n\n## 后续关注\n优先采用明确的核对项。\n\n## 价格\n旧价格不得出现在待核对项。\n\n## 下次核对\n待检查订单。\n\n## 来源\n其他段落。";
  await addReport("prev", "expectations", "2026-11-28", body);
  await addReport("future", "expectations", "2026-12-10", body);
  await addReport("unrelated", "expectations", "2026-12-01", body, "OTHER");
  await addReport("old", "business", "2026-10-01", body);
  await addReport("biz", "business", "2026-12-01", body);
  await addReport("earn", "earnings", "2026-11-23", body);
  await addReport("late-earn", "earnings", "2026-12-09T16:00:01Z", body);
  await addReport("late-biz", "business", "2026-12-12", body);
  const frozen = await captureSnapshot(env, ticker, now, chart([], []));
  assert.deepEqual(frozen.prior, { id: "prev", publishedAt: "2026-11-28", watch: "待检查订单。" });
  assert.match(frozen.context, /biz summary/);
  assert.match(frozen.context, /earn summary/);
  assert.doesNotMatch(frozen.context, /old summary|future|unrelated|late-earn|late-biz|旧价格/);
  bodies.set("prev", "## 下次核对\nTampered");
  assert.equal((await captureSnapshot(env, ticker, now, chart([], []))).prior?.watch, "上期摘要（仅作线索）：prev summary");
});

test("related watch sections and prior summaries remain useful without a prescribed report outline", async t => {
  const { env, addReport } = fixture(t);
  const read = async (input = env) => (await captureSnapshot(input, ticker, now, chart([], []))).prior?.watch;
  await addReport("related", "expectations", "2026-11-22", "# 答复\n## 后续关注与验证\n应收账款回收期。\n## 其他\n不应带入");
  assert.equal(await read(), "应收账款回收期。");
  assert.equal(await read({ DB: env.DB } as AnalysisEnv), "上期摘要（仅作线索）：related summary");
  await addReport("plain", "expectations", "2026-11-23", "# 研究\n## 经营变化\n业务规模变化。");
  assert.equal(await read(), "上期摘要（仅作线索）：plain summary");
});

test("quotes keep their own units with missing storage, mismatched currencies and unavailable statements", async t => {
  const { env, sql, flow } = fixture(t);
  const quotes = chart(["2026-12-07", "2026-12-08"], [149, 152], "TEST-B", "GBp");
  const empty = await captureSnapshot({} as AnalysisEnv, ticker, now, quotes);
  assert.equal(empty.currency, null);
  assert.equal(empty.quote?.currency, "GBp");
  assert.equal(empty.quote?.price, 152);
  assert.deepEqual(empty.closes, [{ date: "2026-12-07", close: 149 }, { date: "2026-12-08", close: 152 }]);
  assert.deepEqual(empty.filings, []);
  assert.equal(empty.prior, null);
  const noR2 = await captureSnapshot({ DB: env.DB } as AnalysisEnv, ticker, now, quotes);
  assert.equal(noR2.currency, "USD");
  assert.deepEqual(noR2.quote, empty.quote);
  assert.match(noR2.context, /报价币种 GBp，财报币种 USD。币种不同，未进行汇率换算/);
  sql.prepare("UPDATE financial_complete_versions SET payload_json=?").run(JSON.stringify({ ...flow, fetchedAt: "2026-12-10" }));
  const future = await captureSnapshot(env, ticker, now, quotes);
  assert.equal(future.currency, null);
  assert.deepEqual(future.quote, empty.quote);
  sql.exec("DROP TABLE sec_cache");
  assert.deepEqual((await captureSnapshot(env, ticker, now, quotes)).closes, empty.closes);
});

test("invalid requests do not attempt a market read", async () => {
  let requests = 0;
  const never: typeof fetch = async () => {
    requests++;
    return new Response(null, { status: 503 });
  };
  assert.equal((await captureSnapshot({} as AnalysisEnv, "INVALID/", now, never)).quote, null);
  assert.equal((await captureSnapshot({} as AnalysisEnv, ticker, new Date(NaN), never)).quote, null);
  assert.equal(requests, 0);
});

test("capital notes keep restricted cash, securities, debt, leases and stock captions separate with the original SEC labels", async t => {
  const { env, cache, latest, flow } = fixture(t);
  const source = { accession: accession(2), url: document(accession(2)), filedAt: latest.reportedAt!, form: "10-Q" };
  const balanceSheet = {
    asOf: latest.periodEnd, currency: "USD", source,
    assets: [
      { group: "cash", label: "Cash and equivalents", concept: "CashAndCashEquivalentsAtCarryingValue", value: "12500000" },
      { group: "cash", label: "Restricted cash, current", concept: "RestrictedCashCurrent", value: "5750000" },
      { group: "cash", label: "Marketable securities", concept: "MarketableSecuritiesCurrent", value: "1720000" },
      { group: "investments", label: "Long-term investments", concept: "LongTermInvestments", value: "640000" },
    ],
    liabilities: [
      { group: "debt", label: "Recourse debt, current", concept: "RecourseDebtCurrent", value: "6500000" },
      { group: "debt", label: "Non-recourse debt, non-current", concept: "NonRecourseDebtNonCurrent", value: "5700000" },
      { group: "leases", label: "Finance lease liabilities", concept: "FinanceLeaseLiability", value: "110000" },
      { group: "leases", label: "Operating lease liabilities", concept: "OperatingLeaseLiability", value: "390000" },
    ],
    equity: [
      { group: "paidIn", label: "Class A common stock", concept: "CommonStockValue", value: "2300" },
      { group: "paidIn", label: "Treasury stock | at cost", concept: "TreasuryStockValue", value: "-60" },
    ],
  };
  cache("sec:map-derived:v1:" + ticker, {
    ticker, builtAt: "2026-11-14", flowKey: JSON.stringify([ticker, flow.fetchedAt, flow.quarters.map(q => q.periodEnd)]),
    capital: { ticker, quarters: [{ periodEnd: latest.periodEnd, balanceSheet }] },
  });
  const { capital } = await captureSnapshot(env, ticker, now, chart([], []));
  assert.ok(capital);
  for (const part of [latest.periodEnd, source.form, source.filedAt, source.accession, source.url]) assert.ok(capital.includes(part));
  for (const line of [...balanceSheet.assets, ...balanceSheet.liabilities, ...balanceSheet.equity]) {
    assert.ok(capital.includes([line.label.replace("|", "\\|"), line.concept, line.value, "USD"].join(" | ")));
  }
  assert.doesNotMatch(capital, /19970000|12200000|2300 \| shares/);
});

test("release share observations retain their weighted-average basis and are not turned into period-end counts", async t => {
  const { env, cache, latest, flow } = fixture(t);
  const release = {
    ticker, periodStart: latest.periodStart, periodEnd: latest.periodEnd, currency: "USD", form: "8-K",
    accession: accession(2), filedAt: latest.reportedAt, url: document(accession(2)),
  };
  const row = { table: 3, row: 8, column: 1, periodEnd: latest.periodEnd, currency: "USD" };
  cache("sec:map-derived:v1:" + ticker, {
    ticker, builtAt: "2026-11-14", flowKey: JSON.stringify([ticker, flow.fetchedAt, flow.quarters.map(q => q.periodEnd)]),
    release: { ...release, facts: {
      diluted_shares: { ...row, label: "Diluted", value: 50000000, unit: "shares" },
      short_term_debt: { ...row, label: "Short-term borrowings", value: 0, unit: "USD" },
      debt: { ...row, label: "Combined debt", value: 123456, unit: "USD", derivationFormula: "short + long" },
      cash: { ...row, label: "Prior period cash", periodEnd: "2026-06-30", value: 42, unit: "USD" },
      investments: { ...row, label: "Other currency", value: 50, unit: "GBP" },
    } },
  });
  const { capital } = await captureSnapshot(env, ticker, now, chart([], []));
  assert.ok(capital);
  assert.match(capital, /季度加权平均稀释股数 \| Diluted \| 3\/8\/1 \| 50000000 \| shares/);
  assert.match(capital, /Short-term borrowings \| 3\/8\/1 \| 0 \| USD/);
  assert.doesNotMatch(capital, /Combined debt|Prior period cash|Other currency/);
});

test("an absent or mismatched capital source leaves the existing snapshot shape and amounts intact", async t => {
  const { env, sql, latest, flow } = fixture(t);
  const read = () => captureSnapshot(env, ticker, now, chart([], []));
  const original = await read();
  assert.ok(!("capital" in original));
  const source = { accession: accession(2), url: document(accession(2)), filedAt: latest.reportedAt, form: "10-Q" };
  const balanceSheet = {
    asOf: latest.periodEnd, currency: "USD", source,
    assets: [{ group: "cash", label: "Cash", concept: "CashAndCashEquivalentsAtCarryingValue", value: "1500000" }],
    liabilities: [], equity: [],
  };
  for (const patch of [
    { source: null }, { source: { ...source, filedAt: "2026-12-10" } }, { source: { ...source, url: "https://example.test/balance" } },
    { source: { ...source, url: secArchiveDocumentUrl(secArchiveRoot(12, accession(2)), "test.htm") } },
    { asOf: "2026-06-30" }, { currency: "EUR" },
  ]) {
    sql.prepare("INSERT OR REPLACE INTO sec_cache VALUES(?,?,?)").run("sec:map-derived:v1:" + ticker, JSON.stringify({
      ticker, builtAt: "2026-11-14", flowKey: JSON.stringify([ticker, flow.fetchedAt, flow.quarters.map(q => q.periodEnd)]),
      capital: { ticker, quarters: [{ periodEnd: latest.periodEnd, balanceSheet: { ...balanceSheet, ...patch } }] },
    }), now.toISOString());
    assert.deepEqual(await read(), original);
  }
});

test("late historical analyses and same-day releases do not replace the full earnings filing in a frozen snapshot", async t => {
  const { env, sql, addReport } = fixture(t);
  const filing = async (n: number, form: string, day: string, publicationDay: string) => {
    const id = "pub" + n, key = accession(n);
    sql.prepare("INSERT INTO sec_filings VALUES(?,?,?,?,?,?,?,'','',?,'')")
      .run(key, ticker, key, cik, form, day, day + "T12:00:00Z", document(key));
    await addReport(id, "earnings", publicationDay, "Report");
    sql.prepare("UPDATE research_publications SET accession_number=?,subject_key=?,data_as_of=? WHERE publication_id=?")
      .run(key, "earnings:" + ticker + ":" + key, day, id);
  };
  await filing(1, "10-Q", "2026-12-01", "2026-12-02");
  await filing(2, "8-K", "2026-12-01", "2026-12-03");
  for (let n = 3; n < 26; n++) await filing(n, "10-Q", "2023-01-01", "2026-12-06");
  await filing(26, "10-K", "2026-12-08", "2026-12-10");
  const latest = async (date: string) => (await latestResearch(env.DB!, ticker, "earnings", Date.parse(date)))?.publicationId;
  assert.equal(await latest("2026-12-01"), undefined);
  assert.equal(await latest("2026-12-09"), "pub1");
  assert.equal(await latest("2026-12-11"), "pub26");

  await addReport("confirmed", "business", "2026-12-01", "Business");
  sql.exec("INSERT INTO research_current_publications SELECT subject_key, publication_id FROM research_publications WHERE publication_id <> 'pub26'");
  const state = () => sourceState(env.DB!, ticker, "one", now);
  assert.equal((await state()).earningsId, "pub1");
  await addReport("price", "valuation", "2026-12-09", "Valuation");
  const bindEarnings = (id: string) => sql.prepare(`INSERT INTO research_valuation_versions
    (publication_id, run_id, ticker, business_id, earnings_id, financial_version, review_on, review_digest)
    VALUES ('price', 'run', ?, 'confirmed', ?, 'one', '2027-01-01', 'approved')`).run(ticker, id);
  assert.throws(() => bindEarnings("pub9"), /valuation inputs changed/);
  assert.throws(() => bindEarnings("pub2"), /valuation inputs changed/);
  bindEarnings("pub1");
  sql.exec("INSERT INTO research_current_publications SELECT subject_key, publication_id FROM research_publications WHERE publication_id = 'pub26'");
  assert.equal((await sourceState(env.DB!, ticker, "one", new Date("2026-12-11"))).earningsId, "pub26");
});
