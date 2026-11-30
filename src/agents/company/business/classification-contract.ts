import { INDUSTRY_CATEGORIES, type IndustryCategory, type BusinessSource } from "../../../foundation/policy/taxonomy.ts";
export { INDUSTRY_CATEGORIES, type IndustryCategory, type BusinessSource };

export type BusinessEvidence = { id: string; source: BusinessSource; title: string; path: string[]; text: string; url: string };
export type BusinessLinkReview = { proposed: IndustryCategory | null; reviewed: IndustryCategory | null; reviewedPresent: boolean; droppedSources: string[] };
export type BusinessLinkStatus = "verified" | "disputed" | "confirmed";
export type BusinessLink = {
  ticker: string; businessKey: string; name: string; flowNodeId: string | null; xbrlMembers: string[]; sources: BusinessSource[];
  industryCategory: IndustryCategory | null; status: BusinessLinkStatus; review: BusinessLinkReview | null; proposedBy: string | null; updatedAt: string;
};
export type BusinessLinksView = { links: Array<BusinessLink & { evidence: BusinessEvidence[] }>; categories: typeof INDUSTRY_CATEGORIES };
