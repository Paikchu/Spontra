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
export type InquiryReport = {
  id: string; title: string; asOf: string; summary: string;
  findings: InquiryFinding[]; counterpoint: InquiryFinding; unknowns: string; watch: string;
  sources: InquirySource[]; gaps: string[];
  impact?: Impact;
  tests?: Array<{ claim: string; test: string; refute: string }>;
};
export type InquiryStatus =
  | { status: "pending" }
  | { status: "failed"; reason: string }
  | { status: "completed"; title: string; summary: string; asOf: string; sourceCount: number };
export const INQUIRY_ID = /^pr_[a-f0-9]{32}$/;
export const INQUIRY_TIMEOUT = 8 * 60_000;
