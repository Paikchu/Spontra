import type { CompanyEvent } from "./sec-events/events-contract.ts";
import type { FilingReportBundleMeta } from "./filings-contract.ts";
import { filingTopicId, isFilingTopic } from "./quarter-bundle.ts";
import type { SecFiscalPeriod } from "./report-contract.ts";
import type { SecFilingWithSummary } from "./sec/sec.ts";

const PERIODIC_RE = /^(?:10-Q|10-K|20-F|40-F)(?:\/A)?$/i;
const AMENDMENT_RE = /\/A$/i;
const EARNINGS_8K_RE = /^8-K(?:\/A)?$/i;
const EARNINGS_6K_RE = /^6-K(?:\/A)?$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export type MergedFilingEntry = {
  filing: SecFilingWithSummary;
  isEarningsReport: boolean;
  reportBundle: FilingReportBundleMeta | null;
  fiscalPeriod: SecFiscalPeriod | null;
};

export type MergeFilingsInput = {
  /** Use each SEC filing date for the feed. Research deduplicates shared publications. */
  displayDisclosureDate?: boolean;
  filings: SecFilingWithSummary[];
  fiscalPeriods: Map<string, SecFiscalPeriod | null>;
  persistedBundles: FilingReportBundleMeta[];
  events: CompanyEvent[];
  filingSignals?: ReadonlyMap<string, { hasReport: boolean; earningsUpdate: boolean }>;
};

export type MergeFilingsResult = {
  filings: MergedFilingEntry[];
  absorbedAccessions: Set<string>;
  bundleByAccession: Map<string, FilingReportBundleMeta>;
  canonicalByAccession: Map<string, string>;
};

export function compareFilingListKeys(
  a: { filingDate: string; accessionNumber: string; isEarningsReport: boolean },
  b: { filingDate: string; accessionNumber: string; isEarningsReport: boolean },
): number {
  return (
    b.filingDate.localeCompare(a.filingDate) ||
    Number(b.isEarningsReport) - Number(a.isEarningsReport) ||
    b.accessionNumber.localeCompare(a.accessionNumber)
  );
}

export function isEarningsRelease(filing: SecFilingWithSummary, signal?: boolean) {
  if (!EARNINGS_8K_RE.test(filing.form) && !EARNINGS_6K_RE.test(filing.form)) return false;
  return (
    (EARNINGS_8K_RE.test(filing.form) && /(?:^|[^\d.])2\.02(?:$|[^\d.])/.test(filing.items ?? "")) ||
    Boolean(signal || filing.summary?.eventCategory === "earnings_update")
  );
}

/** A matching period alone can never redirect a new accession. */
export function indexReportTopics(topics: readonly FilingReportBundleMeta[]) {
  const byId = new Map<string, FilingReportBundleMeta>();
  const byAccession = new Map<string, FilingReportBundleMeta>();
  for (const topic of topics) {
    byId.set(topic.topicId, topic);
    const members = [
      topic.canonicalAccession,
      ...(topic.sharedAccessions ?? []),
      ...topic.sources.map((s) => s.accessionNumber),
    ];
    for (const id of members) {
      if (!id || (isFilingTopic(topic.topicId) && id !== topic.canonicalAccession)) continue;
      if (!byAccession.has(id) || isFilingTopic(topic.topicId)) byAccession.set(id, topic);
    }
  }
  return { byId, byAccession };
}

/** A periodic filing already has a period. The cover date of an 8-K is an event date. */
export function ownPeriod(filing: SecFilingWithSummary): FilingReportBundleMeta | null {
  if (!PERIODIC_RE.test(filing.form) || !ISO_DATE_RE.test(filing.reportDate)) return null;
  const accession = filing.accessionNumber;
  return {
    topicId: filingTopicId(accession),
    topicKind: "earnings",
    periodEnd: filing.reportDate,
    canonicalAccession: accession,
    artifactSubject: accession,
    fiscalPeriod: null,
    version: 1,
    sources: [
      {
        accessionNumber: accession,
        sourceId: accession,
        form: filing.form,
        filingDate: filing.filingDate,
        disclosureKind: AMENDMENT_RE.test(filing.form) ? "amendment" : "periodic-report",
        edgarUrl: filing.indexUrl,
      },
    ],
  };
}

export function summaryForEntry(
  filing: SecFilingWithSummary,
  bundle: FilingReportBundleMeta | null,
  owner?: SecFilingWithSummary,
  includeBody = true,
): SecFilingWithSummary["summary"] {
  const summary =
    owner?.summary ??
    (bundle?.sharedAccessions?.length && bundle.canonicalAccession !== filing.accessionNumber ? null : filing.summary);
  if (!bundle) return summary;
  if (!summary && !bundle.reportText && !bundle.headline) return null;
  const report = bundle.reportText || summary?.report;
  return {
    bullets: [],
    analystView: "",
    source: "external",
    generatedAt: bundle.updatedAt ?? filing.filingDate,
    ...summary,
    ticker: filing.ticker,
    form: filing.form,
    filingDate: filing.filingDate,
    accessionNumber: filing.accessionNumber,
    headline: bundle.headline || summary?.headline || "",
    ...(bundle.overallSignal !== undefined ? { overallSignal: bundle.overallSignal } : {}),
    ...(bundle.highlights?.length ? { highlights: bundle.highlights } : {}),
    ...(report ? { report: includeBody ? report : "1" } : {}),
  };
}

export function mergeCompanyFilings(input: MergeFilingsInput): MergeFilingsResult {
  const { byId, byAccession } = indexReportTopics(input.persistedBundles);
  const raw = new Map(input.filings.map((f) => [f.accessionNumber, f]));
  const absorbedAccessions = new Set<string>();
  const canonicalByAccession = new Map<string, string>();
  const bundleByAccession = new Map([...byId, ...byAccession]);
  for (const [key, topic] of bundleByAccession) canonicalByAccession.set(key, topic.canonicalAccession);
  const eventEarnings = new Set(input.events.filter((e) => e.class === "earnings").map((e) => e.id));
  const filings: MergedFilingEntry[] = [];
  const emitted = new Set<string>();
  const push = (f: SecFilingWithSummary, bundle: FilingReportBundleMeta | null) => {
    const id = f.accessionNumber;
    const earnings = bundle
      ? bundle.topicKind === "earnings"
      : PERIODIC_RE.test(f.form) ||
        isEarningsRelease(f, eventEarnings.has(id) || input.filingSignals?.get(id)?.earningsUpdate);
    if (earnings || bundle) absorbedAccessions.add(id);
    if (bundle) {
      bundleByAccession.set(id, bundle);
      canonicalByAccession.set(id, bundle.canonicalAccession);
      if (!input.displayDisclosureDate || !earnings) {
        if (emitted.has(bundle.topicId) || (raw.has(bundle.canonicalAccession) && id !== bundle.canonicalAccession))
          return;
      }
      emitted.add(bundle.topicId);
    }
    const owner = bundle && raw.get(bundle.canonicalAccession);
    const latest =
      bundle && !input.displayDisclosureDate
        ? [
            f.filingDate,
            ...bundle.sources.map((s) => s.filingDate),
            ...(bundle.sharedAccessions ?? []).map((k) => raw.get(k)?.filingDate ?? ""),
          ]
            .sort()
            .at(-1)
        : undefined;
    filings.push({
      filing: { ...f, filingDate: latest || f.filingDate, summary: summaryForEntry(f, bundle, owner ?? undefined) },
      isEarningsReport: earnings,
      reportBundle: bundle,
      fiscalPeriod: input.fiscalPeriods.get(id) ?? null,
    });
  };
  for (const f of raw.values()) push(f, byAccession.get(f.accessionNumber) ?? ownPeriod(f));
  // Keep external-only topics readable without inventing a second SEC filing.
  for (const b of byId.values()) {
    if (emitted.has(b.topicId) || (!b.headline && !b.reportText)) continue;
    const sample = input.filings[0];
    const src = b.sources.find((s) => s.accessionNumber === b.canonicalAccession) ?? b.sources[0];
    const form = src?.form ?? "EVENT";
    push(
      {
        ticker: sample?.ticker ?? "",
        cik: sample?.cik ?? "",
        cikNumber: sample?.cikNumber ?? 0,
        companyName: sample?.companyName ?? "",
        form,
        accessionNumber: b.canonicalAccession,
        reportDate: b.periodEnd,
        filingDate: src?.filingDate ?? b.periodEnd,
        description: form,
        items: "",
        primaryDocument: "topic.md",
        documentUrl: src?.url ?? "",
        indexUrl: src?.edgarUrl ?? src?.url ?? "",
        summary: null,
      },
      b,
    );
  }
  filings.sort((a, b) =>
    compareFilingListKeys(
      { ...a.filing, isEarningsReport: a.isEarningsReport },
      { ...b.filing, isEarningsReport: b.isEarningsReport },
    ),
  );
  return { filings, absorbedAccessions, canonicalByAccession, bundleByAccession };
}
