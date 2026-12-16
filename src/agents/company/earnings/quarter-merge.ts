import type { CompanyEvent } from "./sec-events/events-contract.ts";
import type { FilingReportBundleMeta, FilingReportSourceRef, ReportTopicKind } from "./filings-contract.ts";
import { mergeTopicSources, normalizeStoredTopicMeta } from "./quarter-bundle.ts";
import type { SecFiscalPeriod } from "./report-contract.ts";
import type { SecFilingWithSummary } from "./sec/sec.ts";

const PERIODIC_RE = /^(?:10-Q|10-K|20-F|40-F)(?:\/A)?$/i;
const AMENDMENT_RE = /\/A$/i;
const EARNINGS_8K_RE = /^8-K(?:\/A)?$/i;
const EARNINGS_6K_RE = /^6-K(?:\/A)?$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

export type MergedFilingEntry = {
  filing: SecFilingWithSummary;
  isEarningsReport: boolean;
  reportBundle: FilingReportBundleMeta | null;
  fiscalPeriod: SecFiscalPeriod | null;
};

export type MergeFilingsInput = {
  /** Only the reader's feed is dated to the announcement. Research as-of checks need the latest source. */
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

function sameQuarterEnd(a: string, b: string): boolean {
  if (a === b) return true;
  const da = Date.parse(`${a.slice(0, 10)}T00:00:00Z`);
  const db = Date.parse(`${b.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(da) || !Number.isFinite(db)) return false;
  return Math.abs(da - db) <= 10 * DAY_MS;
}

function shiftQuarter(periodEnd: string, quarters: number): string | null {
  if (!ISO_DATE_RE.test(periodEnd)) return null;
  const source = new Date(`${periodEnd}T00:00:00Z`);
  if (!Number.isFinite(source.getTime())) return null;
  const year = source.getUTCFullYear();
  const month = source.getUTCMonth();
  const day = source.getUTCDate();
  const lastOfCurrent = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const lastOfTarget = new Date(Date.UTC(year, month + quarters * 3 + 1, 0)).getUTCDate();
  const targetDay = day === lastOfCurrent ? lastOfTarget : Math.min(day, lastOfTarget);
  return new Date(Date.UTC(year, month + quarters * 3, targetDay)).toISOString().slice(0, 10);
}

function inferReleasedPeriod(
  filedAt: string,
  reportPeriodEnds: string[],
  anchor: string | null,
): string | null {
  const filedMs = Date.parse(`${filedAt.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(filedMs)) return null;

  const candidates = reportPeriodEnds.filter(end => end < filedAt);
  if (anchor) {
    let step = 0;
    while (step > -400) {
      const shifted = shiftQuarter(anchor, step);
      if (!shifted || shifted < filedAt) break;
      step -= 1;
    }
    while (step < 400) {
      const next = shiftQuarter(anchor, step + 1);
      if (!next || next >= filedAt) break;
      step += 1;
    }
    const candidate = shiftQuarter(anchor, step);
    if (candidate && candidate < filedAt) candidates.push(candidate);
  }
  const matched = candidates.sort().at(-1) ?? null;
  if (!matched) return null;
  const diffDays = (filedMs - Date.parse(`${matched}T00:00:00Z`)) / DAY_MS;
  return diffDays >= 0 && diffDays <= 120 ? matched : null;
}

export function compareFilingListKeys(a: { filingDate: string; accessionNumber: string; isEarningsReport: boolean },
  b: { filingDate: string; accessionNumber: string; isEarningsReport: boolean }): number {
  return b.filingDate.localeCompare(a.filingDate)
    || Number(b.isEarningsReport) - Number(a.isEarningsReport)
    || b.accessionNumber.localeCompare(a.accessionNumber);
}

/**
 * The day the results first became public. A transcript, amendment or a research
 * update can change the report, but must not move the earnings card in the feed.
 * Prefer the release actually incorporated in the topic. A 2.02 candidate inferred
 * from timing alone can also be a preliminary production update.
 */
export function earningsDisclosureDay(
  bundle: Pick<FilingReportBundleMeta, "topicKind" | "periodEnd" | "sources">,
  originalSources: readonly FilingReportSourceRef[] = bundle.sources,
): string | null {
  if (bundle.topicKind !== "earnings") return null;
  const days = (sources: readonly FilingReportSourceRef[], kind: FilingReportSourceRef["disclosureKind"], forms: RegExp) =>
    sources.filter(s => s.disclosureKind === kind && forms.test(s.form))
      .map(s => s.filingDate?.slice(0, 10))
      .filter(d => ISO_DATE_RE.test(d) && d >= bundle.periodEnd && Number.isFinite(Date.parse(d))
        && new Date(d).toISOString().slice(0, 10) === d).sort();
  const periodic = days(bundle.sources, "periodic-report", /^(?:10-Q|10-K|20-F|40-F)$/i)[0];
  const releases = (sources: readonly FilingReportSourceRef[]) => days(sources, "earnings-release", /^(?:8-K|6-K)$/i)
    .filter(day => !periodic || day <= periodic);
  const explicit = releases(originalSources)[0];
  const inferred = releases(bundle.sources);
  return explicit ?? (periodic ? inferred.at(-1) : inferred[0]) ?? periodic
    ?? days(bundle.sources, "amendment", /^(?:10-Q|10-K|20-F|40-F|8-K|6-K)\/A$/i)[0] ?? null;
}

function hasReportSubstance(filing: SecFilingWithSummary): boolean {
  return Boolean(
    filing.summary?.report?.trim()
    || filing.summary?.headline?.trim(),
  );
}

function disclosureKindOf(filing: SecFilingWithSummary, topicKind: ReportTopicKind): FilingReportSourceRef["disclosureKind"] {
  if (AMENDMENT_RE.test(filing.form)) return "amendment";
  if (topicKind === "event") return "non-earnings-event";
  if (PERIODIC_RE.test(filing.form)) return "periodic-report";
  return "earnings-release";
}

function mergeSourceRefs(
  persistedSources: readonly FilingReportSourceRef[],
  members: readonly SecFilingWithSummary[],
  topicKind: ReportTopicKind,
): FilingReportSourceRef[] {
  const memberSources: FilingReportSourceRef[] = members.map(m => ({
    sourceId: m.accessionNumber,
    accessionNumber: m.accessionNumber,
    form: m.form,
    filingDate: m.filingDate,
    disclosureKind: disclosureKindOf(m, topicKind),
    edgarUrl: m.indexUrl,
  }));
  return mergeTopicSources(persistedSources, memberSources);
}

/**
 * Merges same-topic disclosures (10-Q/10-K/20-F/40-F + earnings 8-K/6-K, or general ongoing events)
 * into a single living report item per topic without fixed file-to-stage bindings.
 */
export function mergeCompanyFilings(input: MergeFilingsInput): MergeFilingsResult {
  const hasReport = (filing: SecFilingWithSummary) => input.filingSignals?.get(filing.accessionNumber)?.hasReport ?? hasReportSubstance(filing);
  const normalizedBundles = input.persistedBundles
    .map(b => normalizeStoredTopicMeta(b))
    .filter((b): b is FilingReportBundleMeta => b !== null);
  const eventById = new Map(input.events.map(e => [e.id, e]));
  const persistedByAcc = new Map<string, FilingReportBundleMeta>();
  for (const bundle of normalizedBundles) {
    persistedByAcc.set(bundle.topicId, bundle);
    persistedByAcc.set(bundle.canonicalAccession, bundle);
    for (const src of bundle.sources) {
      if (src.accessionNumber && !persistedByAcc.has(src.accessionNumber)) {
        persistedByAcc.set(src.accessionNumber, bundle);
      }
    }
  }

  type Bucket = {
    topicId: string;
    periodEnd: string;
    persistedBundle: FilingReportBundleMeta | null;
    members: SecFilingWithSummary[];
  };
  const buckets: Bucket[] = [];
  const bucketFor = (periodEnd: string, explicitTopicId?: string): Bucket => {
    const normalized = periodEnd.slice(0, 10);
    const topicId = explicitTopicId || `earnings:${normalized}`;
    const existing = explicitTopicId
      ? buckets.find(b => b.topicId === explicitTopicId)
      : buckets.find(b => b.topicId.startsWith("earnings:") && sameQuarterEnd(b.periodEnd, normalized));
    if (existing) return existing;
    const created: Bucket = { topicId, periodEnd: normalized, persistedBundle: null, members: [] };
    buckets.push(created);
    return created;
  };

  for (const bundle of normalizedBundles) {
    const b = bucketFor(bundle.periodEnd, bundle.topicId);
    b.persistedBundle ??= bundle;
  }

  const assigned = new Set<string>();
  for (const filing of input.filings) {
    if (!PERIODIC_RE.test(filing.form)) continue;
    const fiscal = input.fiscalPeriods.get(filing.accessionNumber) ?? null;
    const persisted = persistedByAcc.get(filing.accessionNumber);
    const periodEnd = (persisted?.periodEnd || fiscal?.periodEnd || filing.reportDate || "").slice(0, 10);
    if (!ISO_DATE_RE.test(periodEnd)) continue;
    bucketFor(periodEnd, persisted?.topicId).members.push(filing);
    assigned.add(filing.accessionNumber);
  }

  const reportPeriodEnds = [...new Set(buckets.filter(b => b.topicId.startsWith("earnings:") && ISO_DATE_RE.test(b.periodEnd)).map(b => b.periodEnd))].sort();
  const anchor = reportPeriodEnds.at(-1) ?? null;

  const isEarningsCandidate = (filing: SecFilingWithSummary): boolean => {
    if (persistedByAcc.has(filing.accessionNumber)) return true;
    const ev = eventById.get(filing.accessionNumber);
    const earningsUpdate = input.filingSignals?.get(filing.accessionNumber)?.earningsUpdate ?? filing.summary?.eventCategory === "earnings_update";
    if (EARNINGS_8K_RE.test(filing.form)) {
      return /(?:^|[^\d.])2\.02(?:$|[^\d.])/.test(filing.items ?? "")
        || ev?.class === "earnings"
        || earningsUpdate;
    }
    if (EARNINGS_6K_RE.test(filing.form)) {
      return ev?.class === "earnings" || earningsUpdate;
    }
    return false;
  };

  for (const filing of input.filings) {
    if (assigned.has(filing.accessionNumber) || !isEarningsCandidate(filing)) continue;
    const persisted = persistedByAcc.get(filing.accessionNumber);
    const reportedEnd = input.fiscalPeriods.get(filing.accessionNumber)?.periodEnd;
    const periodEnd = persisted?.periodEnd
      ?? (reportedEnd && ISO_DATE_RE.test(reportedEnd) ? reportedEnd : null)
      ?? inferReleasedPeriod(filing.filingDate, reportPeriodEnds, anchor)
      ?? (ISO_DATE_RE.test(filing.reportDate) ? filing.reportDate.slice(0, 10) : filing.filingDate.slice(0, 10));
    if (!ISO_DATE_RE.test(periodEnd)) continue;
    bucketFor(periodEnd, persisted?.topicId).members.push(filing);
    assigned.add(filing.accessionNumber);
  }

  const merged: MergedFilingEntry[] = [];
  const absorbedAccessions = new Set<string>();
  const bundleByAccession = new Map<string, FilingReportBundleMeta>();
  const canonicalByAccession = new Map<string, string>();

  const firstSample = input.filings[0];

  for (const bucket of buckets) {
    if (!bucket.members.length && !(bucket.persistedBundle && (bucket.persistedBundle.headline || bucket.persistedBundle.reportText))) {
      continue;
    }
    const sortedMembers = [...bucket.members].sort((a, b) =>
      b.filingDate.localeCompare(a.filingDate) || a.accessionNumber.localeCompare(b.accessionNumber),
    );
    const periodicWithSub = sortedMembers.find(m => PERIODIC_RE.test(m.form) && hasReport(m));
    const anyWithSub = sortedMembers.find(hasReport);
    const persistedCanonical = bucket.persistedBundle
      ? sortedMembers.find(m => m.accessionNumber === bucket.persistedBundle!.canonicalAccession)
      : undefined;

    const canonical: SecFilingWithSummary = sortedMembers.length
      ? ((persistedCanonical && (hasReport(persistedCanonical) || !anyWithSub))
          ? persistedCanonical
          : periodicWithSub
            ?? anyWithSub
            ?? sortedMembers.find(m => PERIODIC_RE.test(m.form))
            ?? sortedMembers[0]!)
      : {
          ticker: firstSample?.ticker ?? "",
          cik: firstSample?.cik ?? "",
          cikNumber: firstSample?.cikNumber ?? 0,
          companyName: firstSample?.companyName ?? firstSample?.ticker ?? "",
          form: bucket.persistedBundle!.sources[0]?.form ?? "EVENT",
          filingDate: bucket.persistedBundle!.updatedAt?.slice(0, 10) ?? bucket.persistedBundle!.sources[0]?.filingDate ?? bucket.periodEnd,
          reportDate: bucket.periodEnd,
          accessionNumber: bucket.persistedBundle!.canonicalAccession || bucket.topicId,
          primaryDocument: "topic.md",
          description: bucket.persistedBundle!.topicKind,
          items: "",
          documentUrl: "",
          indexUrl: "",
          summary: {
            ticker: firstSample?.ticker ?? "",
            form: bucket.persistedBundle!.sources[0]?.form ?? "EVENT",
            filingDate: bucket.persistedBundle!.sources[0]?.filingDate ?? bucket.periodEnd,
            accessionNumber: bucket.persistedBundle!.canonicalAccession || bucket.topicId,
            headline: bucket.persistedBundle!.headline ?? "",
            bullets: [],
            analystView: "",
            report: bucket.persistedBundle!.reportText ?? undefined,
            overallSignal: bucket.persistedBundle!.overallSignal ?? null,
            highlights: bucket.persistedBundle!.highlights ?? [],
            source: "external",
            generatedAt: bucket.persistedBundle!.updatedAt ?? bucket.periodEnd,
          },
        };

    const sourceDates = [
      canonical.filingDate,
      ...sortedMembers.map(m => m.filingDate),
      ...bucket.persistedBundle?.sources.map(s => s.filingDate) ?? [],
    ].filter(Boolean);
    const latestFilingDate = sourceDates.sort().at(-1) ?? canonical.filingDate;
    const quarterFiscalPeriod = sortedMembers
      .map(m => input.fiscalPeriods.get(m.accessionNumber) ?? null)
      .find(fp => fp !== null) ?? null;

    const topicKind: ReportTopicKind = bucket.persistedBundle?.topicKind ?? (bucket.topicId.startsWith("event:") ? "event" : "earnings");
    const sources = mergeSourceRefs(bucket.persistedBundle?.sources ?? [], sortedMembers, topicKind);
    const version = bucket.persistedBundle?.version ?? (hasReport(canonical) ? 1 : 0);

    const bundle: FilingReportBundleMeta = {
      topicId: bucket.persistedBundle?.topicId ?? bucket.topicId,
      topicKind,
      ...(bucket.persistedBundle?.title !== undefined ? { title: bucket.persistedBundle.title } : {}),
      status: bucket.persistedBundle?.status ?? "active",
      version: Math.max(1, version || 1),
      artifactSubject: bucket.persistedBundle?.artifactSubject ?? canonical.accessionNumber,
      periodEnd: bucket.periodEnd,
      fiscalPeriod: bucket.persistedBundle?.fiscalPeriod ?? null,
      canonicalAccession: canonical.accessionNumber,
      sources,
      ...(bucket.persistedBundle?.updatedAt ? { updatedAt: bucket.persistedBundle.updatedAt } : {}),
      ...(bucket.persistedBundle?.headline !== undefined ? { headline: bucket.persistedBundle.headline } : {}),
      ...(bucket.persistedBundle?.overallSignal !== undefined ? { overallSignal: bucket.persistedBundle.overallSignal } : {}),
      ...(bucket.persistedBundle?.highlights ? { highlights: bucket.persistedBundle.highlights } : {}),
      ...(bucket.persistedBundle?.reportText !== undefined ? { reportText: bucket.persistedBundle.reportText } : {}),
    };

    const topicSummary = canonical.summary
      ? {
          ...canonical.summary,
          ...(bundle.headline ? { headline: bundle.headline } : {}),
          ...(bundle.overallSignal !== undefined ? { overallSignal: bundle.overallSignal } : {}),
          ...(bundle.highlights?.length ? { highlights: bundle.highlights } : {}),
          ...(bundle.reportText ? { report: bundle.reportText } : {}),
        }
      : canonical.summary;

    const canonicalAcc = canonical.accessionNumber;
    bundleByAccession.set(bundle.topicId, bundle);
    canonicalByAccession.set(bundle.topicId, canonicalAcc);
    bundleByAccession.set(canonicalAcc, bundle);
    canonicalByAccession.set(canonicalAcc, canonicalAcc);

    for (const m of sortedMembers) {
      absorbedAccessions.add(m.accessionNumber);
      bundleByAccession.set(m.accessionNumber, bundle);
      canonicalByAccession.set(m.accessionNumber, canonicalAcc);
    }
    for (const src of sources) {
      if (src.accessionNumber) {
        absorbedAccessions.add(src.accessionNumber);
        bundleByAccession.set(src.accessionNumber, bundle);
        canonicalByAccession.set(src.accessionNumber, canonicalAcc);
      }
    }

    const displayDay = input.displayDisclosureDate && topicKind === "earnings"
      ? earningsDisclosureDay(bundle, bucket.persistedBundle?.sources ?? []) ?? sortedMembers.at(-1)?.filingDate ?? ""
      : latestFilingDate;
    merged.push({
      filing: {
        ...canonical,
        summary: topicSummary,
        filingDate: displayDay,
        reportDate: canonical.reportDate || bucket.periodEnd,
      },
      isEarningsReport: topicKind === "earnings",
      reportBundle: bundle,
      fiscalPeriod: quarterFiscalPeriod,
    });
  }

  for (const filing of input.filings) {
    if (assigned.has(filing.accessionNumber)) continue;
    merged.push({
      filing,
      isEarningsReport: false,
      reportBundle: null,
      fiscalPeriod: input.fiscalPeriods.get(filing.accessionNumber) ?? null,
    });
  }

  merged.sort((a, b) => compareFilingListKeys(
    { filingDate: a.filing.filingDate, accessionNumber: a.filing.accessionNumber, isEarningsReport: a.isEarningsReport },
    { filingDate: b.filing.filingDate, accessionNumber: b.filing.accessionNumber, isEarningsReport: b.isEarningsReport },
  ));

  return { filings: merged, absorbedAccessions, bundleByAccession, canonicalByAccession };
}
