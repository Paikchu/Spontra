import { FUNDAMENTAL_METRIC_CATALOG } from "../foundation/financials/fundamental-metric-catalog.ts";
import type { CapitalMetric, DerivedMetric, FindingRef, FindingView } from "./findings-contract.ts";

const CASH_FLOWS: CapitalMetric[] = ["operatingCashFlow", "capex", "freeCashFlow", "financing", "debtIssued", "debtRepaid", "equityIssued", "buybacks", "dividends", "acquisitions", "investmentsNet", "leasePrincipal", "depreciation", "stockCompensation", "interestPaid", "taxesPaid", "unpaidCapex", "leaseAssetsObtained"];
const FUNDAMENTAL_VIEW: Record<string, FindingView> = { income_statement: "profit", per_share: "profit", cash_flow: "cash", balance_sheet: "balance" };
const DERIVED_VIEW: Record<DerivedMetric, FindingView> = {
  ebitda: "profit", nopat: "profit", interestExpense: "profit",
  depreciationAmortization: "cash", stockCompensationExpense: "cash",
  accruals: "cash", nonCashCharges: "cash", workingCapitalChange: "cash", netExternalFunding: "cash", cashRunwayMonths: "cash",
  netDebt: "balance", investedCapital: "balance", averageEquity: "balance", averageAssets: "balance", averageInvestedCapital: "balance", incrementalReturn: "balance", debtDueCoverage: "balance",
};

/** The statement a figure belongs to; a ratio belongs to its numerator's. */
export function refView(ref: FindingRef): FindingView | null {
  if ("ratio" in ref) return refView(ref.ratio.numerator);
  if ("metric" in ref || "nodeId" in ref) return "profit";
  if ("capital" in ref) return CASH_FLOWS.includes(ref.capital) ? "cash" : "balance";
  if ("fundamental" in ref) return FUNDAMENTAL_VIEW[(FUNDAMENTAL_METRIC_CATALOG as Record<string, { category: string }>)[ref.fundamental]?.category ?? ""] ?? null;
  if ("derived" in ref) return DERIVED_VIEW[ref.derived];
  if ("peer" in ref) return refView(ref.peer.ref);
  return null;
}

/** A margin or an intensity reads as a percentage; coverage, leverage and backlog multiples read as "2.6x". */
export function ratioForm(ref: FindingRef): "percent" | "multiple" {
  if (!("ratio" in ref)) return "derived" in ref && (ref.derived === "accruals" || ref.derived === "incrementalReturn") ? "percent" : "multiple";
  const { numerator, denominator } = ref.ratio;
  // A return on a year-average balance (ROE, ROIC) is a rate.
  if ("derived" in denominator && (denominator.derived === "averageEquity" || denominator.derived === "averageInvestedCapital")) return "percent";
  return "metric" in denominator && (denominator.metric === "revenue" || denominator.metric === "pretax") && !("capital" in numerator && numerator.capital === "rpo") ? "percent" : "multiple";
}
