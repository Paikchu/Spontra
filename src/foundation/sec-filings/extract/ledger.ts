import type { BusinessFlowQuarter, FlowMetric } from "../../financials/business-flow-contract.ts";
import type { CapitalMetric, DerivedMetric, FindingBaseRef, FindingRef, FindingSpan } from "../../../lib/findings-contract.ts";
export type LedgerSource = { id: string; title: string; url: string; kind: "sec"; publishedAt: string | null };
import { CAPITAL_INSTANTS, CAPITAL_METRICS, resolveEvidence, shiftPeriod, type FindingData, type ResolvedEvidence } from "../../../lib/findings-runtime.ts";
import { assessStatements, formatMetric, METRIC_DEFS } from "../../financials/statement-analysis-runtime.ts";

export type LedgerRow = { ref: FindingRef; periodEnd: string; span: FindingSpan; label: string; value: string; yoy: string | null; qoq: string | null };
export type LedgerFlag = { rule: string; level: "alert" | "watch" | "note"; metric: string; value: string; threshold: string; since: string; ref: FindingRef; span: FindingSpan };
export type Ledger = {
  periodEnd: string;
  rows: LedgerRow[];
  nodes: Array<{ nodeId: string; name: string; parentId: string | null }>;
  sources: LedgerSource[];
  flags: LedgerFlag[];
};

const FLOW: FlowMetric[] = ["revenue", "cost", "gross", "operating", "other", "pretax", "tax", "net", "operatingExpenses", "research", "sales", "administration"];
const QUARTERS = 8;
type RatioForm = "percent" | "multiple";
const RATIOS: Array<[RatioForm, FindingBaseRef, FindingBaseRef]> = [
  ["percent", { metric: "gross" }, { metric: "revenue" }],
  ["percent", { metric: "operating" }, { metric: "revenue" }],
  ["percent", { metric: "net" }, { metric: "revenue" }],
  ["percent", { metric: "research" }, { metric: "revenue" }],
  ["percent", { metric: "sales" }, { metric: "revenue" }],
  ["percent", { metric: "administration" }, { metric: "revenue" }],
  ["percent", { metric: "tax" }, { metric: "pretax" }],
  ["multiple", { capital: "operatingCashFlow" }, { metric: "net" }],
  ["percent", { capital: "capex" }, { metric: "revenue" }],
  ["multiple", { capital: "capex" }, { fundamental: "depreciation_and_amortization" }],
  ["percent", { fundamental: "stock_based_compensation" }, { metric: "revenue" }],
  ["percent", { fundamental: "accounts_receivable" }, { metric: "revenue" }],
  ["percent", { fundamental: "inventory" }, { metric: "revenue" }],
  ["multiple", { capital: "debt" }, { capital: "equity" }],
  ["multiple", { capital: "cash" }, { capital: "debt" }],
  ["multiple", { capital: "rpo" }, { metric: "revenue" }],
  ["multiple", { capital: "capex" }, { capital: "depreciation" }],
  ["percent", { capital: "stockCompensation" }, { metric: "revenue" }],
  ["percent", { capital: "interestPaid" }, { capital: "operatingCashFlow" }],
  ["multiple", { capital: "currentAssets" }, { capital: "currentLiabilities" }],
  ["multiple", { capital: "leases" }, { capital: "debt" }],
  ["percent", { capital: "customerAdvances" }, { metric: "revenue" }],
  ["multiple", { capital: "productive" }, { metric: "revenue" }],
  ["percent", { metric: "net" }, { derived: "averageEquity" }],
  ["percent", { derived: "nopat" }, { derived: "averageInvestedCapital" }],
  ["multiple", { metric: "revenue" }, { derived: "averageAssets" }],
  ["multiple", { derived: "netDebt" }, { derived: "ebitda" }],
  ["percent", { derived: "netExternalFunding" }, { capital: "capex" }],
  ["percent", { capital: "freeCashFlow" }, { metric: "revenue" }],
];
const DERIVED_FLOWS: DerivedMetric[] = ["ebitda", "nopat", "nonCashCharges", "workingCapitalChange", "interestExpense", "netExternalFunding"];
const DERIVED_INSTANTS: DerivedMetric[] = ["netDebt", "investedCapital", "debtDueCoverage"];
const DERIVED_YEARLY: Array<[RatioForm, DerivedMetric]> = [["percent", "accruals"], ["percent", "incrementalReturn"]];

const figure = (x: number, million: boolean) => String(Number(x.toFixed(x < 10 ? 2 : x < 100 || !million ? 1 : 0)));
function money(value: number, currency: string | null): string {
  const abs = Math.abs(value), sign = value < 0 ? "-" : "";
  const [scale, word] = abs >= 1e12 ? [1e12, "trillion"] : abs >= 1e9 ? [1e9, "billion"] : [1e6, "million"];
  const amount = `${figure(abs / scale, word === "million")} ${word}`;
  return currency && currency !== "USD" ? `${sign}${amount} ${currency}` : `${sign}$${amount}`;
}
const signed = (text: string, value: number) => `${value > 0 ? "+" : ""}${text}`;
function formatValue(r: ResolvedEvidence["current"], form: RatioForm = "multiple"): string {
  if (r.unit === "USD") return money(r.value, r.currency);
  if (r.unit === "percent") return `${Number(r.value.toFixed(1))}%`;
  if (r.unit === "per_share") return `$${r.value.toFixed(2)}`;
  return form === "percent" ? `${Number((r.value * 100).toFixed(1))}%` : `${Number(r.value.toFixed(2))}x`;
}
const change = (r: ResolvedEvidence | null, form: RatioForm = "multiple") => !r || r.delta == null ? null
  : r.current.unit === "percent" ? signed(`${r.delta.toFixed(1)} pp`, r.delta)
  : r.current.unit === "ratio" ? (form === "percent" ? signed(`${(r.delta * 100).toFixed(1)} pp`, r.delta) : signed(`${r.delta.toFixed(2)}x`, r.delta))
  : signed(`${r.delta.toFixed(1)}%`, r.delta);

export function ledgerNodes(quarter: BusinessFlowQuarter | undefined): Ledger["nodes"] {
  const nodes = new Map<string, Ledger["nodes"][number]>();
  const add = (nodeId: string, name: string, parentId: string | null) => { if (!nodes.has(nodeId)) nodes.set(nodeId, { nodeId, name, parentId }); };
  for (const segment of quarter?.segments ?? []) {
    add(segment.id, segment.name, null);
    for (const child of segment.children ?? []) add(child.id, child.name, segment.id);
  }
  for (const breakdown of quarter?.revenueBreakdowns ?? []) {
    if (breakdown.kind === "geography" || breakdown.kind === "customer") continue;
    for (const node of breakdown.nodes) add(node.id, node.name, node.parentId);
  }
  return [...nodes.values()].slice(0, 24);
}

export function buildLedger(data: FindingData, periodEnd: string, sources: LedgerSource[]): Ledger {
  const rows: LedgerRow[] = [];
  const quarterEnds = Array.from({ length: QUARTERS }, (_, i) => shiftPeriod(periodEnd, -3 * i));
  const yearEnds = [periodEnd, shiftPeriod(periodEnd, -12)];
  const push = (ref: FindingRef, end: string, span: FindingSpan, form: RatioForm = "multiple") => {
    const yoy = resolveEvidence(data, { ref, periodEnd: end, span, compare: "yoy" });
    const qoq = span === "quarter" ? resolveEvidence(data, { ref, periodEnd: end, span, compare: "qoq" }) : null;
    const plain = yoy ?? qoq ?? resolveEvidence(data, { ref, periodEnd: end, span });
    if (!plain) return;
    rows.push({ ref, periodEnd: plain.current.periodEnd, span, label: plain.label, value: formatValue(plain.current, form), yoy: change(yoy, form), qoq: change(qoq, form) });
  };
  const series = (ref: FindingRef, spans: FindingSpan[] = ["quarter", "fiscal_year"], form: RatioForm = "multiple") => {
    if (spans.includes("quarter")) for (const end of quarterEnds) push(ref, end, "quarter", form);
    if (spans.includes("fiscal_year")) for (const end of yearEnds) push(ref, end, "fiscal_year", form);
  };
  const newest = data.quarters.find(q => q.periodEnd === periodEnd) ?? [...data.quarters].sort((a, b) => b.periodEnd.localeCompare(a.periodEnd))[0];
  for (const metric of FLOW) series({ metric });
  const nodes = ledgerNodes(newest);
  for (const node of nodes.slice(0, 12)) series({ nodeId: node.nodeId });
  for (const [form, numerator, denominator] of RATIOS) {
    const leverage = "derived" in numerator && numerator.derived === "netDebt" && "derived" in denominator && denominator.derived === "ebitda";
    series({ ratio: { numerator, denominator } }, leverage ? ["fiscal_year"] : ["quarter", "fiscal_year"], form);
  }
  for (const capital of CAPITAL_METRICS as readonly CapitalMetric[]) {
    const instant = (CAPITAL_INSTANTS as readonly CapitalMetric[]).includes(capital);
    if (instant) for (const end of quarterEnds.slice(0, 2)) push({ capital }, end, "quarter");
    else series({ capital });
  }
  for (const key of ["diluted_eps", "free_cash_flow", "stock_based_compensation", "depreciation_and_amortization", "cash_and_cash_equivalents", "long_term_debt"] as const) series({ fundamental: key }, ["quarter"]);
  for (const derived of DERIVED_FLOWS) series({ derived });
  for (const derived of DERIVED_INSTANTS) for (const end of quarterEnds.slice(0, 2)) push({ derived }, end, "quarter");
  for (const [form, derived] of DERIVED_YEARLY) series({ derived }, ["fiscal_year"], form);
  for (const kind of ["debtMaturities", "leasePaymentsDue", "purchaseObligations"] as const) { for (const bucket of [0, 1, 2, 3, 4, 5, "total"] as const) push({ schedule: { kind, bucket } }, periodEnd, "quarter"); }
  if (rows.some(r => "nodeId" in r.ref && r.ref.nodeId === nodes[0]?.nodeId) && rows.some(r => "capital" in r.ref && r.ref.capital === "capex")) {
    for (const node of nodes.filter(n => !n.parentId).slice(0, 4)) push({ ratio: { numerator: { nodeId: node.nodeId }, denominator: { capital: "capex" } } }, periodEnd, "fiscal_year");
  }
  const assessment = assessStatements(data, periodEnd);
  const flags: LedgerFlag[] = assessment.flags.map(f => {
    const def = METRIC_DEFS.get(f.metricId)!;
    return { rule: f.ruleId, level: f.level, metric: def.label[0], value: formatMetric(f.value, def.form), threshold: f.threshold, since: f.since, ref: def.ref, span: def.span };
  });
  return { periodEnd, rows: rows.slice(0, 760), nodes, sources, flags };
}
