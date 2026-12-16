import assert from "node:assert/strict";
import test from "node:test";
import { extractReleaseFacts } from "./release-facts.ts";

// Reduced from a quarterly EX-99.1. The fiscal year changes in June, and the dollar sign and
// closing parenthesis occupy separate cells. The first year and the TOTAL columns are decoys.
const periodEnd = "2026-11-30";
const prior = { periodStart: "2026-06-01", periodEnd: "2026-08-31", currency: "USD", operating_cash_flow: 23103e6, capex: 28499e6 };
const income = `
<h2>Q2 Fiscal 2027 Financial Results</h2>
<p>Condensed consolidated statements of operations ($ in millions, except per share data)</p>
<table>
<tr><th></th><th colspan="3">Three Months Ended November 30,</th></tr>
<tr><th></th><th>2026</th><th>% of revenues</th><th>2025</th></tr>
<tr><td>Total revenues</td><td>22,089</td><td>100%</td><td>16,058</td></tr>
<tr><td>Operating income</td><td>7,430</td><td>34%</td><td>4,731</td></tr>
<tr><td>Net income</td><td>4,958</td><td>22%</td><td>6,135</td></tr>
<tr><td>Net income available to common shareholders</td><td>4,877</td></tr>
<tr><td>Earnings per share:</td></tr>
<tr><td>Diluted</td><td>$1.58</td></tr>
<tr><td>Weighted average common shares outstanding:</td></tr>
<tr><td>Basic</td><td>3,072</td></tr>
<tr><td>Diluted</td><td>3,092</td></tr>
</table>`;
const cashFlow = `
<h2>Q2 Fiscal 2027</h2><p>Consolidated Statements of Cash Flows ($ in millions)</p>
<table>
<tr><td></td><td colspan="4">Six Months Ended November 30,</td></tr>
<tr><td></td><td colspan="2">2026</td><td colspan="2">2025</td></tr>
<tr><td>Net cash provided by operating activities</td><td></td><td>29,510</td><td></td><td>10,206</td></tr>
<tr><td>Capital expenditures</td><td>$</td><td>(59,324</td><td>)</td></tr>
<tr><td>Cash, cash equivalents and restricted cash at end of period</td><td>$</td><td>36,456</td></tr>
</table>`;
const quarterly = `
<h2>Q2 Fiscal 2027</h2><p>Free cash flow (1) ($ in millions)</p>
<table>
<tr><th></th><th>Fiscal 2026</th><th colspan="4">Fiscal 2027</th></tr>
<tr><th></th><th>Q2</th><th>Q1</th><th colspan="2">Q2</th><th>Total</th></tr>
<tr><td>GAAP operating cash flow</td><td>2,066</td><td>23,103</td><td>$</td><td>6,407</td><td>29,510</td></tr>
<tr><td>Capital expenditures</td><td>(12,033)</td><td>(28,499)</td><td></td><td>(30,825)</td><td>(59,324)</td></tr>
<tr><td>Free cash flow</td><td>(9,967)</td><td>(5,396)</td><td>$</td><td>(24,418)</td><td>(29,814)</td></tr>
</table>`;
const balance = `
<p>Condensed Consolidated Balance Sheets ($ in millions)</p>
<table>
<tr><td></td><td>November 30, 2026</td><td>May 31, 2026</td></tr>
<tr><td>Current assets:</td></tr>
<tr><td>Cash and cash equivalents</td><td>33,884</td><td>31,289</td></tr>
<tr><td>Marketable securities</td><td>854</td><td>605</td></tr>
<tr><td>Total current assets</td><td>56,852</td><td>46,567</td></tr>
<tr><td>Non-current assets:</td></tr>
<tr><td>Marketable securities</td><td>11</td><td>22</td></tr>
<tr><td>Total assets</td><td>339,586</td><td>261,759</td></tr>
<tr><td>Notes payable and other borrowings, current</td><td>9,924</td><td>7,199</td></tr>
<tr><td>Total current liabilities</td><td>58,902</td><td>41,764</td></tr>
<tr><td>Notes payable and other borrowings, non-current</td><td>124,927</td><td>122,342</td></tr>
<tr><td>Total non-current liabilities</td><td>198,971</td><td>176,939</td></tr>
<tr><td>Stockholders&rsquo; equity</td><td>81,713</td><td>43,056</td></tr>
<tr><td>Total liabilities and stockholders’ equity</td><td>339,586</td><td>261,759</td></tr>
</table>`;

test("a dated release anchors the exact fiscal quarter, independently checked against its first half", () => {
  const outlay = quarterly.replace("Free cash flow", "Net cash outlay for capital expenditures").replace("30,825", "25,493");
  const html = income + balance + cashFlow + quarterly + outlay;
  const facts = extractReleaseFacts(html, periodEnd, prior);
  assert.deepEqual(Object.fromEntries(Object.entries(facts).map(([key, f]) => [key, f.value / 1e6])), {
    revenue: 22089, operating_income: 7430, net_income: 4958, diluted_shares: 3092,
    cash: 33884, investments: 854, current_assets: 56852, total_assets: 339586, equity: 81713,
    short_term_debt: 9924, long_term_debt: 124927, debt: 134851, current_liabilities: 58902, total_liabilities: 257873,
    operating_cash_flow: 6407, capex: 30825, free_cash_flow: -24418,
  });
  assert.equal(facts.diluted_shares?.unit, "shares");
  assert.equal(facts.capex?.derivationFormula, undefined);
  assert.equal(facts.capex?.table, 3);
  assert.equal(facts.capex?.column, 4);
  assert.equal(html.slice(facts.capex!.start, facts.capex!.end), "<td>(30,825)</td>");
  const second = facts.debt!.additionalSource!;
  assert.equal(html.slice(second.start, second.end), "<td>124,927</td>");
  assert.equal(extractReleaseFacts(income + quarterly, periodEnd).capex?.value, 30825e6);
});

test("six-month cash flows require a contiguous first quarter in the same currency", () => {
  const values = extractReleaseFacts(cashFlow, periodEnd, prior);
  assert.equal(values.operating_cash_flow?.value, 6407e6);
  assert.equal(values.capex?.value, 30825e6);
  assert.match(values.capex!.derivationFormula!, /59324000000.*2026-08-31.*28499000000/);
  assert.equal(values.cash, undefined);
  for (const invalid of [undefined, { ...prior, periodEnd: "2026-08-30" }, { ...prior, periodStart: "2025-06-01" }, { ...prior, currency: "EUR" }]) {
    assert.deepEqual(extractReleaseFacts(cashFlow, periodEnd, invalid), {});
  }
  assert.deepEqual(extractReleaseFacts(cashFlow.replace("Six", "Nine"), periodEnd, prior), {});
});

test("independent amounts must agree before a metric is returned", () => {
  const facts = extractReleaseFacts(cashFlow + quarterly, periodEnd, { ...prior, capex: 1 });
  assert.equal(facts.capex, undefined);
  assert.equal(facts.free_cash_flow, undefined);
  assert.equal(facts.operating_cash_flow?.value, 6407e6);
  const changed = extractReleaseFacts(balance + balance.replace("9,924", "9,942"), periodEnd);
  assert.equal(changed.short_term_debt, undefined);
  assert.equal(changed.debt, undefined);
  assert.equal(changed.cash?.value, 33884e6);
});

test("quarter labels alone, percentages and non-GAAP reconciliations cannot supply a fact", () => {
  assert.deepEqual(extractReleaseFacts(quarterly, periodEnd), {});
  assert.deepEqual(extractReleaseFacts(income + quarterly, "2026-12-14"), {});
  assert.deepEqual(extractReleaseFacts(income.replace("Condensed", "Non-GAAP condensed"), periodEnd), {});
  assert.deepEqual(extractReleaseFacts(income.replace("Three", "Six"), periodEnd), {});
  assert.equal(extractReleaseFacts(income.replace("22,089", "38%"), periodEnd).revenue, undefined);
  assert.equal(extractReleaseFacts(income.replace("3,092", "—"), periodEnd).diluted_shares, undefined);
  assert.equal(extractReleaseFacts(income.replace("per share", "shares and per share"), periodEnd).diluted_shares, undefined);
});

test("units are bound to the statement and dashes do not become zero", () => {
  for (const unit of ["CAD in millions", "HK$ in millions", "in millions", "", "€ in millions"]) {
    assert.deepEqual(extractReleaseFacts(balance.replace("$ in millions", unit), periodEnd), {});
  }
  const fact = extractReleaseFacts(income + balance.replace("$ in millions", "USD in thousands").replace("9,924", "—"), periodEnd);
  assert.equal(fact.cash?.value, 33884e3);
  assert.equal(fact.short_term_debt, undefined);
  assert.equal(fact.debt, undefined);
});

test("a separate borrowing line prevents a partial sum from being labelled total debt", () => {
  const otherDebt = balance.replace("</table>", "<tr><td>Current maturities of long-term debt</td><td>414</td></tr></table>");
  const facts = extractReleaseFacts(otherDebt, periodEnd);
  assert.equal(facts.short_term_debt?.value, 9924e6);
  assert.equal(facts.long_term_debt?.value, 124927e6);
  assert.equal(facts.debt, undefined);
});

test("period and unit ambiguity leaves the affected fields empty", () => {
  const trailing = quarterly.replace('colspan="2">Q2', 'colspan="2">Q2 TTM');
  assert.equal(extractReleaseFacts(income + trailing, periodEnd).operating_cash_flow, undefined);
  assert.deepEqual(extractReleaseFacts(cashFlow.replace("Six Months", "Three and Six Months"), periodEnd, prior), {});
  assert.equal(extractReleaseFacts(income.replace("3,092", "$1.58"), periodEnd).diluted_shares, undefined);
  const mismatched = income.replace("Fiscal 2027", "Fiscal 2026") + quarterly;
  assert.equal(extractReleaseFacts(mismatched, periodEnd).capex, undefined);
  const hidden = '<div style="display:none">' + income + "</div>";
  assert.deepEqual(extractReleaseFacts(hidden, periodEnd), {});
});

test("a verified issuer currency and a dollar cell can identify a unit-only heading, with no assumption about a debt dash", () => {
  const text = `<h2>Consolidated Balance Sheets (in millions)</h2>
    <table><tr><th></th><th>November 30, 2026</th></tr>
    <tr><td>Current liabilities:</td></tr>
    <tr><td>Accounts payable</td><td>$60</td></tr>
    <tr><td>Short-term debt</td><td>—</td></tr>
    <tr><td>Other current liabilities</td><td>35</td></tr>
    <tr><td>Total current liabilities</td><td>95</td></tr>
    <tr><td>Long-term debt</td><td>140</td></tr></table>`;
  const read = (h: string, currency?: string) => extractReleaseFacts(h, periodEnd, undefined, currency);
  assert.deepEqual(read(text), {});
  assert.deepEqual(read(text, "CAD"), {});
  assert.deepEqual(read(text.replace("$60", "60"), "USD"), {});
  assert.equal(read(text,"USD").debt?.value, 140e6);
  assert.equal(read(text.replace(">95<",">96<"),"USD").debt, undefined);
  assert.equal(read(text.replace("—",""),"USD").debt, undefined);
});

test("free cash flow can be derived from two printed quarter flows, not a full year", () => {
  const text = cashFlow.replace("Six Months", "Fiscal Quarter");
  const f = extractReleaseFacts(text, periodEnd);
  assert.equal(f.free_cash_flow?.value, (29510-59324)*1e6);
  assert.equal(f.free_cash_flow?.derivationFormula, "operating_cash_flow - capex");
  assert.equal(extractReleaseFacts(text.replace("Fiscal Quarter","Fiscal Year"),periodEnd).free_cash_flow, undefined);
});
