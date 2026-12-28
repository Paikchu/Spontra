import assert from "node:assert/strict";
import test from "node:test";
import type { BusinessFlowQuarter, FlowAmount } from "../../foundation/financials/business-flow-contract.ts";
import { secArchiveDocumentUrl, secArchiveRoot } from "../../foundation/sec-archive/sec-sources.ts";
import { periodFromQuarter } from "./financials.ts";

const accession = "0000000042-26-000011";
const url = secArchiveDocumentUrl(secArchiveRoot(42, accession), "quarter.htm");
const periodStart = "2026-07-01", periodEnd = "2026-09-30";
const amount = (concept: string, n: number): FlowAmount => ({
  value: String(n), basis: "reported", definition: concept, comparabilityKey: concept, sourceIds: [accession],
  lineage: [{ accession, url, concept, contextId: "q", periodStart, periodEnd, dimensions: {}, parserVersion: "test" }],
});
function example(): BusinessFlowQuarter {
  const figures = { revenue: 100, cost: 45, gross: 55, research: 10, operatingExpenses: 25, operating: 30, other: -5, pretax: 25, tax: 5, net: 20 };
  return {
    id: periodEnd, label: periodEnd, periodStart, periodEnd, periodType: "3M", currency: "USD", scale: 1e6,
    basisLabel: "Quarter", reportedAt: "2026-10-29", incomeModel: "standard",
    figures: Object.fromEntries(Object.entries(figures).map(([key, n]) => [key, amount(key, n)])),
    sources: [{ id: accession, title: "Quarterly results", url }],
    expenseComponents: [
      { id: "research", name: "Research", group: "research", amount: amount("research", 10) },
      { id: "combined", name: "Selling, general and administrative", group: "other", amount: amount("combined", 15) },
    ],
    segmentsComplete: true, segments: [{
      id: "services", name: "Services", revenue: amount("serviceIncome", 103), sourceIds: [accession],
      description: "", products: [], customers: null, monetization: null, disclosure: "",
    }],
    revenueAdjustments: [{ id: "elimination", name: "Eliminations", amount: amount("intercompany", -3) }],
  };
}

test("admin keeps combined expenses, source and revenue eliminations without inventing a breakdown", () => {
  const q = example(), period = periodFromQuarter(q);
  assert.equal(period.status, "complete");
  const sg = period.metrics.find(m => m.id === "expense:combined");
  assert.equal(sg?.value, "15");
  assert.equal(sg?.sourceUrl, url);
  assert.equal(sg?.sourceAccession, accession);
  assert.equal(sg?.scale, 1e6);
  assert.equal(period.metrics.some(m => ["sales", "administration", "expense:research"].includes(m.id)), false);
  assert.equal(period.metrics.find(m => m.id === "segment:adjustment:elimination")?.value, "-3");
  q.expenseComponents![1]!.amount.value = "16";
  assert.equal(periodFromQuarter(q).status, "partial");
  delete q.figures.net;
  assert.equal(periodFromQuarter(q).metrics.find(m => m.id === "net")?.value, null);
});

test("a direct-cost statement uses issuer line items and keeps genuine omissions visible", () => {
  const q = example();
  q.incomeModel = "direct_operating";
  delete q.figures.cost;
  delete q.figures.gross;
  q.figures.operatingExpenses = amount("costs", 70);
  q.expenseComponents!.unshift({ id: "direct", name: "Service delivery", group: "direct", amount: amount("direct", 45) });
  q.otherComponents = [{ id: "interest", name: "Interest", amount: amount("interest", -5) }];
  const period = periodFromQuarter(q);
  assert.equal(period.status, "complete");
  assert.equal(period.metrics.find(m => m.id === "expense:direct")?.value, "45");
  assert.equal(period.metrics.some(m => m.id === "gross"), false);
  delete q.figures.pretax;
  assert.equal(periodFromQuarter(q).status, "partial");
  assert.ok(periodFromQuarter(q).metrics.find(m => m.id === "pretax")?.missingReason);
});
