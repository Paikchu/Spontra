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

export type PublicBusinessFlow = {
  schemaVersion: "business-flow.v1";
  ticker: string;
  fetchedAt: string | null;
  quarters: BusinessFlowQuarter[];
};
