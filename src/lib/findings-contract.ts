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
  /** One rung of the RPO conversion schedule the filing tags, by position from the nearest (0); the amount expected in that stretch. */
  | { rpoBucket: number }
  /** The same figure at a tracked peer, from the peers projection, aligned to the period asked for. */
  | { peer: { ticker: string; ref: PeerBaseRef } }
  /** A cell of a filing material table, by passage and position; resolvable only when the table's unit parses to a scale. */
  | { passageCell: { passageId: string; row: number; col: number } }
  /** A figure of one filed event (a Form 4's shares sold, proceeds, holdings after), read from the events publication by accession. */
  | { event: { id: string; field: EventField } }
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

export type EventField = "sharesSold" | "proceeds" | "averagePrice" | "sharesBought" | "cost" | "exercised" | "heldAfter";

/** What a peer reference may point at: a capital figure or a fundamental series; never another peer or a node. */
export type PeerBaseRef = { capital: CapitalMetric } | { fundamental: FundamentalMetricKey } | { metric: FlowMetric };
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
