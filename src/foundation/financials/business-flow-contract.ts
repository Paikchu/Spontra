import type { CapitalLine, CapitalQuarter } from "./capital-structure-contract.ts";
import type { FiscalPeriodFields } from "../../lib/period.ts";

export const FLOW_METRICS = ["revenue", "cost", "gross", "research", "sales", "administration", "operatingExpenses", "operating", "other", "pretax", "tax", "net"] as const;
export type FlowMetric = (typeof FLOW_METRICS)[number];
export type FlowSource = { id: string; title: string; url: string; publishedAt?: string | null };
export type FlowAmount = {
  value: string | null;
  basis: "reported" | "derived";
  definition: string;
  comparabilityKey: string | null;
  sourceIds: string[];
  formula?: string;
  lineage?: Array<{ accession: string; url: string; concept: string; contextId: string; periodStart: string; periodEnd: string; dimensions: Record<string, string>; parserVersion: string }>;

};
export type BusinessSegment = {
  id: string;
  name: string;
  revenue: FlowAmount | null;
  description: string;
  products: string[];
  customers: string | null;
  monetization: string | null;
  disclosure: string;
  sourceIds: string[];
  children?: Array<{ id: string; name: string; revenue: FlowAmount }>;
};
export type RevenueBreakdown = {
  id: string;
  label: string;
  kind: "business" | "product_service" | "end_market" | "segment" | "customer" | "geography";
  definitionKey: string;
  periodStart: string;
  periodEnd: string;
  currency: string;
  scale: number;
  complete: boolean;
  nodes: RevenueBreakdownNode[];
};
export type RevenueBreakdownNode = BusinessSegment & {
  parentId: string | null;
  childrenComplete: boolean;
};
export type BusinessFlowQuarter = {
  id: string;
  incomeModel?: "standard" | "direct_operating" | "financial" | "insurance" | "unknown";
  label: string;
  periodStart: string | null;
  periodEnd: string;
  periodType: "3M";
  currency: string;
  scale: number;
  basisLabel: string;
  reportedAt: string | null;
  figures: Partial<Record<FlowMetric, FlowAmount>>;
  segments: BusinessSegment[];
  segmentsComplete: boolean;
  segmentDisclosure?: "single_reportable_segment";
  revenueAdjustments?: Array<{ id: string; name: string; amount: FlowAmount }>;
  revenueBreakdowns?: RevenueBreakdown[];
  expenseComponents?: Array<{ id: string; name: string; group: "direct" | "research" | "sales" | "administration" | "other"; amount: FlowAmount }>;
  otherComponents?: Array<{ id: string; name: string; amount: FlowAmount }>;
  afterTaxComponents?: Array<{ id: string; name: string; amount: FlowAmount }>;
  presentation?: { source: "calculation" | "statement" | "profile" | "degraded"; structure?: string };
  basisChanges?: FlowMetric[];

  sources: FlowSource[];
} & Partial<FiscalPeriodFields>;

// Detail rows belong immediately before the subtotal they explain. Individual
// expense lines already represented by a named figure are shown only once.
export function incomeDetailsBefore(q: BusinessFlowQuarter, metric: FlowMetric) {
  if (metric === "operatingExpenses") return (q.expenseComponents ?? []).filter(part =>
    part.id !== "reported-expense-total" && (part.group === "other" || part.group === "direct"
      || q.figures[part.group]?.value !== part.amount.value));
  if (metric === "other" && q.otherComponents && q.otherComponents.length > 1) return q.otherComponents;
  if (metric === "net") return q.afterTaxComponents ?? [];
  return [];
}

export function incomeDetailId(metric: FlowMetric, id: string) {
  return (metric === "operatingExpenses" ? "expense" : metric === "net" ? "afterTax" : "other") + ":" + id;
}

// A cumulative loss can contain a profitable quarter, and vice versa.
export function capitalLineLabel(line: CapitalLine<string>) {
  const label = line.label.trim().replace(/\s+/g, " ");
  return line.group === "netIncome" && /^net (?:income|loss|earnings)(?: \((?:income|loss|earnings)\))?$/i.test(label)
    ? "Net income (loss)" : label;
}

// Footnote amounts and share counts change with each filing. Keep them in
// the source label, not as the heading over every period in the table.
function statementHeading(line: CapitalLine<string>) {
  return capitalLineLabel(line)
    .replace(/\s+\(related party of \$.+\)$/i, "")
    .replace(/, net of (?:allowances? for (?:doubtful accounts|credit losses)|accumulated depreciation) of \$.+$/i, ", net")
    .replace(/, (?:par value \$?[\d.]+|\$[\d.]+ par value)(?: per share)?(?:, [\d,]+ shares authorized)?$/i, "")
    .replace(/, \$[\d.]+ par value and additional paid[- ]in capital.*$/i, " and additional paid-in capital")
    .replace(/ [–—-] shares authorized .+$/i, "");
}

// A prospectus can print the same line as a later tagged filing. Align only
// for display, and never combine two amounts from the same period.
export function capitalLineRows<G extends string>(quarters: CapitalQuarter[],
  select: (q: CapitalQuarter) => CapitalLine<G>[] | null | undefined) {
  type Row = { line: CapitalLine<G>; label: string; values: Map<string, number> };
  const byId = new Map<string, Row>();
  for (const q of quarters) for (const line of select(q) ?? []) {
    const row = byId.get(line.id) ?? { line, label: statementHeading(line), values: new Map<string, number>() };
    row.values.set(q.periodEnd, Number(line.value));
    byId.set(line.id, row);
  }
  const labels = new Map<string, Row[]>();
  for (const row of byId.values()) {
    const label = row.label.toLowerCase();
    if (!label) continue;
    const key = row.line.group + ":" + label;
    const group = labels.get(key) ?? [];
    group.push(row);
    labels.set(key, group);
  }
  for (const [first, ...rest] of labels.values()) {
    if (!first || !rest.length) continue;
    const dates = [first, ...rest].flatMap(row => [...row.values.keys()]);
    if (new Set(dates).size !== dates.length) continue;
    for (const row of rest) {
      for (const [date, value] of row.values) first.values.set(date, value);
      byId.delete(row.line.id);
    }
  }
  return [...byId.values()];
}

export type PublicBusinessFlow = {
  schemaVersion: "business-flow.v1";
  ticker: string;
  fetchedAt: string | null;
  quarters: BusinessFlowQuarter[];
};
