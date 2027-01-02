import assert from "node:assert/strict";
import test from "node:test";
import { secArchiveDocumentUrl, secArchiveRoot } from "../../sec-archive/sec-sources.ts";
import { initialQuarters } from "./derived.ts";
import { readStatementTableFacts } from "./statement-table.ts";
import { checkCompleteQuarter } from "../runtime/completeness.ts";

const source = (filedAt: string, accession: string) => ({
  cik: "0000000011", accession, filedAt, industry: "standard" as const,
  url: secArchiveDocumentUrl(secArchiveRoot(11, accession), "report.htm"),
});
const title = "<h2>Consolidated Statements of Operations</h2><p>($ in millions)</p>";
const rows = [
  ["Revenue", "Revenues", 100],
  ["Cost of revenue", "CostOfRevenue", 60],
  ["Gross profit", "GrossProfit", 40],
  ["Total operating expenses", "OperatingExpenses", 20],
  ["Operating income", "OperatingIncomeLoss", 20],
  ["Income before income taxes", "IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest", 18],
  ["Income tax expense", "IncomeTaxExpenseBenefit", 3],
  ["Net income", "NetIncomeLoss", 15],
] as const;
const prospectus = {
  source: source("2026-04-13", "0000000011-26-000001"),
  html: title + '<table><tr><td/><th>Year Ended December 31,</th></tr><tr><td/><th>2025</th></tr>'
    + rows.map(([label,,amount]) => '<tr><td>' + label + ' ........</td><td>' + (amount * 4) + '</td></tr>').join("") + "</table>",
};
const comparison = {
  source: source("2026-10-15", "0000000011-26-000003"),
  html: '<context id="prior"><identifier>11</identifier><startDate>2025-01-01</startDate><endDate>2025-09-30</endDate></context>'
    + '<unit id="dollars"><measure>iso4217:USD</measure></unit>'
    + title + '<table><tr><td colspan="2"/><th>Three Months Ended September 30,</th><td/><th colspan="3">Nine Months Ended September 30,</th></tr>'
    + '<tr><td colspan="2"/><td>2026</td><td/><td>2026</td><td/><td>2025</td></tr>'
    + rows.map(([label, tag, n]) => '<tr><td colspan="2">' + label + '</td><td>' + n * 2 + '</td><td/><td>' + n * 6
      + '</td><td/><td><ix:nonFraction unitRef="dollars" contextRef="prior" name="us-gaap:' + tag + '" scale="6" decimals="-6">'
      + (n * 3) + '</ix:nonFraction></td></tr>').join("") + "</table>",
};

test("a final prospectus and tagged comparative nine months supply a traceable fourth quarter", () => {
  const facts = readStatementTableFacts(comparison.html, comparison.source);
  assert.deepEqual(facts.filter(f => f.tag === "table:Revenues").map(f => [f.start, f.end, f.value]), [
    ["2026-07-01", "2026-09-30", 200e6], ["2026-01-01", "2026-09-30", 600e6], ["2025-01-01", "2025-09-30", 300e6],
  ]);
  const [quarter] = initialQuarters(comparison, prospectus, "2026-09-30");
  assert.ok(quarter && checkCompleteQuarter(quarter).complete);
  assert.equal(quarter.periodStart, "2025-10-01");
  assert.equal(quarter.periodEnd, "2025-12-31");
  assert.equal(quarter.reportedAt, comparison.source.filedAt);
  assert.equal(quarter.figures.revenue?.value, "100000000");
  assert.equal(quarter.figures.net?.value, "15000000");
  assert.equal(quarter.figures.revenue?.basis, "derived");
  assert.deepEqual(quarter.figures.revenue?.sourceIds, [prospectus.source.accession, comparison.source.accession]);
});

test("a mismatched issuer, period, scale or reclassification cannot fill the gap", () => {
  const mismatch = { ...prospectus, source: { ...prospectus.source, cik: "0000000022" } };
  assert.deepEqual(initialQuarters(comparison, mismatch, "2026-09-30"), []);
  for (const html of [
    comparison.html.replace("2025-09-30", "2025-09-29"),
    comparison.html.replace('scale="6"', 'scale="3"'),
    comparison.html.replace("Nine Months", "Six Months"),
    comparison.html + "<p>Prior period amounts have been restated.</p>",
  ]) assert.deepEqual(initialQuarters({ ...comparison, html }, prospectus, "2026-09-30"), []);
});

test("initial half-year less the same filing's second quarter supplies Q1, without annualizing", () => {
  const interim = {
    source: source("2026-07-22", "0000000011-26-000002"),
    html: title + '<table><tr><td/><th>Three Months Ended June 30, 2026</th><th>Six Months Ended June 30, 2026</th></tr>'
      + rows.map(([label,,n]) => "<tr><td>" + label + "</td><td>" + n * 2 + "</td><td>" + n * 3 + "</td></tr>").join("") + "</table>",
  };
  const [q1] = initialQuarters(interim, prospectus, "2026-06-30");
  assert.ok(q1 && checkCompleteQuarter(q1).complete);
  assert.equal(q1.periodEnd, "2026-03-31");
  assert.equal(q1.figures.revenue?.value, "100000000");
  assert.equal(q1.figures.net?.value, "15000000");
});

test("a comparative half-year yields its own Q1 only when its Q2 also reconciles", () => {
  const make = (priorQuarter: boolean) => ({
    source: source("2026-07-22", "0000000011-26-000002"),
    html: title + '<table><tr><td/><th colspan="2">Three Months Ended June 30,</th><th colspan="2">Six Months Ended June 30,</th></tr>'
      + '<tr><td/><th>2026</th><th>2025</th><th>2026</th><th>2025</th></tr>'
      + rows.map(([label,,n]) => '<tr><td>' + label + '</td><td>' + n * 3 + '</td><td>' + (priorQuarter ? n : '')
        + '</td><td>' + n * 5 + '</td><td>' + n * 2 + '</td></tr>').join("") + "</table>",
  });
  const quarters = (prior: boolean) => initialQuarters(make(prior), prospectus, "2026-06-30");
  assert.deepEqual(quarters(true).map(q => [q.periodEnd, q.figures.revenue?.value, q.figures.net?.value]), [
    ["2026-03-31", "200000000", "30000000"],
    ["2025-03-31", "100000000", "15000000"],
  ]);
  assert.deepEqual(quarters(false).map(q => q.periodEnd), ["2026-03-31"]);
});

test("statement periods and signed amounts follow physical header rowspans", () => {
  for (const span of ["0", "2"]) {
    const html = title + '<table><thead><tr><th rowspan="' + span + '">Item</th><th colspan="2">Three Months Ended September 30,</th></tr><tr><th>2026</th><th>2025</th></tr></thead><tbody><tr><td>Revenue</td><td>120</td><td>90</td></tr><tr><td>Net income</td><td>(12)</td><td>9</td></tr></tbody></table>';
    const facts = readStatementTableFacts(html, comparison.source).filter(f => ["table:Revenues", "table:NetIncomeLoss"].includes(f.tag));
    assert.deepEqual(facts.map(f => [f.tag, f.end, f.value]), [
      ["table:Revenues", "2026-09-30", 120e6], ["table:Revenues", "2025-09-30", 90e6],
      ["table:NetIncomeLoss", "2026-09-30", -12e6], ["table:NetIncomeLoss", "2025-09-30", 9e6],
    ]);
  }
});
