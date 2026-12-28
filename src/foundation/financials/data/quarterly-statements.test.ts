import assert from "node:assert/strict";
import test from "node:test";
import { comparableCashLines, currentQuarterCash, initialCapital, reportedCashColumns, quarterlyCapital } from "./quarterly-statements.ts";
import { extractBalanceSheet, extractCashFlow, quarterCashFlow } from "../runtime/capital-structure.ts";
import { balanceSheetFinancingFacts, operatingExpenseNetDebt } from "../runtime/lease-basis.ts";
import { STATEMENTS_VERSION, type FinancialStatements } from "../runtime/financial-statements.ts";
import { secArchiveDocumentUrl, secArchiveRoot } from "../../sec-archive/sec-sources.ts";
import type { StoredAudit, DisclosureArchiveEnv } from "./disclosure-audit.ts";
import { capitalLineRows, type PublicBusinessFlow } from "../business-flow-contract.ts";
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

test("same printed layout with one extension tag recovers the quarter, never a changed or unbalanced section", () => {
  const prior = reportedCashColumns(statement([["2026-01-01",112]]), source, end).ytd!;
  const year = reportedCashColumns(statement([["2026-01-01",166]],"2026-12-31"), { ...source, accession: "annual", form: "10-K" }, "2026-12-31").ytd!;
  const spend = { id:"Equipment", concept:"us-gaap:Equipment", group:"capex" as const, label:"Purchases of equipment", value:"-90" };
  const deal = { id:"Acquisitions", concept:"us-gaap:Acquisitions", group:"acquisitions" as const, label:"Acquisitions net of cash", value:"-2" };
  const custom = { ...deal, id:"AcquisitionsAndOther", concept:"issuer:AcquisitionsAndOther", value:"-4" };
  prior.investing = { total:"-92", lines:[spend, deal] };
  year.investing = { total:"-134", lines:[{ ...spend, value:"-130" }, custom] };
  const section = () => currentQuarterCash(year,prior)!.investing;
  assert.equal(section().total, "-42");
  assert.deepEqual(section().lines?.map(x => [x.id,x.value]), [["Equipment","-40"],["Acquisitions","-2"]]);
  assert.equal(section().lines?.[1]?.concept, custom.concept);
  assert.equal(year.investing.lines![1]!.id, custom.id);
  assert.equal(quarterCashFlow(year,prior)!.investing.lines, null);
  for (const variation of [{ label:"Asset purchases" }, { group:"other" as const }, { value:"-3" }, { concept:"us-gaap:Different" }]) {
    year.investing.lines![1] = { ...custom, ...variation };
    assert.equal(section().lines, null);
  }
  year.investing.lines = [{ ...spend, value:"-130", label:deal.label },custom];
  prior.investing.lines = [{ ...spend, label:deal.label },deal];
  assert.equal(section().lines, null);
});

function printedTable(section: string, caption: string, data: string[][]) {
  return { section, precedingText: caption,
    rows: data.map(row => ({ cells: row.map((text, column) => ({ text, column, colSpan: 1, facts: [] })) })) };
}
const column = { end: "2026-03-31", currency: "USD" };
const prospectus = () => {
  const header = [["", "Three Months Ended March 31,", "Three Months Ended March 31,"], ["", "2026", "2025"]];
  return { status: "extracted", tables: [
    printedTable("Annual", "Consolidated statements of cash flows (in millions)", [
      ["", "Year Ended December 31, 2025"], ["Net income", "$100"],
    ]),
    printedTable("Interim", "Consolidated statements of cash flows (in millions)", [
      ...header, ["Operations"], ["Net income .......", "$15", "$10"], ["Net cash from operating activities ...", "$15", "$10"],
      ["Financing"], ["Proceeds from debt", "$6", "$8"], ["Net cash provided by financing activities", "$6", "$8"],
    ]),
    printedTable("Interim", "Table of Contents", [
      ...header, ["Investing"], ["Purchases of equipment", "$(9)", "$(4)"], ["Net cash used in investing activities", "$(9)", "$(4)"],
      ["Net change in cash", "$12", "$14"],
    ]),
    printedTable("Balance", "Consolidated balance sheets (in millions)", [
      ["", "March 31, 2026"], ["Cash .......", "$60"], ["Total assets ......", "$60"],
      ["Borrowings .......", "$25"], ["Total liabilities .....", "$25"],
      ["Common stock", "$35"], ["Total liabilities and shareholders’ equity ........", "$60"],
    ]),
  ] } as unknown as FinancialStatements;
};

test("targeted statement columns require units, dates and reconciliation across page breaks and reordered sections", () => {
  const statements = prospectus();
  const cash = extractCashFlow(statements, source, [], 3, column)!;
  assert.equal(cash.periodStart, "2026-01-01");
  assert.equal(cash.netChange, "12000000");
  assert.equal(cash.operating.lines?.[0]?.value, "15000000");
  assert.equal(cash.financing.lines?.[0]?.value, "6000000");
  assert.equal(cash.investing.lines?.[0]?.value, "-9000000");
  const prior = { ...column, end: "2025-03-31" };
  assert.equal(extractCashFlow(statements, source, [], 3, prior)?.netChange, "14000000");
  assert.equal(extractBalanceSheet(statements, source, [], column)?.totals.assets, "60000000");
  assert.equal(extractBalanceSheet(statements, source, [], prior), null);
  assert.equal(extractCashFlow(statements, source, [], 3, { ...column, currency: "EUR" }), null);
  statements.tables[2]!.rows[5]!.cells[1]!.text = "$8";
  assert.equal(extractCashFlow(statements, source, [], 3, column), null);
  statements.tables[1]!.precedingText = "Consolidated statements of cash flows";
  assert.equal(extractCashFlow(statements, source, [], 3, prior), null);
});

test("a new issuer's first cash flow must reconcile to the corresponding income statement", async () => {
  const ticker = "TEST", accessionNumber = "0000000011-26-000017", documentId = "a".repeat(64);
  const documentUrl = secArchiveDocumentUrl(secArchiveRoot(11, accessionNumber), "listing.htm");
  const src = { ticker, accessionNumber, documentUrl, form: "424B4", filedAt: "2026-04-16", reportDate: "" };
  const audit = { ticker, source: src, documentId, statementsKey: "statements", statements: { version: STATEMENTS_VERSION } } as StoredAudit;
  const env = {
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({ payload: JSON.stringify(audit) }) }) }) },
    SEC_FILINGS: { get: async () => ({ text: async () => JSON.stringify({ ...prospectus(), source: src }) }) },
  } as unknown as DisclosureArchiveEnv;
  const flow = (net: string) => ({ ticker, quarters: [{
    periodStart: "2026-01-01", periodEnd: column.end, currency: column.currency, scale: 1e6,
    sources: [{ url: documentUrl }], figures: { net: { value: net } },
  }] }) as PublicBusinessFlow;
  const captured = await initialCapital(env, flow("15"), [audit], null);
  assert.equal(captured?.quarters[0]?.cashFlow?.operating.total, "15000000");
  assert.equal(captured?.quarters[0]?.cashFlow?.sources[0]?.accession, accessionNumber);
  assert.equal((await initialCapital(env, flow("14"), [audit], null))?.quarters[0]?.cashFlow, null);
  assert.equal(await initialCapital(env, flow("15"), [{ ...audit, ticker: "OTHER" }], null), null);
});

test("incomparable line items stay in an explicit residual and cannot be attributed to capex", () => {
  const line = (id: string, value: string) => ({ id, value, label: id, concept: "us-gaap:" + id, group: "capex" as const });
  const current = { total: "-43", lines: [line("same", "-36"), line("new", "-7")] };
  const prior = { total: "-22", lines: [line("same", "-20"), line("old", "-2")] };
  const result = { total: "-21", lines: null };
  const rows = comparableCashLines(result, current, prior);
  assert.deepEqual(rows.lines?.map(l => [l.group, l.value]), [["capex", "-16"], ["other", "-5"]]);
  assert.match(rows.lines![1]!.label, /推导/);
  assert.equal(comparableCashLines(result, { ...current, total: "-45" }, prior).lines, null);
  assert.equal(comparableCashLines(result, current, { ...prior, lines: [line("old", "-22")] }).lines, null);
});

test("a shared snapshot recovers the single quarter without using a trailing year as year-to-date", async () => {
  const ticker = "TEST", accession = "0000000011-26-000028", documentId = "b".repeat(64);
  const url = secArchiveDocumentUrl(secArchiveRoot(11, accession), "interim.htm");
  const origin = { ...source, url, accession };
  const src = { ticker, accessionNumber: accession, documentUrl: url, form: source.form, filedAt: source.filedAt, reportDate: end };
  const audit = { ticker, source: src, documentId, statementsKey: "quarter", statements: { version: STATEMENTS_VERSION } } as StoredAudit;
  const doc = { ...statement([["2025-10-01", 186], ["2026-01-01", 112], ["2026-07-01", 42]]), source: src, status: "extracted" };
  const env = {
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({ payload: JSON.stringify(audit) }) }) }) },
    SEC_FILINGS: { get: async () => ({ text: async () => JSON.stringify(doc) }) },
  } as unknown as DisclosureArchiveEnv;
  const rolling = extractCashFlow(doc as FinancialStatements, origin)!;
  assert.equal(rolling.periodStart, "2025-10-01");
  const capital: PublicCapitalStructure = { ticker, schemaVersion: "capital-structure.v1",
    quarters: [{ periodEnd: end, yearToDate: rolling, cashFlow: null, balanceSheet: null }] };
  const q = (await quarterlyCapital(env, ticker, capital, [audit]))!.quarters[0]!;
  assert.equal(q.cashFlow?.operating.total, "42");
  assert.equal(q.yearToDate?.operating.total, "112");
  assert.equal(capital.quarters[0]?.cashFlow, null);
  assert.equal((await quarterlyCapital(env, ticker, capital, [{ ...audit, ticker: "OTHER" }]))?.quarters[0]?.cashFlow, null);
});

test("equity proceeds and repurchases retain their category in untagged financing statements", () => {
  for (const [label, group] of [
    ["Proceeds from IPO, net of issuance costs", "equityIssued"],
    ["Proceeds from employee equity award plans", "equityIssued"],
    ["Proceeds from issuance of capital stock", "equityIssued"],
    ["Payments for repurchase of common and convertible preferred stock", "buybacks"],
    ["Payment of IPO expenses", "other"],
    ["Proceeds from debt", "debtIssued"],
  ] as const) {
    const statements = prospectus();
    statements.tables[1]!.rows[6]!.cells[0]!.text = label;
    assert.equal(extractCashFlow(statements, source, [], 3, column)?.financing.lines?.[0]?.group, group, label);
  }
});

test("an untagged prior can isolate new cash flows only after all earlier lines are accounted for", () => {
  const line = (label: string, value: string, tagged = true) => ({
    id: tagged ? label : label.toLowerCase(), label, value, group: "equityIssued" as const, concept: tagged ? "us-gaap:" + label : "",
  });
  const current = { total: "97", lines: [line("Employee awards", "7"), line("New offering", "90")] };
  const prior = { total: "4", lines: [line("Employee awards", "4", false)] };
  const result = { total: "93", lines: null };
  assert.deepEqual(comparableCashLines(result, current, prior).lines?.map(l => [l.label, l.value]),
    [["Employee awards", "3"], ["New offering", "90"]]);
  const reclassified = { total: "4", lines: [line("Employee awards", "3", false), line("Other", "1", false)] };
  assert.deepEqual(comparableCashLines(result, current, reclassified).lines?.map(l => [l.id, l.value]),
    [["Employee awards", "4"], ["unmatched-net", "89"]]);
  const ambiguous = { total: "4", lines: [line("Employee awards", "1", false), line("Employee awards", "3", false)] };
  assert.equal(comparableCashLines(result, current, ambiguous).lines, null);
  assert.equal(comparableCashLines(result, current, { ...prior, total: "6" }).lines, null);
});

test("display aligns identical headings across tags without merging simultaneous or differently classified lines", () => {
  const periods = ["2026-03-31", "2025-12-31"].map(periodEnd => ({
    periodEnd, balanceSheet: null, cashFlow: null, yearToDate: null,
  }));
  const printed = { id: "cash", label: "Cash", group: "cash", concept: "", value: "9" };
  const tagged = { ...printed, id: "CashValue", label: "CASH ", concept: "us-gaap:CashValue", value: "15" };
  const rows = capitalLineRows(periods, q => q === periods[0] ? [tagged] : [printed]);
  assert.equal(rows.length, 1);
  assert.deepEqual([...rows[0]!.values], [["2026-03-31", 15], ["2025-12-31", 9]]);
  assert.equal(capitalLineRows(periods, () => [printed, tagged]).length, 2);
  assert.equal(capitalLineRows(periods, q => q === periods[0] ? [tagged] : [{ ...printed, group: "other" }]).length, 2);
});

test("a profitable quarter inside a cumulative loss uses a neutral label and keeps the original", () => {
  const current = { id: "NetIncomeLoss", label: "Net loss", group: "netIncome", concept: "us-gaap:NetIncomeLoss", value: "-20" };
  const earlier = { ...current, id: "net-income-loss", label: "Net income (loss)", concept: "", value: "-65" };
  const section = (line: typeof current) => ({ lines: [line], total: line.value });
  const derive = (prior: typeof current) => comparableCashLines({ total: "45", lines: null }, section(current), section(prior));
  const quarter = derive(earlier);
  assert.equal(quarter.lines?.[0]?.value, "45");
  assert.equal(quarter.lines?.[0]?.label, "Net loss");
  assert.equal(derive({ ...earlier, label: "Net income attributable to owners" }).lines, null);
  assert.equal(derive({ ...earlier, label: "Net income from continuing operations" }).lines, null);
  const periods = ["2026-06-30", "2026-03-31"].map(periodEnd => ({
    periodEnd, balanceSheet: null, cashFlow: null, yearToDate: null,
  }));
  const rows = capitalLineRows(periods, q => q === periods[0] ? quarter.lines : [earlier]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.label, "Net income (loss)");
  assert.deepEqual([...rows[0]!.values.values()], [45, -65]);
});

test("comparative headings leave changing footnote amounts in the source and keep share classes separate", () => {
  const periods = ["2026-06-30", "2026-03-31"].map(periodEnd => ({
    periodEnd, balanceSheet: null, cashFlow: null, yearToDate: null,
  }));
  const line = (id: string, label: string) => ({ id, label, group: id.toLowerCase().includes("receivable") ? "receivables" : "paidIn", value: "12", concept: "" });
  const a = line("CommonStock", "Class A common stock, par value $0.01");
  const b = line("CommonStock~2", "Class B common stock, par value $0.01");
  const first = line("Receivables", "Accounts receivable, net of allowance for credit losses of $20 and $23");
  const prior = line("accounts-receivable", "Accounts receivable, net of allowance for credit losses of $13 and $22");
  const rows = capitalLineRows(periods, q => q === periods[0] ? [a, b, first] : [a, b, prior]);
  assert.deepEqual(rows.map(row => row.label), ["Class A common stock", "Class B common stock", "Accounts receivable, net"]);
  assert.equal(rows[2]!.line.label, first.label);
  assert.equal(rows[2]!.values.size, 2);
});

test("cash includes short term instruments, never equity, non-marketable or restricted balances", () => {
  for (const [label, expected] of [
    ["Cash and cash equivalents", "cash"], ["Unrestricted cash", "cash"], ["Short-term investments", "cash"],
    ["Marketable debt securities", "cash"], ["Marketable securities", "cash"],
    ["Marketable equity securities", "investments"], ["Non-marketable securities", "investments"],
    ["Nonmarketable securities", "investments"], ["Non marketable investments", "investments"],
    ["Marketable securities, non-current", "investments"], ["Long-term investments", "investments"],
    ["MarketableSecuritiesNoncurrent", "investments"], ["RestrictedCashCurrent", "other"],
    ["Restricted cash", "other"], ["Cash and restricted cash", "other"],
    ["Finance lease right-of-use assets", "productive"], ["Operating lease right-of-use assets", "leaseAssets"],
  ] as const) {
    const doc = prospectus();
    doc.tables[3]!.rows[1]!.cells[0]!.text = label;
    const sheet = extractBalanceSheet(doc, source, [], column)!;
    assert.equal(sheet.assets[0]!.group, expected, label);
    assert.equal(sheet.totals.assets, "60000000");
    if (expected !== "cash") assert.equal(operatingExpenseNetDebt(balanceSheetFinancingFacts(sheet)), null);
  }
});

test("net debt only nets available funds once, leaving separate investments for independent valuation", () => {
  const sheet = extractBalanceSheet(prospectus(), source, [], column)!;
  sheet.assets = [
    { ...sheet.assets[0]!, group: "cash", value: "10000000" },
    { ...sheet.assets[0]!, label: "Non-marketable securities", group: "investments", value: "50000000" },
  ];
  const facts = balanceSheetFinancingFacts(sheet);
  assert.equal(facts.find(f => f.id === "investments")?.value, 50000000);
  assert.equal(operatingExpenseNetDebt(facts), 15000000);
});
