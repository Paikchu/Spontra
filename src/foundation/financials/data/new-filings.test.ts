import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';
import { secArchiveDocumentUrl, secArchiveRoot } from '../../sec-archive/sec-sources.ts';
import type { BusinessFlowQuarter, FlowAmount } from '../business-flow-contract.ts';
import { newFilings, readNewFiling, type NewFiling } from './new-filings.ts';
import type { SecReader } from './provider.ts';
import { extractDisclosedQuarters } from './parser.ts';
import { READ_NOTE_VERSION } from './read-note.ts';

const ticker = 'TEST', cik = '0000000011', filedAt = '2026-12-14', periodEnd = '2026-11-30';
const filing = (form: string, number: number, reportDate: string | null = periodEnd, date = filedAt): NewFiling => {
  const accession = `${cik}-26-${String(number).padStart(6, '0')}`;
  return { accession, form, filedAt: date, reportDate, url: secArchiveDocumentUrl(secArchiveRoot(Number(cik), accession), 'test.htm') };
};
const release = filing('8-K', 10);
const newest = {
  periodEnd, reportedAt: filedAt,
  sources: [{ id: release.accession, title: `Earnings release (Form 8-K) ${release.accession}`, publishedAt: filedAt, url: release.url }],
} as BusinessFlowQuarter;

function database(sql: DatabaseSync, filings: NewFiling[]) {
  sql.exec(`
    CREATE TABLE sec_cache(cache_key TEXT PRIMARY KEY, payload TEXT);
    CREATE TABLE filing_read_notes(accession TEXT PRIMARY KEY, cik TEXT, ticker TEXT, form TEXT, version TEXT, status TEXT,
      period_end TEXT, route TEXT, attempts INTEGER, note_json TEXT, labels_json TEXT, quarter_json TEXT, issues_json TEXT,
      rejected_json TEXT, updated_at TEXT);
  `);
  sql.prepare('INSERT INTO sec_cache VALUES (?,?)').run(`sec:discovery:v1:${ticker}`, JSON.stringify({ collected: filings }));
  return {
    prepare(query: string) {
      return { bind: (...args: SQLInputValue[]) => ({
        first: async () => sql.prepare(query).get(...args) ?? null,
        all: async () => ({ results: sql.prepare(query).all(...args) }),
        run: async () => sql.prepare(query).run(...args),
      }) };
    },
  } as unknown as D1Database;
}

for (const form of ['10-Q', '10-K']) {
  test(`Only the unread same-period ${form} can supersede a same-day 8-K`, async t => {
    const sql = new DatabaseSync(':memory:');
    t.after(() => sql.close());
    const official = filing(form, 9), later = filing('8-K', 11, null, '2027-03-15');
    const db = database(sql, [
      later, release, filing('8-K', 1), filing(form, 2, null), filing(form, 3, '2026-08-31'),
      filing(form, 4, periodEnd, '2026-12-13'), filing(form, 5), filing(form, 10), official, official,
    ]);
    sql.prepare('INSERT INTO filing_read_notes (accession, cik, version) VALUES (?,?,?)').run(filing(form, 5).accession, cik, READ_NOTE_VERSION);
    assert.deepEqual(await newFilings(db, ticker, cik, newest), [official, later]);
    const published = { ...newest, sources: [{ ...newest.sources[0]!, id: official.accession, title: `SEC filing ${official.accession}` }] };
    assert.deepEqual(await newFilings(db, ticker, cik, published), [later]);
    const foreign = { ...newest, sources: [{ ...newest.sources[0]!, title: 'Earnings release (Form 6-K)' }] };
    assert.deepEqual(await newFilings(db, ticker, cik, foreign), [later]);
  });
}

const priorFigures = { revenue: 100, cost: 50, gross: 50, operatingExpenses: 25, operating: 25, other: 0, pretax: 25, tax: 10, net: 15 };
const currentFigures = { revenue: 120, cost: 60, gross: 60, operatingExpenses: 20, operating: 40, other: -2, pretax: 38, tax: 8, net: 30 };

function precedingQuarter(): BusinessFlowQuarter {
  const { accession, url } = filing('10-Q', 6, '2026-08-31', '2026-09-11');
  const start = '2026-06-01', end = '2026-08-31';
  const amount = (concept: string, value: number): FlowAmount => ({
    value: String(value), basis: 'reported', definition: concept, comparabilityKey: concept, sourceIds: [accession],
    lineage: [{ accession, url, concept, contextId: 'q1', periodStart: start, periodEnd: end, dimensions: {}, parserVersion: 'test' }],
  });
  return {
    id: end, label: end, incomeModel: 'standard', periodStart: start, periodEnd: end, periodType: '3M', currency: 'USD',
    scale: 1, basisLabel: 'test', reportedAt: '2026-09-11', sources: [{ id: accession, title: 'SEC filing', url }],
    figures: Object.fromEntries(Object.entries(priorFigures).map(([key, value]) => [key, amount(key, value)])),
    segmentsComplete: true, segments: [{ id: 'total', name: 'Total', revenue: amount('revenue', 100), sourceIds: [accession],
      description: '', products: [], customers: null, monetization: null, disclosure: '' }],
  };
}

test('A formal filing is verified against the preceding quarter and must match the announced period', async t => {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  const db = database(sql, []), prior = precedingQuarter();
  const published = [{ ...prior, ...newest, id: periodEnd, periodStart: '2026-09-01' }, prior];
  const read = (id: number, end: string, previousNet: number) => {
    const report = filing('10-Q', id);
    const quote = `Three months ended November ${end.slice(-2)}, 2026`;
    const comparison = { ...priorFigures, net: previousNet };
    const rows = Object.entries(currentFigures).map(([label, value]) => ({ label, path: [],
      cells: [value, comparison[label as keyof typeof comparison]].map(n => ({ text: String(n) })) }));
    const reader = { material: async () => ({
      blocks: [{ kind: 'text', range: {}, text: quote }],
      tables: [{ sourceUrl: report.url, table: { columns: ['Current', 'Previous'], rows } }],
    }) } as unknown as SecReader;
    return readNewFiling(db, reader, async (_stage, _system, payload) => {
      const input = payload as { dateSentences: string[]; publishedQuarter: { end: string } };
      assert.equal(input.publishedQuarter.end, prior.periodEnd);
      assert.deepEqual(input.dateSentences, [quote]);
      return {
        period: { end, quote }, tables: [{ table: 0, current: 0, unit: 'units' }],
        items: [...rows.map(({ label }, i) => ({ slot: `figure:${label}`, table: 0, row: i + 1 })), { slot: 'segment:total', table: 0, row: 1 }],
      };
    }, report, { ticker, cik, published, history: [] }, async () => true);
  };
  const mismatch = await read(7, '2026-11-29', 15);
  assert.equal(mismatch.quarter, null);
  assert.match(mismatch.issues.join(' '), /2026-11-29/);
  const incorrect = await read(8, periodEnd, 24);
  assert.equal(incorrect.quarter, null);
  assert.match(incorrect.issues.join(' '), /published .* net income/);
  const accepted = await read(9, periodEnd, 15);
  assert.equal(accepted.replaces, true);
  assert.equal(accepted.quarter?.periodEnd, periodEnd);
  assert.equal(accepted.quarter?.figures.net?.value, '30');
  assert.equal(accepted.quarter?.sources[0]?.id, filing('10-Q', 9).accession);
});

test("a normal collection rechecks dated quarter and FY columns from the saved positions without a model call", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const db = database(sql, [release]);
  const previous = precedingQuarter();
  const quote = "the fourth quarter and fiscal year ended November 30, 2026";
  const rows = Object.entries(currentFigures).map(([label, v]) => ({ label, path: [],
    cells: [v, priorFigures[label as keyof typeof priorFigures], ...(label === "revenue" ? [80,350,200] : [1,2,3])].map(value => ({ text: String(value) })) }));
  const table = { columns: ["Fiscal Quarter Ended > November 30, 2026","Fiscal Quarter Ended > August 31, 2026",
    "Fiscal Quarter Ended > November 30, 2025","Fiscal Year Ended > November 30, 2026","Fiscal Year Ended > November 30, 2025"], rows };
  const note = { period: { end: periodEnd, quote }, tables: [{table:0,current:0,unit:"units"}],
    items: [...rows.map(({label},i) => ({slot:"figure:"+label,table:0,row:i+1})),{slot:"segment:total",table:0,row:1}] };
  const retry = () => sql.prepare("INSERT OR REPLACE INTO filing_read_notes(accession,form,ticker,cik,version,status,route,rejected_json,issues_json) VALUES (?,?,?,?,?,'unresolved','full',?,?)")
    .run(release.accession, release.form, ticker, cik, READ_NOTE_VERSION, JSON.stringify([{note,route:"full",problems:["unpaired columns"]}]), '["not reconciled"]');
  const dates = ["2026-11-30","2026-08-31","2026-05-31","2026-02-28","2025-11-30","2025-08-31","2025-05-31","2025-02-28","2024-11-30"];
  const history = [120,100,70,60,80,50,40,30].map((value,i) => ({
    periodStart: new Date(Date.parse(dates[i+1]) + 86_400_000).toISOString().slice(0,10),periodEnd:dates[i],currency:"USD",
    revenue:String(value),scale:1,segments:[],source:{accession:release.accession}
  })) as unknown as Parameters<typeof readNewFiling>[4]["history"];
  const reader = { material: async () => ({blocks:[{kind:"paragraph",range:{},text:quote}],tables:[{sourceUrl:release.url,table}]}) } as unknown as SecReader;
  const read = () => readNewFiling(db,reader,async()=>assert.fail("no extra model calls"),release,{cik,ticker,published:[previous],history},async()=>assert.fail("no budget required"));
  retry();
  assert.equal((await newFilings(db,ticker,cik,previous))?.length,1);
  const accepted = await read();
  assert.equal(accepted.route,"rechecked");
  assert.equal(accepted.quarter?.periodEnd,periodEnd);
  assert.equal(accepted.quarter?.figures.revenue?.value,"120");
  assert.deepEqual(await newFilings(db,ticker,cik,previous),[]);
  for (const wrong of ["Fiscal Year Ended > November 30, 2026", "Fiscal Quarter Ended > November 30, 2025"]) {
    retry();
    table.columns[0]=wrong;
    assert.equal((await read()).quarter,null);
    assert.deepEqual(await newFilings(db,ticker,cik,previous),[]);
  }
});

test("the archived tagged 10-Q replaces its release only after issuer, period and totals agree, without a paid read", async t => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const formal = filing("10-Q", 12), db = database(sql, [formal]);
  const tagged = (identifier: string, net: number, start: string, end: string) => {
    const figures = { Revenues:120, CostOfRevenue:60, GrossProfit:60, OperatingExpenses:20, OperatingIncomeLoss:40,
      NonoperatingIncomeExpense:-2, IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest:38,
      IncomeTaxExpenseBenefit:8, NetIncomeLoss:net };
    return `<xbrli:context id="q"><xbrli:entity><xbrli:identifier>${identifier}</xbrli:identifier></xbrli:entity>
      <xbrli:period><xbrli:startDate>${start}</xbrli:startDate><xbrli:endDate>${end}</xbrli:endDate></xbrli:period></xbrli:context>
      <xbrli:unit id="USD"><xbrli:measure>iso4217:USD</xbrli:measure></xbrli:unit>
      ${Object.entries(figures).map(([key,v]) => `<ix:nonFraction name="us-gaap:${key}" contextRef="q" unitRef="USD" decimals="0">${v}</ix:nonFraction>`).join("")}`;
  };
  const base = filing("10-Q", 6, "2026-08-31", "2026-09-11");
  const prior = extractDisclosedQuarters(tagged(cik,30,"2026-06-01","2026-08-31"),
    { ...base, cik, industry:"standard" }).quarters[0]!;
  const published = [{ ...prior, ...newest, id: periodEnd, periodStart: "2026-09-01" }, prior];
  const tryFiling = async (identifier: string, net: number, end = periodEnd) => {
    sql.prepare("INSERT OR REPLACE INTO filing_read_notes(accession,form,ticker,cik,version,status,route,rejected_json,issues_json) VALUES (?,?,?,?,?,'unresolved','full','[]','[]')")
      .run(formal.accession, formal.form, ticker, cik, READ_NOTE_VERSION);
    const html = tagged(identifier, net, "2026-09-01", end);
    let audits = 0;
    const reader = {
      material: async () => ({ ref:{ accession:formal.accession,ticker }, filing:{ reportDate:periodEnd },
        blocks:[],tables:[],documents:[{ url:formal.url,type:"10-Q",bytes:html.length }] }),
      archived: async (url: string) => { assert.equal(url, formal.url); return html; },
      archive: async () => { audits++; },
    } as unknown as SecReader;
    const result = await readNewFiling(db, reader, async () => assert.fail("no model call"), formal, { ticker, cik, published, history:[] },
      async () => assert.fail("no budget required"));
    assert.equal(audits, result.quarter ? 1 : 0);
    assert.deepEqual(await newFilings(db,ticker,cik,published[0]!),[]);
    return result;
  };
  assert.equal((await tryFiling("12",30)).quarter,null);
  assert.equal((await tryFiling(cik,30,"2026-11-29")).quarter,null);
  assert.equal((await tryFiling(cik,31)).quarter,null);
  const verified = await tryFiling(cik,30);
  assert.equal(verified.route,"xbrl");
  assert.equal(verified.replaces,true);
  assert.equal(verified.quarter?.sources[0]?.id,formal.accession);
  assert.equal(verified.quarter?.figures.net?.value,"30");
});
