import type { SecFilingSummary, SecFilingWithSummary, SecSummaryBullet } from "../report-contract.ts";
import { canonicalTicker } from "../../../../foundation/financials/runtime/policy.ts";
import { secArchiveDocumentUrl, secArchiveRoot } from "../../../../foundation/sec-archive/sec-sources.ts";
import type { SecFiling } from "../../../../foundation/sec-archive/filing-types.ts";
export type { SecFiling, SecFilingSummary, SecFilingWithSummary, SecSummaryBullet };

/** 8: English summaries with English-sized limits (7 was the last Chinese one). */
export const SEC_SUMMARY_VERSION = 8;

const BUSINESS_FILING_FORMS = new Set([
  "10-K",
  "10-Q",
  "8-K",
  "20-F",
  "40-F",
  "6-K",
  "10-K/A",
  "10-Q/A",
  "8-K/A",
  "20-F/A",
  "40-F/A",
  "6-K/A",
]);

export type SecFilingFeed = {
  ticker: string;
  company: { ticker: string; cik: string; name: string } | null;
  filings: SecFilingWithSummary[];
  fetchedAt: string | null;
  status: "ready" | "empty" | "pending" | "unsupported" | "not_applicable" | "stale";
  error?: string;
};

export type SecCompany = {
  ticker: string;
  cik: string;
  cikNumber: number;
  name: string;
};

/** A ticker as the request wrote it, canonical (a second share class is the class the data is kept under), with stray characters dropped. */
export function cleanSecTicker(value: string): string {
  return canonicalTicker(String(value ?? "")).replace(/[^A-Z0-9.-]/g, "");
}

export function cleanSecAccession(value: string): string {
  return String(value ?? "").trim().replace(/[^0-9A-Za-z-]/g, "");
}

function isBusinessFiling(form: string): boolean {
  return BUSINESS_FILING_FORMS.has(form);
}

export function sortSecFilings(filings: SecFiling[]): SecFiling[] {
  return [...filings].sort((left, right) => {
    const filingDate = right.filingDate.localeCompare(left.filingDate);
    if (filingDate !== 0) return filingDate;
    return 0;
  });
}

export function parseSecSubmissions(payload: unknown, company: SecCompany, limit = 5): SecFiling[] {
  const root = asRecord(payload);
  const filingsRoot = asRecord(root?.filings);
  const recent = asRecord(filingsRoot?.recent);
  const accessions = asArray(recent?.accessionNumber);
  const forms = asArray(recent?.form);
  const filingDates = asArray(recent?.filingDate);
  const accepted = asArray(recent?.acceptanceDateTime);
  const reportDates = asArray(recent?.reportDate);
  const primaryDocuments = asArray(recent?.primaryDocument);
  const descriptions = asArray(recent?.primaryDocDescription);
  const items = asArray(recent?.items);
  const companyName = typeof root?.name === "string" && root.name ? root.name : company.name;

  const filings = accessions.flatMap((accessionValue, index): SecFiling[] => {
    const accessionNumber = String(accessionValue ?? "");
    const form = String(forms[index] ?? "");
    const primaryDocument = String(primaryDocuments[index] ?? "");
    if (!isBusinessFiling(form) || !accessionNumber || !primaryDocument) return [];
    const archiveRoot = secArchiveRoot(company.cikNumber, accessionNumber);
    return [{
      ticker: company.ticker,
      cik: company.cik,
      cikNumber: company.cikNumber,
      companyName,
      form,
      filingDate: String(filingDates[index] ?? ""),
      ...(typeof accepted[index] === "string" ? { acceptedAt: String(accepted[index]) } : {}),
      reportDate: String(reportDates[index] ?? ""),
      accessionNumber,
      primaryDocument,
      description: String(descriptions[index] ?? ""),
      items: String(items[index] ?? ""),
      documentUrl: `${archiveRoot}/${primaryDocument}`,
      indexUrl: secArchiveDocumentUrl(archiveRoot, `${accessionNumber}-index.html`),
    }];
  });

  return sortSecFilings(filings).slice(0, Math.max(0, limit));
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : null;
}
