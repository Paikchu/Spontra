import type { FlowMetric } from "../foundation/financials/business-flow-contract.ts";
import type { FundamentalMetricKey } from "../foundation/financials/fundamentals-contract.ts";
import type { ScheduleKind } from "../foundation/financials/capital-structure-contract.ts";

/**
 * Cash-flow and balance-sheet figures the capital projection can answer. Flows are positive as spent or raised
 * (capex, acquisitions, leasePrincipal, buybacks and dividends read as outflows); instants are the balance-sheet
 * groups at the period end; supplemental lines are what the statement discloses beneath itself.
 */
export type CapitalMetric =
  | "operatingCashFlow" | "capex" | "freeCashFlow" | "financing" | "debtIssued" | "debtRepaid" | "equityIssued" | "buybacks" | "dividends"
  | "acquisitions" | "investmentsNet" | "leasePrincipal" | "depreciation" | "stockCompensation"
  | "interestPaid" | "taxesPaid" | "unpaidCapex" | "leaseAssetsObtained"
  | "totalAssets" | "debt" | "cash" | "equity" | "totalLiabilities" | "currentAssets" | "currentLiabilities"
  | "receivables" | "inventory" | "productive" | "leaseAssets" | "intangibles" | "investments"
  | "leases" | "customerAdvances" | "payables" | "deferredTax"
  | "rpo" | "rpoNext12MonthsShare";

/** Where a figure comes from. A node is a disclosed business (segment or revenue breakdown node) by its flow id. */
export type FindingBaseRef =
  | { metric: FlowMetric }
  | { capital: CapitalMetric }
  | { fundamental: FundamentalMetricKey }
  | { nodeId: string }
  /** One rung of a tagged schedule (debt maturities, lease payments due, purchase obligations): year `bucket` 0–5 (5 = thereafter), or the total when `bucket` is "total". */
  | { schedule: { kind: ScheduleKind; bucket: number | "total" } }
  /** A figure the runtime computes from the statements by a fixed formula; the formula travels with the value. */
  | { derived: DerivedMetric };

export type DerivedMetric =
  | "ebitda" | "netDebt" | "investedCapital" | "nopat" | "accruals" | "nonCashCharges" | "workingCapitalChange"
  | "averageEquity" | "averageAssets" | "averageInvestedCapital" | "incrementalReturn" | "interestExpense"
  | "netExternalFunding" | "cashRunwayMonths" | "debtDueCoverage"
  | "depreciationAmortization"
  | "stockCompensationExpense";

/** A base figure, or one figure over another at the same period and span (cloud revenue per dollar of capex). */
export type FindingRef = FindingBaseRef | { ratio: { numerator: FindingBaseRef; denominator: FindingBaseRef } };

/** A quarter, or the four quarters ending at the evidence's period (a fiscal year when the period is a fiscal year end). */
export type FindingSpan = "quarter" | "fiscal_year";
export type FindingCompare = "yoy" | "qoq";

export type FindingEvidence = {
  ref: FindingRef;
  periodEnd: string;
  span: FindingSpan;
  compare?: FindingCompare;
  /** Overrides the resolved label, e.g. "FY2026 capex"; at most 100 characters. */
  label?: string;
};

export type FindingView = "profit" | "cash" | "balance";
export type FindingAnchors = { view: FindingView; nodeIds: string[]; metrics: FlowMetric[]; capital?: CapitalMetric[] };

/** A passage as the read route re-reads it for a publication's quotes and table cells. */
export type FindingPassage = { passageId: string; documentId: string; title: string; form: string; filedAt: string; url: string; path: string[]; text: string; table: { unit: string | null; columns: string[]; rows: Array<{ label: string; cells: Array<{ text: string; value: number | null }> }> } | null };
