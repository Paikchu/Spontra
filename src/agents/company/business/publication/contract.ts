import { z } from "zod";

const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const ticker = z.string().regex(/^[A-Z][A-Z0-9.-]{0,11}$/);
const label = z.string().trim().min(1);
export const OUTLOOK_SIGNALS = ["positive", "mixed", "cautious"] as const;
const outlookSignal = z.enum(OUTLOOK_SIGNALS);
export type OutlookSignal = z.infer<typeof outlookSignal>;
export const MOMENTUM_SIGNALS = ["accelerating", "steady", "decelerating", "investing"] as const;
const momentumSignal = z.enum(MOMENTUM_SIGNALS);
export type MomentumSignal = z.infer<typeof momentumSignal>;
export const SOURCE_CATEGORIES = ["sec", "transcript", "research", "product"] as const;
const sourceCategory = z.enum(SOURCE_CATEGORIES);
export type GuideSourceCategory = z.infer<typeof sourceCategory>;

const entry = z.object({
  businessId: identifier,
  title: label,
  summary: label,
  revenue: z.number().nullable(),
  documentId: identifier,
  bookmarks: z.array(z.object({ anchor: identifier, title: label })),
  revenueSharePct: z.number().min(0).max(100).nullable().optional(),
  yoyGrowthPct: z.number().nullable().optional(),
  qoqGrowthPct: z.number().nullable().optional(),
  investmentRole: label.optional(),
  outlookSignal: outlookSignal.optional(),
  outlookLabel: label.optional(),
  outlookHeadline: label.optional(),
  operatingIncome: z.number().nullable().optional(),
  operatingMarginPct: z.number().nullable().optional(),
  operatingMarginYoyPts: z.number().nullable().optional(),
  operatingIncomeSharePct: z.number().nullable().optional(),
  margin100bpsAnnualEbitImpact: z.number().nullable().optional(),
  momentumSignal: momentumSignal.optional(),
  momentumLabel: label.optional(),
});

const companyOutlook = z.object({
  verdict: label,
  signal: outlookSignal,
  signalLabel: label,
  marketImpliedView: label.optional(),
  variantPerception: label.optional(),
  whatChanged: z.array(label).min(1).max(4).optional(),
  keyDrivers: z.array(label).min(1).max(4),
  keyRisks: z.array(label).min(1).max(4),
  watchItems: z.array(label).min(1).max(4),
});

const directory = z.object({
  schemaVersion: z.literal("business-map-directory.v1"),
  ticker,
  publicationVersion: identifier,
  periodEnd: z.iso.date(),
  overview: label,
  currency: z.string().regex(/^[A-Z]{3}$/),
  totalRevenue: z.number().nullable(),
  totalOperatingIncome: z.number().nullable().optional(),
  defaultBusinessId: identifier,
  businesses: z.array(entry).min(1),
  companyOutlook: companyOutlook.optional(),
});

const document = z.object({
  schemaVersion: z.literal("business-map-document.v1"),
  ticker,
  documentId: identifier,
  html: label,
  css: z.string(),
  sources: z.array(z.object({
    id: identifier,
    title: label,
    url: z.url({ protocol: /^https$/ }),
    date: label,
    locator: label,
    category: sourceCategory.optional(),
  })).min(1),
});

export const businessMapCandidate = z.object({ directory, documents: z.array(document).min(1) });
export const publishRequest = z.object({ candidate: businessMapCandidate, expectedVersion: identifier.nullable() });
export type BusinessMapDirectory = z.infer<typeof directory>;
export type BusinessMapDocument = z.infer<typeof document>;
export type BusinessMapCandidate = z.infer<typeof businessMapCandidate>;

export type BusinessMapVersionSummary = {
  publicationVersion: string;
  periodEnd: string;
  businessCount: number;
  isCurrent: boolean;
};

export type BusinessMapVersionsResponse = {
  schemaVersion: "business-map-versions.v1";
  ticker: string;
  currentVersion: string | null;
  versions: BusinessMapVersionSummary[];
};
