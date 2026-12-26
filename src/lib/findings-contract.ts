import type { FlowMetric } from "../foundation/financials/business-flow-contract.ts";
import type { FundamentalMetricKey } from "../foundation/financials/fundamentals-contract.ts";
import type { ScheduleKind } from "../foundation/financials/capital-structure-contract.ts";

export type CapitalMetric =
  | "operatingCashFlow" | "capex" | "freeCashFlow" | "financing" | "debtIssued" | "debtRepaid" | "equityIssued" | "buybacks" | "dividends"
  | "acquisitions" | "investmentsNet" | "leasePrincipal" | "depreciation" | "stockCompensation"
  | "interestPaid" | "taxesPaid" | "unpaidCapex" | "leaseAssetsObtained"
  | "totalAssets" | "debt" | "cash" | "equity" | "totalLiabilities" | "currentAssets" | "currentLiabilities"
  | "receivables" | "inventory" | "productive" | "leaseAssets" | "intangibles" | "investments"
  | "leases" | "customerAdvances" | "payables" | "deferredTax"
  | "rpo" | "rpoNext12MonthsShare";

export type FindingBaseRef =
  | { metric: FlowMetric }
  | { capital: CapitalMetric }
  | { fundamental: FundamentalMetricKey }
  | { nodeId: string }
  | { schedule: { kind: ScheduleKind; bucket: number | "total" } }
  | { derived: DerivedMetric };

export type DerivedMetric =
  | "ebitda" | "netDebt" | "investedCapital" | "nopat" | "accruals" | "nonCashCharges" | "workingCapitalChange"
  | "averageEquity" | "averageAssets" | "averageInvestedCapital" | "incrementalReturn" | "interestExpense"
  | "netExternalFunding" | "cashRunwayMonths" | "debtDueCoverage"
  | "depreciationAmortization"
  | "stockCompensationExpense";

export type FindingRef = FindingBaseRef | { ratio: { numerator: FindingBaseRef; denominator: FindingBaseRef } };

export type FindingSpan = "quarter" | "fiscal_year";
export type FindingCompare = "yoy" | "qoq";

export type FindingEvidence = {
  ref: FindingRef;
  periodEnd: string;
  span: FindingSpan;
  compare?: FindingCompare;
  label?: string;
};

export type FindingView = "profit" | "cash" | "balance";
export type FindingAnchors = { view: FindingView; nodeIds: string[]; metrics: FlowMetric[]; capital?: CapitalMetric[] };

export type FindingPassage = { passageId: string; documentId: string; title: string; form: string; filedAt: string; url: string; path: string[]; text: string; table: { unit: string | null; columns: string[]; rows: Array<{ label: string; cells: Array<{ text: string; value: number | null }> }> } | null };
