import type { FilingExcerpt } from "../../../foundation/filing-material/query.ts";

import type { Impact } from "./impact.ts";

// Keep the existing iOS source envelope readable by clients predating mixed evidence.
export type InquirySource = FilingExcerpt & {
  id: number; kind?: "filing" | "transcript" | "web";
  title?: string; retrievedAt?: string; publishedAt?: string | null;
};
export type ResearchBrief = { scope: "industry" | "company"; topic: string };
export type InquiryRequest = ResearchBrief & { id: string; owner: string; asOf: string };
export type InquiryFinding = { heading: string; analysis: string; refs: number[] };
export type ImpactSelection = {component:string;source:string}[];
export type InquiryReport = {
  visual?: ImpactSelection;
  id: string; title: string; asOf: string; summary: string;
  findings: InquiryFinding[]; counterpoint: InquiryFinding; unknowns: string; watch: string;
  sources: InquirySource[]; gaps: string[];
  impact?: Impact;
  tests?: Array<{ claim: string; test: string; refute: string }>;
};
export type ImpactPreview = Pick<Impact, "target" | "horizon" | "metric" | "unit" | "base" | "stress"> & {
  fixed?: { label: string; unit: string; value: number };
  driver?: Pick<Impact["inputs"][number], "label" | "unit" | "base" | "stress">;
};
// Only these execution phases may cross into the user's chat status.
export const INQUIRY_PHASES = ["planning", "collecting", "analyzing", "drafting", "reviewing", "revising"] as const;
export type InquiryPhase = typeof INQUIRY_PHASES[number];
export type InquiryStatus =
  | { status: "pending"; phase?: InquiryPhase }
  | { status: "failed"; reason: string }
  | { status: "completed"; title: string; summary: string; asOf: string; visual?: ImpactSelection; impactPreview?: ImpactPreview };
export const INQUIRY_ID = /^pr_[a-f0-9]{32}$/;
export const INQUIRY_TIMEOUT = 8 * 60_000;
