import type { FilingExcerpt } from "../../../foundation/filing-material/query.ts";

export type ResearchBrief = { scope: "industry" | "company"; topic: string };
export type InquiryRequest = ResearchBrief & { id: string; owner: string; asOf: string };
export type InquiryFinding = { heading: string; analysis: string; refs: number[] };
export type InquiryReport = {
  id: string; title: string; asOf: string; summary: string;
  findings: InquiryFinding[]; counterpoint: InquiryFinding; unknowns: string; watch: string;
  sources: Array<FilingExcerpt & { id: number }>; gaps: string[];
};
export type InquiryStatus =
  | { status: "pending" }
  | { status: "failed"; reason: string }
  | { status: "completed"; title: string; summary: string; asOf: string; sourceCount: number };
export const INQUIRY_ID = /^pr_[a-f0-9]{32}$/;
export const INQUIRY_TIMEOUT = 8 * 60_000;
