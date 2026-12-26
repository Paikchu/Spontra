import type { FiscalPeriodFields } from "../../lib/period.ts";

export type RevenueHistoryLineage = { accession: string; url: string; concept: string; contextId: string; periodStart: string; periodEnd: string; parserVersion: string; dimensions: Record<string, string> };
export type RevenueHistoryLeaf = { id: string; name: string; value: string; basis?: "reported" | "derived"; formula?: string; lineage?: RevenueHistoryLineage[] };
export type RevenueHistoryNode = RevenueHistoryLeaf & { children?: RevenueHistoryLeaf[] };
export type RevenueHistoryQuarter = {
  periodStart: string;
  periodEnd: string;
  currency: string;
  scale: number;
  revenue: string;
  basis: "reported" | "derived";
  formula?: string;
  presentation?: string;
  lineage?: RevenueHistoryLineage[];
  segmentDisclosure?: "single_reportable_segment";
  segments: RevenueHistoryNode[];
  revenueAdjustments?: RevenueHistoryLeaf[];
  dilutedEps?: { value: string; basis: "reported"; source: RevenueHistoryQuarter["source"]; lineage: RevenueHistoryLineage[] };
  source: { accession: string; url: string; filedAt: string; form: string };
} & Partial<FiscalPeriodFields>;
export type RevenueHistory = { schemaVersion: "revenue-history.v1"; ticker: string; updatedAt: string; quarters: RevenueHistoryQuarter[] };
