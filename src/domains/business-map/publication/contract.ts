import { z } from "zod";

const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const ticker = z.string().regex(/^[A-Z][A-Z0-9.-]{0,11}$/);
const label = z.string().trim().min(1);
const entry = z.object({
  businessId: identifier,
  title: label,
  summary: label,
  revenue: z.number().nullable(),
  documentId: identifier,
  bookmarks: z.array(z.object({ anchor: identifier, title: label })),
});

const directory = z.object({
  schemaVersion: z.literal("business-map-directory.v1"),
  ticker,
  publicationVersion: identifier,
  periodEnd: z.iso.date(),
  overview: label,
  currency: z.string().regex(/^[A-Z]{3}$/),
  totalRevenue: z.number().nullable(),
  defaultBusinessId: identifier,
  businesses: z.array(entry).min(1),
});

const document = z.object({
  schemaVersion: z.literal("business-map-document.v1"),
  ticker,
  documentId: identifier,
  html: label,
  css: z.string(),
  sources: z.array(z.object({ id: identifier, title: label, url: z.url({ protocol: /^https$/ }), date: label, locator: label })).min(1),
});

export const businessMapCandidate = z.object({ directory, documents: z.array(document).min(1) });
export const publishRequest = z.object({ candidate: businessMapCandidate, expectedVersion: identifier.nullable() });
export type BusinessMapDirectory = z.infer<typeof directory>;
export type BusinessMapDocument = z.infer<typeof document>;
export type BusinessMapCandidate = z.infer<typeof businessMapCandidate>;
