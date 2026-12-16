import assert from "node:assert/strict";
import test from "node:test";
import { reportedCashColumns, quarterlyCapital } from "./quarterly-statements.ts";
import { quarterCashFlow } from "../runtime/capital-structure.ts";
import type { FinancialStatements } from "../runtime/financial-statements.ts";
import type { CapitalSource, PublicCapitalStructure } from "../capital-structure-contract.ts";

const end = "2026-09-30";
const source: CapitalSource = { form: "10-Q", accession: "quarter", url: "https://www.sec.gov/q.htm", filedAt: "2026-10-15" };
function statement(columns: [string, number][], date = end): FinancialStatements {
  const rows = ["Operating", "Investing", "Financing"].map((name,i) => ({
    cells: [{ text: "Net cash from " + name + " activities", facts: [], column: 0, colSpan: 1 },
    ...columns.map(([start, amount], j) => {
      const value = String(i === 0 ? amount : -i);
      return { column: j + 1, colSpan: 1, text: value, facts: [{
        value, status: "parsed", concept: "us-gaap:NetCashProvidedByUsedIn" + name + "Activities",
        period: { kind: "duration", start, end: date }, unit: "iso4217:USD", dimensions: [],
      }] };
    })],
  }));
  return { tables: [{ section: "Consolidated Statements of Cash Flows", rows }] } as unknown as FinancialStatements;
}

test("cash recovery reads the three month and fiscal YTD columns separately from a rolling year", () => {
  const table = statement([["2025-10-01", 186], ["2026-01-01", 112], ["2026-07-01", 42]]);
  const { direct, ytd } = reportedCashColumns(table, source, end);
  assert.equal(direct?.operating.total, "42");
  assert.equal(direct?.investing.total, "-1");
  assert.equal(ytd?.operating.total, "112");
  assert.deepEqual(reportedCashColumns(table, source, "2025-09-30"), { direct: null, ytd: null });
  assert.deepEqual(reportedCashColumns(statement([["2025-10-01", 186]]), source, end), { direct: null, ytd: null });
});

test("derives Q4 only from comparable periods with both source references", () => {
  const ytd = reportedCashColumns(statement([["2026-01-01",112]]), source, end).ytd!;
  const annual = reportedCashColumns(statement([["2026-01-01",166]],"2026-12-31"), { ...source, accession: "annual", form: "10-K" }, "2026-12-31").ytd!;
  const fourth = quarterCashFlow(annual, ytd)!;
  assert.equal(fourth.operating.total, "54");
  assert.equal(fourth.periodStart, "2026-10-01");
  assert.equal(fourth.basis, "derived");
  assert.deepEqual(fourth.sources.map(s => s.accession), ["annual", "quarter"]);
  assert.equal(quarterCashFlow(annual, null), null);
  assert.equal(quarterCashFlow(annual, { ...ytd, currency: "EUR" }), null);
  assert.equal(quarterCashFlow(annual, { ...ytd, periodStart: "2026-01-04" }), null);
  assert.equal(quarterCashFlow(annual, { ...ytd, periodEnd: "2026-06-30" }), null);
});

test("rejects a different ticker even when no repair is needed", async () => {
  const capital = { ticker: "OTHER", quarters: [] } as unknown as PublicCapitalStructure;
  assert.equal(await quarterlyCapital({} as never, "TEST", capital), null);
});
